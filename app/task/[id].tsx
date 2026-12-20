import { WhoPicker } from '../../components/WhoPicker';
import DateTimePicker from '../../components/DateTimePickerCompat';
import { useRemoteRefresh } from '../../lib/remoteChanges';
import { EMPTY_MEETING, MeetingFields, draftFromTask, meetingFieldsOrError, type MeetingDraft } from '../../components/MeetingFields';
import { Picker } from '@react-native-picker/picker';
import { Stack, useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useMemo, useState } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { ElapsedTime } from '../../components/ElapsedTime';
import { showAlert } from '../../lib/alert';
import {
  formatDateDMY,
  formatDateTimeDMY,
  formatDuration,
  formatDueDate,
  formatHours,
  formatTimeOnly,
  parseHours,
} from '../../lib/format';
import {
  deleteTask,
  getRunningSession,
  getTask,
  isOthers,
  waitsForIds,
  listProjects,
  listSessionsForTask,
  markOccurrenceDone, markTaskDone,
  pauseTimer,
  startTimer,
  stopTimer,
  updateTask,
} from '../../lib/queries';
import { hapticImpact, hapticSuccess, hapticWarning } from '../../lib/haptics';
import { useThemeColors, type ThemeColors } from '../../lib/theme';
import type { Project, Task, TimeSession } from '../../lib/types';
import { startOfWeek, toDateKey } from '../../lib/workCalendar';
import { MeetingLogButton } from '../../components/MeetingLogButton';
import { MeetingWeeks } from '../../components/MeetingWeeks';
import { formatLead, formatMeetingTime, formatRepeat, isMeeting, isRepeatingTask, lastDoneOccurrence, meetingHours, nextOpenOccurrence, occursOn } from '../../lib/meetings';
import { getCachedWorkSettings } from '../../lib/workSettings';
import { Checklist } from '../../components/Checklist';
import { CategoryPicker, EstimateHint } from '../../components/CategoryPicker';
import { currentEstimate, estimateFields } from '../../lib/estimate';
import { TaskProjectPlan } from '../../components/TaskProjectPlan';
import { effectiveCategory } from '../../lib/categories';
import { dueDateAllowed } from '../../lib/meetings';
import { minutesHours, syncMeetingLinks, wantsMinutes } from '../../lib/meetingLinks';
import { isWorkDay, fromDateKey } from '../../lib/workCalendar';

export default function TaskDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <TaskDetail id={id} />;
}

