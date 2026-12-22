import { useFocusEffect, useRouter } from 'expo-router';
import { useRemoteRefresh } from '../../lib/remoteChanges';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ElapsedTime } from '../../components/ElapsedTime';
import { formatHours } from '../../lib/format';
import { hapticImpact } from '../../lib/haptics';
import {
  getRunningSession,
  getTask,
  isMeetingLogged,
  listPausedSessions,
  pauseTimer,
  type PausedTimer,
  listPendingTasksWithDueDate,
  listProjects,
  listTasks,
  startProjectTimer,
  startTimer,
  stopTimer,
} from '../../lib/queries';
import { useThemeColors, type ThemeColors } from '../../lib/theme';
import type { Project, Task, TimeSession } from '../../lib/types';
import { useSession } from '../../lib/useSession';
import { getCachedWeekPlan, loadWeekPlan } from '../../lib/weekPlans';
import { withRemainingHours } from '../../lib/planner';
import { completeTask } from '../../lib/taskActions';
import { addDays, fromDateKey, isWorkDay, startOfWeek, toDateKey } from '../../lib/workCalendar';
import { nextPlannedTag, nextPlannedTasks, TODAY_TARGET, type NextPlanned } from '../../lib/nextPlanned';
import { getCachedWorkSettings } from '../../lib/workSettings';
import { effectiveDue, formatDayShort, meetingDoneOn, movedFrom, occurrenceDone, occursOn } from '../../lib/meetings';
import { useIsDesktop } from '../../lib/useDesktop';
import { TodayDesktop } from '../../components/desktop/TodayDesktop';
import { PausedTimers } from '../../components/PausedTimers';
import { ShowPersonalToggle } from '../../components/ShowPersonalToggle';
import { UntaskedTime } from '../../components/UntaskedTime';

// Desktop gets its own layout (one working list + side panel); see
// components/desktop/TodayDesktop.tsx.
export default function TodayScreen() {
  const isDesktop = useIsDesktop();
  return isDesktop ? <TodayDesktop /> : <TodayMobile />;
}

const isFinished = (t: Task) => t.status === 'done' || t.status === 'cancelled';

