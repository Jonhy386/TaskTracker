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
import { formatLead, formatMeetingTime, formatRepeat, isMeeting, isRepeatingTask, meetingHours, nextOpenOccurrence, occursOn } from '../../lib/meetings';
import { getCachedWorkSettings } from '../../lib/workSettings';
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
  const [meeting, setMeeting] = useState<MeetingDraft>(EMPTY_MEETING);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [dueDate, setDueDate] = useState<Date | null>(null);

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
      setEstimate(taskRow.estimate_hours != null ? String(taskRow.estimate_hours) : '');
      setMeeting(draftFromTask(taskRow));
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
    await updateTask(db, task!.id, {
      ...meetingResult.fields,
      estimate_hours: estimateHours,
      title: title.trim(),
      description: description.trim() || null,
      project_id: projectId,
      due_date: dueDate ? toDateString(dueDate) : null,
    });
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

          {meeting.type === 'task' && (
            <>
              <Text style={styles.label}>Estimate (hours)</Text>
              <TextInput
                style={styles.input}
                value={estimate}
                onChangeText={setEstimate}
                placeholder="e.g. 1.5"
                placeholderTextColor={c.textMuted}
                keyboardType="decimal-pad"
              />
            </>
          )}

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

          <Pressable style={styles.saveButton} onPress={handleSaveEdits}>
            <Text style={styles.saveButtonText}>Save Changes</Text>
          </Pressable>
        </>
      ) : (
        <>
          <Text style={styles.title}>{task.title}</Text>
          {task.description ? <Text style={styles.description}>{task.description}</Text> : null}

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
            </View>
          ) : isRepeatingTask(task) ? (
            <View style={styles.meetingBox}>
              <Text style={styles.meetingTitle}>🔁 {formatRepeat(task)} · {formatLead(task)}</Text>
              <Text style={styles.metaText}>
                {nextDue ? `Next due ${formatDueDate(nextDue)}` : 'No open occurrence'}
              </Text>
            </View>
          ) : (
            <>
              {task.due_date && <Text style={styles.metaText}>Due {formatDueDate(task.due_date)}</Text>}
              {task.start_date && <Text style={styles.metaText}>Not before {formatDateDMY(task.start_date)}</Text>}
            </>
          )}
          {task.estimate_hours != null && (
            <Text style={styles.metaText}>
              Estimate {formatHours(task.estimate_hours)} · logged {formatDuration(task.total_time_seconds)}
            </Text>
          )}
          <Text style={styles.metaText}>Status: {task.status.replace('_', ' ')}</Text>

          {task.status !== 'done' && task.status !== 'cancelled' && project?.kind === 'work' && !isMeeting(task) && !isRepeatingTask(task) && (() => {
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

          <Text style={styles.sectionTitle}>Time Sessions</Text>
          {sessions.length === 0 ? (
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