// Also rendered inside the Tasks screen on desktop (list + detail side by
// side). embedded: buttons sit in the pane instead of the navigation header.
export function TaskDetail({
  id,
  embedded,
  onChanged,
  onDeleted,
}: {
  id: string;
  embedded?: boolean;
  onChanged?: () => void;
  onDeleted?: () => void;
}) {
  const db = useSQLiteContext();
  const router = useRouter();
  const c = useThemeColors();
  const styles = useMemo(() => createStyles(c), [c]);

  const [task, setTask] = useState<Task | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [sessions, setSessions] = useState<TimeSession[]>([]);
  const [running, setRunning] = useState<TimeSession | null>(null);
  const [editing, setEditing] = useState(false);
  const [showDatePicker, setShowDatePicker] = useState(false);

  // Draft fields, only used while editing
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [estimate, setEstimate] = useState('');
  const [category, setCategory] = useState<string | null>(null);
  const [classifying, setClassifying] = useState(false);
  const [meeting, setMeeting] = useState<MeetingDraft>(EMPTY_MEETING);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [dueDate, setDueDate] = useState<Date | null>(null);
  const [waitingOn, setWaitingOn] = useState('');
  const [assignee, setAssignee] = useState('');
  const [waitingUntil, setWaitingUntil] = useState<Date | null>(null);
  const [showWaitPicker, setShowWaitPicker] = useState(false);
  const [minutesChoice, setMinutesChoice] = useState<'default' | 'yes' | 'no'>('default');
  const [prepHours, setPrepHours] = useState('');
  // Meeting follow-ups (minutes / prep) of this meeting, or the meeting this task follows.
  const [followUps, setFollowUps] = useState<Task[]>([]);
  const [parentMeeting, setParentMeeting] = useState<Task | null>(null);
  // Open tasks this one waits for (set in Project plans): it's locked until they're done.
  const [waitsOn, setWaitsOn] = useState<Task[]>([]);

  const reload = useCallback(async () => {
    const [taskRow, projectRows, sessionRows, runningSession] = await Promise.all([
      getTask(db, id),
      listProjects(db),
      listSessionsForTask(db, id),
      getRunningSession(db),
    ]);
    setTask(taskRow);
    setProjects(projectRows);
    setSessions(sessionRows);
    setRunning(runningSession);
    if (taskRow) {
      setTitle(taskRow.title);
      setDescription(taskRow.description ?? '');
      setProjectId(taskRow.project_id);
      setDueDate(taskRow.due_date ? parseDateString(taskRow.due_date) : null);
      const est = currentEstimate(taskRow);
      setEstimate(est != null ? String(est) : '');
      setCategory(taskRow.category ?? null);
      setMeeting(draftFromTask(taskRow));
      setWaitingOn(taskRow.waiting_on ?? '');
      setAssignee(taskRow.assignee ?? '');
      setWaitingUntil(taskRow.waiting_until ? parseDateString(taskRow.waiting_until) : null);
      setMinutesChoice(taskRow.needs_minutes == null ? 'default' : taskRow.needs_minutes ? 'yes' : 'no');
      setPrepHours(taskRow.prep_hours ? String(taskRow.prep_hours) : '');
      setFollowUps(
        await db.getAllAsync<Task>(
          "SELECT * FROM tasks WHERE linked_meeting_id = ? AND status != 'cancelled' ORDER BY link_kind DESC",
          taskRow.id
        )
      );
      setParentMeeting(taskRow.linked_meeting_id ? await getTask(db, taskRow.linked_meeting_id) : null);
      const ids = waitsForIds(taskRow);
      setWaitsOn(
        ids.length
          ? await db.getAllAsync<Task>(
              `SELECT * FROM tasks WHERE id IN (${ids.map(() => '?').join(', ')}) AND status IN ('not_started', 'in_progress')`,
              ...ids
            )
          : []
      );
    }
  }, [db, id]);

  const refresh = useCallback(async () => {
    await reload();
    onChanged?.();
  }, [reload, onChanged]);

  useRemoteRefresh(() => {
    if (!editing) reload();
  });

  useFocusEffect(
    useCallback(() => {
      reload();
    }, [reload])
  );

  if (!task) {
    return (
      <View style={styles.container}>
        <Text style={{ color: c.text }}>Loading…</Text>
      </View>
    );
  }

  const project = projects.find((p) => p.id === task.project_id);
  const isRunning = running?.task_id === task.id;

  async function handleStartStop() {
    hapticImpact();
    if (isRunning && running) {
      await stopTimer(db, running.id);
    } else {
      await startTimer(db, task!.id);
    }
    refresh();
  }

  const nextDue = task
    ? nextOpenOccurrence(task, (d) => !isWorkDay(getCachedWorkSettings(), fromDateKey(d)))
    : null;

  async function handleMarkDone() {
    hapticSuccess();
    // Done while its timer runs: stop it (the paused task before it resumes).
    if (isRunning && running) await stopTimer(db, running.id);
    await markTaskDone(db, task!.id);
    refresh();
  }

  async function handleDelete() {
    showAlert('Delete task?', 'This will also remove its tracked time sessions.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: async () => {
          hapticWarning();
          await deleteTask(db, task!.id);
          onChanged?.();
          if (onDeleted) onDeleted();
          else router.back();
        },
      },
    ]);
  }

  async function handleSaveEdits() {
    if (!title.trim() || !projectId) {
      showAlert('Missing fields', 'Title and project are required.');
      return;
    }
    const meetingResult = meetingFieldsOrError(meeting, !!dueDate);
    if ('error' in meetingResult) {
      showAlert('Meeting', meetingResult.error);
      return;
    }
    const estimateHours = meeting.type === 'meeting' ? null : parseHours(estimate);
    if (estimateHours === undefined) {
      showAlert('Invalid estimate', 'Enter hours as a number, e.g. 1.5');
      return;
    }
    const isMtg = meeting.type === 'meeting';
    const prep = isMtg && prepHours.trim() ? parseHours(prepHours) : null;
    if (prep === undefined) {
      showAlert('Invalid preparation', 'Enter preparation hours as a number, e.g. 1 or 0.5');
      return;
    }
    // Someone else's task: a reminder only (no estimate, category or waiting-on of mine).
    const who = !isMtg && assignee.trim() ? assignee.trim() : null;
    const waiting = !isMtg && !who && waitingOn.trim() ? waitingOn.trim() : null;
    if (who && isRunning && running) await stopTimer(db, running.id);
    await updateTask(db, task!.id, {
      ...meetingResult.fields,
      ...(meeting.type === 'meeting' ? { estimate_hours: null, revised_estimate_hours: null } : estimateFields(task!, estimateHours)),
      // Personal tasks carry no category (moving a task to a personal project clears it).
      category: projects.find((p) => p.id === projectId)?.kind === 'personal' ? null : isMtg ? task!.category ?? null : category,
      title: title.trim(),
      description: description.trim() || null,
      project_id: projectId,
      due_date: dueDate ? toDateString(dueDate) : null,
      waiting_on: waiting,
      waiting_until: waiting && waitingUntil ? toDateString(waitingUntil) : null,
      needs_minutes: isMtg && minutesChoice !== 'default' ? (minutesChoice === 'yes' ? 1 : 0) : null,
      prep_hours: prep && prep > 0 ? prep : null,
      assignee: who,
      ...(who ? { pinned_week: null } : {}),
    });
    const saved = await getTask(db, task!.id);
    if (saved) await syncMeetingLinks(db, saved, projects.find((p) => p.id === saved.project_id));
    setEditing(false);
    refresh();
  }

  return (
    <KeyboardAvoidingView
      style={styles.container}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      keyboardVerticalOffset={Platform.OS === 'ios' ? 90 : 0}
    >
    <ScrollView
      style={styles.container}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
    >
      {embedded ? (
        <View style={[styles.headerButtons, { justifyContent: 'flex-end', marginBottom: 8 }]}>
          <Pressable onPress={() => setEditing((e) => !e)} hitSlop={8}>
            <Text style={styles.headerButtonText}>{editing ? 'Cancel' : 'Edit'}</Text>
          </Pressable>
          <Pressable onPress={handleDelete} hitSlop={8}>
            <Text style={styles.deleteText}>Delete</Text>
          </Pressable>
        </View>
      ) : (
        <Stack.Screen
          options={{
            headerRight: () => (
              <View style={styles.headerButtons}>
                <Pressable onPress={() => setEditing((e) => !e)} hitSlop={8}>
                  <Text style={styles.headerButtonText}>{editing ? 'Cancel' : 'Edit'}</Text>
                </Pressable>
                <Pressable onPress={handleDelete} hitSlop={8}>
                  <Text style={styles.deleteText}>Delete</Text>
                </Pressable>
              </View>
            ),
          }}
        />
      )}

      {editing ? (
        <>
          <Text style={styles.label}>Title</Text>
          <TextInput style={styles.input} value={title} onChangeText={setTitle} />

          <Text style={styles.label}>Description</Text>
          <TextInput
            style={[styles.input, styles.multiline]}
            value={description}
            onChangeText={setDescription}
            multiline
          />

          <Text style={styles.label}>Project</Text>
          <View style={styles.pickerWrap}>
            <Picker selectedValue={projectId} onValueChange={setProjectId}>
              {projects.map((p) => (
                <Picker.Item key={p.id} label={p.name} value={p.id} />
              ))}
            </Picker>
          </View>

          <MeetingFields value={meeting} onChange={setMeeting} />

          {/* Set when adding from Project plans; here only to rename or take it back. */}
          {meeting.type === 'task' && isOthers(task) && (
            <>
              <Text style={styles.label}>Who does it?</Text>
              <WhoPicker value={assignee} onChange={setAssignee} />
            </>
          )}

          {meeting.type === 'task' && !assignee.trim() && (
            <>
              {/* Categories are for work tasks only. */}
              {projects.find((p) => p.id === projectId)?.kind !== 'personal' && (
                <>
                  <Text style={styles.label}>Category (optional)</Text>
                  <CategoryPicker value={category} onChange={setCategory} />
                </>
              )}

              <Text style={styles.label}>Estimate (hours)</Text>
              <TextInput
                style={styles.input}
                value={estimate}
                onChangeText={setEstimate}
                placeholder="e.g. 1.5"
                placeholderTextColor={c.textMuted}
                keyboardType="decimal-pad"
              />
              <EstimateHint category={category} />

              <Text style={styles.label}>Waiting on (someone else)</Text>
              <TextInput
                style={styles.input}
                value={waitingOn}
                onChangeText={setWaitingOn}
                placeholder="e.g. Client: email configuration"
                placeholderTextColor={c.textMuted}
              />
              {!!waitingOn.trim() && (
                <>
                  <Text style={styles.label}>Should arrive by</Text>
                  <View style={styles.dueDateRow}>
                    <Pressable style={styles.dateButton} onPress={() => setShowWaitPicker(true)}>
                      <Text style={{ color: c.text }}>
                        {waitingUntil ? formatDateDMY(toDateString(waitingUntil)) : 'Pick a date'}
                      </Text>
                    </Pressable>
                    {waitingUntil && (
                      <Pressable onPress={() => setWaitingUntil(null)} hitSlop={8}>
                        <Text style={styles.clearText}>Clear</Text>
                      </Pressable>
                    )}
                  </View>
                  {showWaitPicker && (
                    <DateTimePicker
                      value={waitingUntil ?? new Date()}
                      mode="date"
                      display={Platform.OS === 'ios' ? 'inline' : 'default'}
                      onChange={(_e, selected) => {
                        setShowWaitPicker(Platform.OS === 'ios');
                        if (selected) setWaitingUntil(selected);
                      }}
                    />
                  )}
                </>
              )}
            </>
          )}

          {meeting.type === 'meeting' && (
            <>
              <Text style={styles.label}>Minutes afterwards</Text>
              <View style={styles.pinRow}>
                {([
                  ['default', `Project default (${projects.find((p) => p.id === projectId)?.needs_minutes ? 'yes' : 'no'})`],
                  ['yes', 'Yes'],
                  ['no', 'No'],
                ] as const).map(([value, label]) => (
                  <Pressable
                    key={value}
                    onPress={() => setMinutesChoice(value)}
                    style={[styles.pinChip, minutesChoice === value && styles.pinChipOn]}
                  >
                    <Text style={[styles.pinText, minutesChoice === value && styles.pinTextOn]}>{label}</Text>
                  </Pressable>
                ))}
              </View>
              <Text style={styles.label}>Preparation (hours, empty = none)</Text>
              <TextInput
                style={styles.input}
                value={prepHours}
                onChangeText={setPrepHours}
                placeholder="e.g. 1"
                placeholderTextColor={c.textMuted}
                keyboardType="decimal-pad"
              />
            </>
          )}

          {(dueDateAllowed(
            { task_type: meeting.type, repeat_days: meeting.repeat.length ? meeting.repeat.join(',') : null, linked_meeting_id: task.linked_meeting_id },
            projects.find((p) => p.id === projectId)?.kind
          ) || !!dueDate) && (
          <>
          <Text style={styles.label}>{meeting.type === 'meeting' ? (meeting.repeat.length ? 'First date' : 'Date') : meeting.repeat.length ? 'First due date' : 'Due date'}</Text>
          <View style={styles.dueDateRow}>
            <Pressable style={styles.dateButton} onPress={() => setShowDatePicker(true)}>
              <Text style={{ color: c.text }}>
                {dueDate ? formatDateDMY(toDateString(dueDate)) : 'No due date'}
              </Text>
            </Pressable>
            {dueDate && (
              <Pressable onPress={() => setDueDate(null)} hitSlop={8}>
                <Text style={styles.clearText}>Clear</Text>
              </Pressable>
            )}
          </View>
          {showDatePicker && (
            <DateTimePicker
              value={dueDate ?? new Date()}
              mode="date"
              display={Platform.OS === 'ios' ? 'inline' : 'default'}
              onChange={(_e, selected) => {
                setShowDatePicker(Platform.OS === 'ios');
                if (selected) setDueDate(selected);
              }}
            />
          )}
          </>
          )}

          <Pressable style={styles.saveButton} onPress={handleSaveEdits}>
            <Text style={styles.saveButtonText}>Save Changes</Text>
          </Pressable>
        </>
      ) : (
        <>
          <Text style={styles.title}>{task.title}</Text>
          {task.description ? <Text style={styles.description}>{task.description}</Text> : null}

          {parentMeeting && (
            <Pressable onPress={() => router.push(`/task/${parentMeeting.id}`)} hitSlop={6}>
              <Text style={[styles.metaText, { color: c.link }]}>
                {task.link_kind === 'prep' ? 'Preparation for' : 'Minutes for'} 🗓 {parentMeeting.title} ›
              </Text>
            </Pressable>
          )}

          {isOthers(task) && (
            <View style={styles.waitBox}>
              <Text style={styles.meetingTitle}>👤 {task.assignee}</Text>
              <Pressable
                style={[styles.pinChip, { alignSelf: 'flex-start', marginTop: 8 }]}
                onPress={async () => {
                  hapticImpact();
                  await updateTask(db, task.id, { assignee: null });
                  refresh();
                }}
              >
                <Text style={styles.pinText}>🙋 Mine now</Text>
              </Pressable>
            </View>
          )}

          {waitsOn.length > 0 && task.status !== 'done' && task.status !== 'cancelled' && (
            <View style={styles.waitBox}>
              <Text style={styles.meetingTitle}>🔒 Waits for</Text>
              {waitsOn.map((w) => (
                <Pressable key={w.id} onPress={() => router.push(`/task/${w.id}`)}>
                  <Text style={styles.metaText}>
                    ⛓ {w.title}
                    {w.assignee?.trim() ? ` · 👤 ${w.assignee.trim()}` : ''}
                  </Text>
                </Pressable>
              ))}
            </View>
          )}

          {!!task.waiting_on && task.status !== 'done' && task.status !== 'cancelled' && (() => {
            const today = toDateKey(new Date());
            const late = !!task.waiting_until && task.waiting_until < today;
            return (
              <View style={[styles.waitBox, late && { borderColor: c.danger }]}>
                <Text style={[styles.meetingTitle, late && { color: c.danger }]}>
                  ⏳ Waiting on {task.waiting_on}
                </Text>
                <Text style={styles.metaText}>
                  {task.waiting_until
                    ? late
                      ? `Should have arrived ${formatDueDate(task.waiting_until)}: time to chase`
                      : `Expected by ${formatDueDate(task.waiting_until)}`
                    : 'No date set'}
                </Text>
                <Pressable
                  style={[styles.pinChip, { alignSelf: 'flex-start', marginTop: 8 }]}
                  onPress={async () => {
                    hapticSuccess();
                    await updateTask(db, task.id, { waiting_on: null, waiting_until: null });
                    refresh();
                  }}
                >
                  <Text style={styles.pinText}>✓ It arrived</Text>
                </Pressable>
              </View>
            );
          })()}

          <View style={styles.metaRow}>
            <View style={[styles.colorDot, { backgroundColor: project?.color ?? '#999' }]} />
            <Text style={styles.metaText}>{project?.name ?? 'Unknown project'}</Text>
          </View>
          {isMeeting(task) ? (
            <View style={styles.meetingBox}>
              <Text style={styles.meetingTitle}>
                🗓 {formatMeetingTime(task)} · {formatHours(meetingHours(task))}
              </Text>
              <Text style={styles.metaText}>
                {task.repeat_days
                  ? `${formatRepeat(task)} · from ${formatDateDMY(task.due_date ?? '')}`
                  : task.due_date
                    ? formatDueDate(task.due_date)
                    : ''}
              </Text>
              {(() => {
                const today = toDateKey(new Date());
                const date = task.repeat_days ? today : task.due_date;
                const canLog =
                  !!date && date <= today && (task.repeat_days ? occursOn(task, today) : task.status !== 'done' && task.status !== 'cancelled');
                return canLog ? (
                  <View style={{ alignSelf: 'flex-start', marginTop: 6 }}>
                    <MeetingLogButton task={task} date={date!} onLogged={refresh} />
                  </View>
                ) : null;
              })()}
              <MeetingWeeks task={task} project={project} onChange={refresh} />
              <Text style={[styles.metaText, { marginTop: 8 }]}>
                Minutes after: {wantsMinutes(task, project) ? `yes (${formatHours(minutesHours(task))})` : 'no'}
                {task.needs_minutes == null ? ' · project default' : ''}
                {' · '}Preparation: {task.prep_hours ? formatHours(task.prep_hours) : 'none'}
              </Text>
              {followUps.map((f) => (
                <Pressable key={f.id} onPress={() => router.push(`/task/${f.id}`)} hitSlop={4}>
                  <Text style={[styles.metaText, { color: c.link }]}>
                    {f.status === 'done' ? '✓ ' : '→ '}
                    {f.title}
                    {f.due_date && !f.repeat_days ? ` · due ${formatDateDMY(f.due_date).slice(0, 5)}` : ''} ›
                  </Text>
                </Pressable>
              ))}
            </View>
          ) : isRepeatingTask(task) ? (
            <View style={styles.meetingBox}>
              <Text style={styles.meetingTitle}>🔁 {formatRepeat(task)} · {formatLead(task)}</Text>
              <Text style={styles.metaText}>
                {nextDue ? `Next due ${formatDueDate(nextDue)}` : 'No open occurrence'}
              </Text>
              {(() => {
                const last = lastDoneOccurrence(task, toDateKey(new Date()));
                return last ? <Text style={styles.metaText}>✓ Last done for {formatDueDate(last)}</Text> : null;
              })()}
            </View>
          ) : (
            <>
              {task.due_date && <Text style={styles.metaText}>Due {formatDueDate(task.due_date)}</Text>}
              {task.start_date && <Text style={styles.metaText}>Not before {formatDateDMY(task.start_date)}</Text>}
            </>
          )}
          {currentEstimate(task) != null && (
            <Text style={styles.metaText}>
              Estimate {formatHours(currentEstimate(task)!)}
              {task.revised_estimate_hours != null && task.estimate_hours != null ? ` (was ${formatHours(task.estimate_hours)})` : ''} · logged{' '}
              {formatDuration(task.total_time_seconds)}
            </Text>
          )}
          <Text style={styles.metaText}>Status: {task.status.replace('_', ' ')}</Text>
          {!isMeeting(task) && !task.link_kind && project?.kind !== 'personal' && !isOthers(task) && (
            <View style={{ marginTop: 10 }}>
              <Pressable onPress={() => setClassifying((v) => !v)} hitSlop={6}>
                <Text style={styles.metaText}>
                  {task.category ? `Category: ${task.category}` : 'Not classified'}
                  <Text style={{ color: c.link }}>{classifying ? '  Close' : task.category ? '  Change' : '  Classify'}</Text>
                </Text>
              </Pressable>
              {classifying && (
                <View style={{ marginTop: 8 }}>
                  <CategoryPicker
                    value={task.category ?? null}
                    onChange={async (cat) => {
                      await updateTask(db, task.id, { category: cat });
                      setClassifying(false);
                      refresh();
                    }}
                  />
                </View>
              )}
            </View>
          )}
          {(isMeeting(task) || !!task.link_kind) && project?.kind !== 'personal' && (
            <Text style={styles.metaText}>Category: {effectiveCategory(task)}</Text>
          )}
          <TaskProjectPlan task={task} project={project} onChanged={refresh} />

          {task.status !== 'done' && task.status !== 'cancelled' && project?.kind === 'work' && !isMeeting(task) && !isRepeatingTask(task) && !isOthers(task) && (() => {
            const thisWeek = toDateKey(startOfWeek(new Date()));
            const nextWeek = toDateKey(startOfWeek(new Date(Date.now() + 7 * 86400000)));
            const pinTo = async (week: string | null) => {
              await updateTask(db, task.id, { pinned_week: task.pinned_week === week ? null : week });
              refresh();
            };
            return (
              <View style={styles.pinRow}>
                <Text style={styles.metaText}>📌 Must be done:</Text>
                {([['This week', thisWeek], ['Next week', nextWeek]] as const).map(([label, week]) => (
                  <Pressable
                    key={week}
                    onPress={() => pinTo(week)}
                    style={[styles.pinChip, task.pinned_week === week && styles.pinChipOn]}
                  >
                    <Text style={[styles.pinText, task.pinned_week === week && styles.pinTextOn]}>{label}</Text>
                  </Pressable>
                ))}
              </View>
            );
          })()}

          {!isMeeting(task) && <Checklist task={task} onChange={refresh} />}

          {/* Someone else's task: no timer. */}
          {!isOthers(task) && (
          <View style={styles.timerBox}>
            {isRunning && running ? (
              <ElapsedTime startTime={running.start_time} style={styles.timerText} />
            ) : (
              <Text style={styles.timerText}>{formatDuration(task.total_time_seconds)}</Text>
            )}
            <View style={{ flexDirection: 'row', gap: 10 }}>
              {isRunning && (
                <Pressable
                  style={[styles.timerButton, { backgroundColor: c.surfaceAlt }]}
                  onPress={async () => {
                    hapticImpact();
                    await pauseTimer(db);
                    refresh();
                  }}
                >
                  <Text style={[styles.timerButtonText, { color: c.text }]}>Pause</Text>
                </Pressable>
              )}
              <Pressable
                style={[styles.timerButton, isRunning && styles.timerButtonRunning]}
                onPress={handleStartStop}
                disabled={task.status === 'cancelled'}
              >
                <Text style={styles.timerButtonText}>{isRunning ? 'Stop' : 'Start'}</Text>
              </Pressable>
            </View>
          </View>
          )}

          {task.status !== 'done' && task.status !== 'cancelled' && isRepeatingTask(task) ? (
            <>
              {nextDue && (
                <Pressable
                  style={styles.doneButton}
                  onPress={async () => {
                    hapticSuccess();
                    await markOccurrenceDone(db, task, nextDue);
                    refresh();
                  }}
                >
                  <Text style={styles.doneButtonText}>Done for {formatDateDMY(nextDue).slice(0, 5)}</Text>
                </Pressable>
              )}
              <Pressable onPress={handleMarkDone} style={{ alignSelf: 'center', marginTop: 10 }}>
                <Text style={styles.metaText}>End the series (mark whole task done)</Text>
              </Pressable>
            </>
          ) : task.status !== 'done' && task.status !== 'cancelled' ? (
            <Pressable style={styles.doneButton} onPress={handleMarkDone}>
              <Text style={styles.doneButtonText}>Mark as Done</Text>
            </Pressable>
          ) : null}

          {(!isOthers(task) || sessions.length > 0) && <Text style={styles.sectionTitle}>Time Sessions</Text>}
          {isOthers(task) && sessions.length === 0 ? null : sessions.length === 0 ? (
            <Text style={styles.emptyText}>No sessions logged yet.</Text>
          ) : (
            sessions.map((s) => (
              <Pressable
                key={s.id}
                style={styles.sessionRow}
                disabled={!s.end_time}
                onPress={() => router.push(`/edit-session?sessionId=${s.id}`)}
              >
                <Text style={styles.sessionText}>
                  {formatDateTimeDMY(s.start_time)}
                  {s.end_time ? ` – ${formatTimeOnly(s.end_time)}` : ' – running'}
                </Text>
                <Text style={styles.sessionDuration}>
                  {s.duration_seconds != null ? formatDuration(s.duration_seconds) : '…'}
                </Text>
              </Pressable>
            ))
          )}
        </>
      )}
    </ScrollView>
    </KeyboardAvoidingView>
  );
}