// Phone Today: built for a 2-second start. What's running now, a row of
// project buttons (one tap = time on that project, no task), today's list
// (meetings, planned and due tasks), topped up to 5 with the next planned ones, each
// with ▶. Any other task: 🔍 search (nothing listed until you type) or Tasks.
function TodayMobile() {
  const db = useSQLiteContext();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const c = useThemeColors();
  const styles = useMemo(() => createStyles(c), [c]);
  const { session } = useSession();
  const [projects, setProjects] = useState<Project[]>([]);
  const [running, setRunning] = useState<TimeSession | null>(null);
  const [runningTaskTitle, setRunningTaskTitle] = useState<string | null>(null);
  const [paused, setPaused] = useState<PausedTimer[]>([]);
  const [allMeetings, setMeetings] = useState<Task[]>([]);
  const [allUpNext, setUpNext] = useState<Task[]>([]);
  // Personal tasks stay hidden unless asked for (the app is mainly for work).
  const [showPersonal, setShowPersonal] = useState(false);
  const [plannedHours, setPlannedHours] = useState<Map<string, number>>(new Map());
  const [hasPlan, setHasPlan] = useState(true);
  const [doneCount, setDoneCount] = useState(0);
  const [allChase, setChase] = useState<Task[]>([]);
  const [allWeek, setWeek] = useState<{ task: Task; next: NextPlanned }[]>([]);
  const [allLate, setLate] = useState<Task[]>([]);
  const [picking, setPicking] = useState(false);
  const [pickSearch, setPickSearch] = useState('');
  const [openTasks, setOpenTasks] = useState<Task[]>([]);

  const reload = useCallback(async () => {
    const now = new Date();
    const todayKey = toDateKey(now);
    const [pendingTasks, projectRows, runningSession, allTasks, pausedRows] = await Promise.all([
      listPendingTasksWithDueDate(db),
      listProjects(db),
      getRunningSession(db),
      listTasks(db),
      listPausedSessions(db),
    ]);
    setProjects(projectRows);
    setRunning(runningSession);
    setPaused(pausedRows);
    setRunningTaskTitle(
      runningSession?.task_id ? (await getTask(db, runningSession.task_id))?.title ?? null : null
    );

    // Meetings: hide the ones that are over and already logged.
    const nowHm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    const todays = allTasks
      .filter((t) => occursOn(t, todayKey) && !meetingDoneOn(t, todayKey))
      .sort((a, b) => (a.start_time ?? '').localeCompare(b.start_time ?? ''));
    const visible: Task[] = [];
    for (const m of todays) {
      const over = !!m.end_time && m.end_time <= nowHm;
      if (!over || !(await isMeetingLogged(db, m.id, todayKey))) visible.push(m);
    }
    setMeetings(visible);

    // Tasks: planned today (in plan order), then anything else due today.
    const monday = toDateKey(startOfWeek(now));
    const nextMonday = toDateKey(addDays(startOfWeek(now), 7));
    const [saved, nextSaved] = session
      ? await Promise.all([loadWeekPlan(session.user.id, monday), loadWeekPlan(session.user.id, nextMonday)])
      : [getCachedWeekPlan(monday), getCachedWeekPlan(nextMonday)];
    // Hours left (estimate minus time logged), not the hours planned when it was saved.
    const plan = saved ? withRemainingHours(saved, allTasks, now) : null;
    setHasPlan(!!plan);
    const items = (plan?.days.find((d) => d.date === todayKey)?.items ?? []).filter((i) => !i.meeting);
    const hours = new Map<string, number>();
    for (const i of items) hours.set(i.task_id, (hours.get(i.task_id) ?? 0) + i.hours);
    const byId = new Map(allTasks.map((t) => [t.id, t]));
    const planned = [...hours.keys()].map((id) => byId.get(id)).filter((t): t is Task => !!t);
    const due = pendingTasks.filter(
      (t) =>
        t.task_type !== 'meeting' &&
        !hours.has(t.id) &&
        effectiveDue(t, (d) => !isWorkDay(getCachedWorkSettings(), fromDateKey(d))) === todayKey
    );
    setPlannedHours(hours);
    // Past their due date and not planned today: shown as Late (desktop: Overdue).
    const skipOff = (d: string) => !isWorkDay(getCachedWorkSettings(), fromDateKey(d));
    const late = pendingTasks
      .filter((t) => {
        const d = effectiveDue(t, skipOff);
        return t.task_type !== 'meeting' && !hours.has(t.id) && !!d && d < todayKey && !t.waiting_on && !t.blocked;
      })
      .sort((a, b) => (effectiveDue(a, skipOff) ?? '').localeCompare(effectiveDue(b, skipOff) ?? ''));
    setLate(late);
    // Next planned tasks (slipped days first, then tomorrow on, then next week):
    // used to top today's list up to 5.
    setWeek(
      nextPlannedTasks([saved, nextSaved], todayKey)
        .filter((n) => !hours.has(n.task_id))
        .map((n) => ({ task: byId.get(n.task_id)!, next: n }))
        .filter(({ task: t }) => !!t && !isFinished(t) && !t.waiting_on && !t.blocked && !due.some((d) => d.id === t.id) && !late.some((d) => d.id === t.id))
    );
    // Done = finished task, or every occurrence of a repeating task planned today ticked done.
    const doneToday = (t: Task) =>
      isFinished(t) || items.filter((i) => i.task_id === t.id).every((i) => occurrenceDone(t, i.occurrence));
    setDoneCount(planned.filter(doneToday).length);
    // Blocked on someone else: not "up next"; once its date comes, it's to chase.
    // Waits for another task that isn't done yet: hidden until it unlocks.
    setUpNext([...planned.filter((t) => !doneToday(t)), ...due].filter((t) => !t.waiting_on && !t.blocked));
    setChase(
      allTasks
        .filter((t) => !isFinished(t) && !!t.waiting_on && !!t.waiting_until && t.waiting_until <= todayKey)
        .sort((a, b) => (a.waiting_until ?? '').localeCompare(b.waiting_until ?? ''))
    );
  }, [db, session]);

  useRemoteRefresh(reload);

  useFocusEffect(
    useCallback(() => {
      reload();
    }, [reload])
  );

  const projectById = new Map(projects.map((p) => [p.id, p]));
  const isPersonal = (t: Task) => projectById.get(t.project_id)?.kind === 'personal';
  const keep = (list: Task[]) => (showPersonal ? list : list.filter((t) => !isPersonal(t)));
  const meetings = keep(allMeetings);
  const upNext = keep(allUpNext);
  const chase = keep(allChase);
  // Always try to show 5 tasks: today's first, then the next planned ones.
  const week = allWeek.filter(({ task }) => showPersonal || !isPersonal(task)).slice(0, Math.max(0, TODAY_TARGET - upNext.length));
  const late = keep(allLate);
  const hiddenPersonal = showPersonal ? 0 : [...allMeetings, ...allUpNext, ...allWeek.map((w) => w.task), ...allChase, ...allLate].filter(isPersonal).length;
  // One-tap project buttons: open work projects.
  const quickProjects = projects.filter((p) => !p.is_closed && p.kind === 'work');

  async function openPicker() {
    const all = await listTasks(db);
    setOpenTasks(all.filter((t) => t.status === 'not_started' || t.status === 'in_progress'));
    setPickSearch('');
    setPicking(true);
  }

  async function handleStartTask(taskId: string) {
    hapticImpact();
    await startTimer(db, taskId);
    setPicking(false);
    reload();
  }

  async function handleStartProject(projectId: string) {
    hapticImpact();
    await startProjectTimer(db, projectId);
    setPicking(false);
    reload();
  }

  async function handleStop() {
    if (running) {
      hapticImpact();
      await stopTimer(db, running.id);
      reload();
    }
  }

  // Up next first, then in progress, then work before personal, then the rest.
  const upNextIds = new Set(upNext.map((t) => t.id));
  const pickRank = (t: Task) =>
    (upNextIds.has(t.id) ? 0 : 4) +
    (t.status === 'in_progress' ? 0 : 2) +
    (projectById.get(t.project_id)?.kind === 'work' ? 0 : 1);
  const q = pickSearch.trim().toLowerCase();
  // Search: nothing listed until you type; work tasks unless personal is shown.
  const pickList = !q
    ? []
    : openTasks
        .filter(
          (t) =>
            t.id !== running?.task_id &&
            t.task_type !== 'meeting' &&
            ((projectById.get(t.project_id)?.name ?? '') + ' ' + t.title).toLowerCase().includes(q) &&
            (showPersonal || !isPersonal(t))
        )
        .sort((a, b) => pickRank(a) - pickRank(b))
        .slice(0, 6);

  const nothingLeft = meetings.length === 0 && upNext.length === 0;
  const runningProject = running && !running.task_id ? running.project_id : null;

  const taskRow = (task: Task, meta: string) => {
    const project = projectById.get(task.project_id);
    const isRunning = running?.task_id === task.id;
    return (
      <Pressable key={task.id} style={styles.row} onPress={() => router.push(`/task/${task.id}`)}>
        <View style={styles.timeCol}>
          <View style={[styles.colorDot, { backgroundColor: project?.color ?? '#999' }]} />
        </View>
        <View style={styles.rowInfo}>
          <Text style={styles.rowTitle} numberOfLines={1}>
            {task.title}
          </Text>
          <Text style={styles.rowMeta} numberOfLines={1}>
            {project?.name ?? ''}
            {meta}
          </Text>
        </View>
        {isRunning ? (
          <Text style={styles.runningTag}>Running</Text>
        ) : (
          <Pressable hitSlop={8} style={styles.playButton} onPress={() => handleStartTask(task.id)}>
            <Text style={styles.playText}>▶</Text>
          </Pressable>
        )}
      </Pressable>
    );
  };

  return (
    <View style={styles.flex}>
      <ScrollView style={styles.container} contentContainerStyle={styles.content}>
        <View style={[styles.nowCard, running && styles.nowCardActive]}>
          {running ? (
            <>
              <View style={styles.nowInfo}>
                <Text style={styles.nowLabel}>Now</Text>
                <Text style={styles.nowTitle} numberOfLines={2}>
                  {runningTaskTitle ?? projectById.get(running.project_id)?.name ?? 'Timer'}
                </Text>
                <ElapsedTime startTime={running.start_time} style={styles.nowTime} />
              </View>
              <View style={styles.nowButtons}>
                <Pressable
                  style={styles.ghostButton}
                  onPress={async () => {
                    hapticImpact();
                    await pauseTimer(db);
                    reload();
                  }}
                >
                  <Text style={styles.ghostButtonText}>Pause</Text>
                </Pressable>
                <Pressable style={styles.stopButton} onPress={handleStop}>
                  <Text style={styles.stopButtonText}>Stop</Text>
                </Pressable>
              </View>
            </>
          ) : (
            <>
              <View style={styles.nowInfo}>
                <Text style={styles.nowLabel}>Now</Text>
                <Text style={styles.nowIdle}>Nothing running</Text>
              </View>
            </>
          )}
        </View>

        {paused.length > 0 && (
          <View style={styles.pausedCard}>
            <PausedTimers paused={paused} hasRunning={!!running} onChange={reload} />
          </View>
        )}

        {quickProjects.length > 0 && (
          <View style={styles.chipRow}>
            {quickProjects.map((p) => {
              const on = runningProject === p.id;
              return (
                <Pressable
                  key={p.id}
                  style={[styles.projectChip, { borderColor: p.color }, on && { backgroundColor: p.color }]}
                  onPress={() => !on && handleStartProject(p.id)}
                >
                  <Text style={[styles.projectChipPlay, { color: on ? '#fff' : p.color }]}>{on ? '●' : '▶'}</Text>
                  <Text style={[styles.projectChipText, on && { color: '#fff' }]} numberOfLines={1}>
                    {p.name}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        )}

        <UntaskedTime />

        {chase.length > 0 && (
          <View style={styles.chaseCard}>
            <Text style={styles.chaseTitle}>⏳ Time to chase</Text>
            {chase.map((t) => (
              <Pressable key={t.id} style={styles.chaseRow} onPress={() => router.push(`/task/${t.id}`)}>
                <Text style={styles.rowTitle} numberOfLines={1}>
                  {t.waiting_on}
                </Text>
                <Text style={styles.rowMeta} numberOfLines={1}>
                  {t.title} · {projectById.get(t.project_id)?.name ?? ''}
                  {t.waiting_until && t.waiting_until < toDateKey(new Date()) ? ' · late' : ' · due today'}
                </Text>
              </Pressable>
            ))}
          </View>
        )}

        <View style={styles.sectionTitleRow}>
          <Text style={styles.sectionTitle}>Today</Text>
          <View style={styles.headerActions}>
            <Pressable
              onPress={() => (picking ? setPicking(false) : openPicker())}
              hitSlop={8}
              style={[styles.searchButton, picking && styles.searchButtonOn]}
            >
              <Text style={styles.searchIcon}>{picking ? '✕' : '🔍'}</Text>
            </Pressable>
            <Pressable onPress={() => router.push('/plan-week')} hitSlop={8}>
              <Text style={styles.linkText}>Plan week ›</Text>
            </Pressable>
          </View>
        </View>

        {picking && (
          <View style={styles.picker}>
            <TextInput
              style={styles.pickerSearch}
              placeholder="🔍 Any task…"
              placeholderTextColor={c.textMuted}
              value={pickSearch}
              onChangeText={setPickSearch}
              autoFocus
            />
            {!!q && pickList.length === 0 && <Text style={styles.emptyText}>—</Text>}
            {pickList.map((t) => {
              const project = projectById.get(t.project_id);
              return (
                <Pressable key={t.id} style={styles.pickerRow} onPress={() => handleStartTask(t.id)}>
                  <View style={[styles.colorDot, { backgroundColor: project?.color ?? '#999' }]} />
                  <View style={styles.rowInfo}>
                    <Text style={styles.pickerTitle} numberOfLines={1}>
                      {t.title}
                    </Text>
                    <Text style={styles.rowMeta} numberOfLines={1}>
                      {project?.name ?? ''}
                    </Text>
                  </View>
                  <View style={styles.playButton}>
                    <Text style={styles.playText}>▶</Text>
                  </View>
                </Pressable>
              );
            })}
          </View>
        )}

        {nothingLeft ? (
          <Text style={styles.emptyText}>
            {hasPlan ? '✓ Nothing left for today' : 'No plan this week'}
          </Text>
        ) : (
          <View style={styles.list}>
            {meetings.map((m) => {
              const project = projectById.get(m.project_id);
              return (
                <Pressable key={m.id} style={styles.row} onPress={() => router.push(`/task/${m.id}`)}>
                  <Text style={[styles.timeCol, styles.timeText]}>{m.start_time ?? '—'}</Text>
                  <View style={styles.rowInfo}>
                    <Text style={styles.rowTitle} numberOfLines={1}>
                      {m.title}
                    </Text>
                    <Text style={styles.rowMeta} numberOfLines={1}>
                      Meeting · {project?.name ?? ''}
                      {movedFrom(m, toDateKey(new Date())) ? ` · moved from ${formatDayShort(movedFrom(m, toDateKey(new Date()))!).slice(0, 3)}` : ''}
                    </Text>
                  </View>
                  {running?.task_id === m.id ? (
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                      <Text style={styles.runningTag}>Running</Text>
                      <Pressable
                        hitSlop={8}
                        style={styles.playButton}
                        onPress={async () => {
                          hapticImpact();
                          await completeTask(db, m, toDateKey(new Date()));
                          reload();
                        }}
                      >
                        <Text style={styles.playText}>Stop & close</Text>
                      </Pressable>
                    </View>
                  ) : (
                    <Pressable hitSlop={8} style={styles.playButton} onPress={() => handleStartTask(m.id)}>
                      <Text style={styles.playText}>▶</Text>
                    </Pressable>
                  )}
                </Pressable>
              );
            })}
            {upNext.map((task) => {
              const hours = plannedHours.get(task.id);
              return taskRow(task, hours != null ? ` · ${formatHours(hours)}` : ' · due today');
            })}
          </View>
        )}

        {late.length > 0 && (
          <>
            <Text style={[styles.sectionTitle, styles.lateTitle, { marginTop: 4 }]}>Late</Text>
            <View style={styles.list}>
              {late.map((t) => {
                const d = effectiveDue(t, (k) => !isWorkDay(getCachedWorkSettings(), fromDateKey(k)));
                return taskRow(t, d ? ` · due ${formatDayShort(d)}` : '');
              })}
            </View>
          </>
        )}

        {week.length > 0 && (
          <>
            <Text style={[styles.sectionTitle, { marginTop: 4 }]}>Next</Text>
            <View style={styles.list}>{week.map(({ task, next }) => taskRow(task, ` · ${nextPlannedTag(next)}`))}</View>
          </>
        )}

        <ShowPersonalToggle
          shown={showPersonal}
          hiddenCount={hiddenPersonal}
          onToggle={() => setShowPersonal((v) => !v)}
          style={{ alignSelf: 'center' }}
        />

        {doneCount > 0 && <Text style={styles.doneText}>✓ {doneCount} done today</Text>}
      </ScrollView>

      <View style={[styles.fabRow, { bottom: 24 + insets.bottom }]}>
        <Pressable style={styles.fab} onPress={() => router.push('/capture')}>
          <Text style={styles.fabText}>🎤</Text>
        </Pressable>
        <Pressable style={[styles.fab, styles.fabPrimary]} onPress={() => router.push('/new-task')}>
          <Text style={styles.fabTextBold}>＋</Text>
        </Pressable>
      </View>
    </View>
  );
}

function createStyles(c: ThemeColors) {
  return StyleSheet.create({
    flex: { flex: 1, backgroundColor: c.background },
    container: { flex: 1, backgroundColor: c.background },
    content: { padding: 16, paddingBottom: 160, gap: 16 },
    sectionTitle: { fontSize: 15, fontWeight: '600', color: c.text },
    lateTitle: { color: c.danger },
    sectionTitleRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 4 },
    linkText: { fontSize: 13, color: c.link },
    emptyText: { color: c.textMuted, fontSize: 13 },
    doneText: { color: c.textMuted, fontSize: 13, textAlign: 'center' },
    nowCard: {
      flexDirection: 'row',
      alignItems: 'center',
      flexWrap: 'wrap',
      padding: 16,
      borderRadius: 14,
      backgroundColor: c.surface,
      borderWidth: 1,
      borderColor: c.border,
      gap: 12,
    },
    nowCardActive: { borderColor: c.accent },
    nowInfo: { flex: 1, minWidth: 160 },
    nowLabel: { fontSize: 11, fontWeight: '700', color: c.textMuted, textTransform: 'uppercase', letterSpacing: 0.6 },
    nowTitle: { fontSize: 17, fontWeight: '600', color: c.text, marginTop: 4 },
    nowIdle: { fontSize: 17, fontWeight: '600', color: c.textSecondary, marginTop: 4 },
    nowTime: { fontSize: 26, fontWeight: '700', color: c.text, marginTop: 2 },
    nowButtons: { flexDirection: 'row', gap: 8 },
    ghostButton: { backgroundColor: c.surfaceAlt, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 9 },
    ghostButtonOn: { backgroundColor: 'transparent', borderWidth: 1, borderColor: c.border },
    ghostButtonText: { color: c.text, fontWeight: '600', fontSize: 13 },
    stopButton: { backgroundColor: c.danger, borderRadius: 8, paddingHorizontal: 16, paddingVertical: 9 },
    stopButtonText: { color: '#fff', fontWeight: '600', fontSize: 13 },
    startButton: { backgroundColor: c.accent, borderRadius: 8, paddingHorizontal: 16, paddingVertical: 10 },
    startButtonText: { color: c.accentText, fontWeight: '600', fontSize: 14 },
    headerActions: { flexDirection: 'row', alignItems: 'center', gap: 14 },
    searchButton: { width: 32, height: 32, borderRadius: 16, backgroundColor: c.surfaceAlt, alignItems: 'center', justifyContent: 'center' },
    searchButtonOn: { backgroundColor: 'transparent', borderWidth: 1, borderColor: c.border },
    searchIcon: { fontSize: 14, color: c.text },
    chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    projectChip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      paddingHorizontal: 12,
      paddingVertical: 9,
      borderRadius: 20,
      borderWidth: 1.5,
      backgroundColor: c.surface,
      maxWidth: 200,
    },
    projectChipPlay: { fontSize: 12, fontWeight: '700' },
    projectChipText: { fontSize: 14, fontWeight: '600', color: c.text },
    pausedCard: { backgroundColor: c.surface, borderRadius: 12, padding: 12 },
    picker: { backgroundColor: c.surface, borderRadius: 12, padding: 12, gap: 6, borderWidth: 1, borderColor: c.border },
    pickerSearch: {
      backgroundColor: c.surfaceAlt,
      borderRadius: 8,
      paddingHorizontal: 10,
      paddingVertical: 8,
      color: c.text,
      fontSize: 16,
      marginBottom: 4,
    },
    pickerRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 6 },
    pickerTitle: { fontSize: 14, fontWeight: '600', color: c.text },
    pickerPlay: { color: c.link, fontSize: 14 },
    pickerChips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    pickerChip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: 14,
      backgroundColor: c.surfaceAlt,
    },
    pickerChipText: { fontSize: 13, lineHeight: 18, color: c.text },
    chaseCard: { backgroundColor: c.surface, borderRadius: 12, borderWidth: 1, borderColor: c.danger, padding: 12, gap: 8 },
    chaseTitle: { fontSize: 13, fontWeight: '700', color: c.danger },
    chaseRow: { paddingVertical: 2 },
    list: { backgroundColor: c.surface, borderRadius: 12, overflow: 'hidden' },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingVertical: 12,
      paddingHorizontal: 12,
      gap: 10,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: c.border,
    },
    timeCol: { width: 44, alignItems: 'center' },
    timeText: { fontSize: 13, fontWeight: '600', color: c.textSecondary, textAlign: 'center' },
    colorDot: { width: 10, height: 10, borderRadius: 5 },
    rowInfo: { flex: 1, minWidth: 0 },
    rowTitle: { fontSize: 15, fontWeight: '600', color: c.text },
    rowMeta: { fontSize: 13, color: c.textSecondary, marginTop: 2 },
    runningTag: { fontSize: 12, fontWeight: '600', color: c.link },
    playButton: {
      width: 36,
      height: 36,
      borderRadius: 18,
      backgroundColor: c.surfaceAlt,
      alignItems: 'center',
      justifyContent: 'center',
    },
    playText: { color: c.link, fontSize: 14 },
    fabRow: { position: 'absolute', right: 24, flexDirection: 'column', gap: 12 },
    fab: {
      width: 52,
      height: 52,
      borderRadius: 26,
      backgroundColor: c.surface,
      borderWidth: 1,
      borderColor: c.border,
      alignItems: 'center',
      justifyContent: 'center',
      shadowColor: '#000',
      shadowOffset: { width: 0, height: 2 },
      shadowOpacity: 0.25,
      shadowRadius: 4,
      elevation: 4,
    },
    fabPrimary: { backgroundColor: c.accent, borderWidth: 0 },
    fabText: { fontSize: 22 },
    fabTextBold: { fontSize: 26, fontWeight: '600', color: c.accentText },
  });
}