function toDateString(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function parseDateString(s: string): Date {
  const [year, month, day] = s.split('-').map(Number);
  return new Date(year, month - 1, day);
}

function createStyles(c: ThemeColors) {
  return StyleSheet.create({
    waitBox: { backgroundColor: c.surface, borderRadius: 10, padding: 12, marginTop: 12, borderWidth: 1, borderColor: c.border },
    meetingBox: { backgroundColor: c.surface, borderRadius: 10, padding: 12, marginTop: 8, gap: 2 },
    meetingTitle: { fontSize: 15, fontWeight: '700', color: c.text },
    pinRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 8, flexWrap: 'wrap' },
    pinChip: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 12, borderWidth: 1, borderColor: c.border },
    pinChipOn: { backgroundColor: c.accent, borderColor: c.accent },
    pinText: { fontSize: 13, lineHeight: 18, color: c.text },
    pinTextOn: { color: c.accentText, fontWeight: '600' },
  container: { flex: 1, backgroundColor: c.background },
  content: { padding: 16 },
  headerButtons: { flexDirection: 'row', gap: 16 },
  headerButtonText: { fontSize: 15, color: c.text },
  deleteText: { fontSize: 15, color: c.danger },
  title: { fontSize: 22, fontWeight: '700', color: c.text },
  description: { fontSize: 15, color: c.textSecondary, marginTop: 8 },
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 12 },
  colorDot: { width: 10, height: 10, borderRadius: 5 },
  metaText: { fontSize: 14, color: c.textSecondary, marginTop: 4 },
  timerBox: {
    marginTop: 20,
    padding: 16,
    borderRadius: 12,
    backgroundColor: c.surface,
    alignItems: 'center',
    gap: 12,
  },
  timerText: { fontSize: 28, fontWeight: '700', color: c.text },
  timerButton: {
    backgroundColor: c.accent,
    paddingHorizontal: 32,
    paddingVertical: 12,
    borderRadius: 10,
  },
  timerButtonRunning: { backgroundColor: c.danger },
  timerButtonText: { color: c.accentText, fontWeight: '600', fontSize: 16 },
  doneButton: {
    marginTop: 16,
    borderWidth: 1,
    borderColor: c.text,
    borderRadius: 10,
    paddingVertical: 12,
    alignItems: 'center',
  },
  doneButtonText: { fontWeight: '600', color: c.text },
  sectionTitle: { fontSize: 15, fontWeight: '600', marginTop: 28, marginBottom: 8, color: c.text },
  emptyText: { color: c.textMuted, fontSize: 13 },
  sessionRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: c.border,
  },
  sessionText: { fontSize: 13, color: c.textSecondary },
  sessionDuration: { fontSize: 13, fontWeight: '600', color: c.text },
  label: { fontSize: 13, fontWeight: '600', color: c.textSecondary, marginTop: 16, marginBottom: 6 },
  input: {
    borderWidth: 1,
    borderColor: c.border,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 15,
    color: c.text,
  },
  multiline: { minHeight: 80, textAlignVertical: 'top' },
  pickerWrap: { borderWidth: 1, borderColor: c.border, borderRadius: 8 },
  dueDateRow: { flexDirection: 'row', alignItems: 'center', gap: 16 },
  dateButton: {
    borderWidth: 1,
    borderColor: c.border,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  clearText: { color: c.danger, fontSize: 13 },
  saveButton: {
    marginTop: 24,
    backgroundColor: c.accent,
    borderRadius: 10,
    paddingVertical: 14,
    alignItems: 'center',
  },
  saveButtonText: { color: c.accentText, fontWeight: '600', fontSize: 16 },
  });
}
