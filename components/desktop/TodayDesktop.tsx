// Today on desktop: the day as one working list (timer, meetings, planned,
// due, overdue) with inline Done / ▶ on every row, and the selected task or
// a short hint on the right. Same data as the phone Today screen.
import { Picker } from '@react-native-picker/picker';
import { useFocusEffect, useRouter } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View, useWindowDimensions } from 'react-native';
import { TaskDetail } from '../../app/task/[id]';
import { formatDuration, formatHours } from '../../lib/format';
import { formatMeetingTime, meetingDoneOn, occurrenceDone, occursOn } from '../../lib/meetings';
import { withRemainingHours, type PlanItem } from '../../lib/planner';
import {
  createTask,
  getRunningSession,
  getTotalsForDateRange,
  listPausedSessions,
  listProjects,
  listTasks,
  pauseTimer,
  type PausedTimer,
  startProjectTimer,
  startTimer,
  stopTimer,
} from '../../lib/queries';
import { useRemoteRefresh } from '../../lib/remoteChanges';
import { completeTask, dueOf } from '../../lib/taskActions';
import { useThemeColors, type ThemeColors } from '../../lib/theme';
import type { Project, Task, TimeSession } from '../../lib/types';
import { useSession } from '../../lib/useSession';
import { getCachedWeekPlan, loadWeekPlan } from '../../lib/weekPlans';
import { addDays, startOfWeek, toDateKey } from '../../lib/workCalendar';
import { nextPlannedTag, nextPlannedTasks, TODAY_TARGET, type NextPlanned } from '../../lib/nextPlanned';
import { ElapsedTime } from '../ElapsedTime';
import { getAutoZoom } from '../../lib/useDesktop';
import { SIDEBAR_WIDTH } from '../DesktopSidebar';
import { PausedTimers } from '../PausedTimers';
import { ShowPersonalToggle } from '../ShowPersonalToggle';
import { UntaskedTime } from '../UntaskedTime';
import { TaskRow } from './TaskRow';

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export function TodayDesktop() {
  const db = useSQLiteContext();
  const router = useRouter();
  const c = useThemeColors();
  const s = useMemo(() => createStyles(c), [c]);
  const { session } = useSession();
  const { width } = useWindowDimensions();
  const room = width / getAutoZoom() - SIDEBAR_WIDTH;
  const compact = room < 1300;

  const [tasks, setTasks] = useState<Task[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [running, setRunning] = useState<TimeSession | null>(null);
  const [todaySeconds, setTodaySeconds] = useState(0);
  const [weekSeconds, setWeekSeconds] = useState(0);
  const [planned, setPlanned] = useState<PlanItem[] | null>(null);
  // Next planned tasks (slipped days, tomorrow on, next week), to top today up to 5, like the phone.
  const [nextPlanned, setNextPlanned] = useState<NextPlanned[]>([]);
  // Personal tasks stay hidden unless asked for (the app is mainly for work).
  const [showPersonal, setShowPersonal] = useState(false);
  const [paused, setPaused] = useState<PausedTimer[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [pick, setPick] = useState('');
  const [newTitle, setNewTitle] = useState('');
  const [newProject, setNewProject] = useState('');

  const todayKey = toDateKey(new Date());

  const reload = useCallback(async () => {
    const now = new Date();
    const today = toDateKey(now);
    const monday = toDateKey(startOfWeek(now));
    const [all, projectRows, run, dayTotals, weekTotals, pausedRows] = await Promise.all([
      listTasks(db),
      listProjects(db),
      getRunningSession(db),
      getTotalsForDateRange(db, today, today),
      getTotalsForDateRange(db, monday, today),
      listPausedSessions(db),
    ]);
    setPaused(pausedRows);
    setTasks(all);
    setProjects(projectRows);
    setRunning(run);
    setTodaySeconds(dayTotals.reduce((x, r) => x + (r.total_seconds ?? 0), 0));
    setWeekSeconds(weekTotals.reduce((x, r) => x + (r.total_seconds ?? 0), 0));
    setNewProject((p) => p || projectRows.find((x) => !x.is_closed && x.kind === 'work')?.id || projectRows[0]?.id || '');
    const nextMonday = toDateKey(addDays(startOfWeek(now), 7));
    const [saved, nextSaved] = session
      ? await Promise.all([loadWeekPlan(session.user.id, monday), loadWeekPlan(session.user.id, nextMonday)])
      : [getCachedWeekPlan(monday), getCachedWeekPlan(nextMonday)];
    // Hours left, not the hours planned when the plan was saved.
    const plan = saved ? withRemainingHours(saved, all) : null;
    // Waits for another task that isn't done yet: hidden until it unlocks.
    // Waiting on someone else: hidden too (it shows under "Time to chase" once its date comes).
    const blocked = new Set(all.filter((t) => t.blocked || t.waiting_on).map((t) => t.id));
    const todayItems = plan ? (plan.days.find((d) => d.date === today)?.items ?? []).filter((i) => !i.meeting && !blocked.has(i.task_id)) : null;
    setPlanned(todayItems);
    const todayIds = new Set((todayItems ?? []).map((i) => i.task_id));
    setNextPlanned(nextPlannedTasks([saved, nextSaved], today).filter((n) => !todayIds.has(n.task_id) && !blocked.has(n.task_id)));
  }, [db, session]);

  useRemoteRefresh(reload);
  useFocusEffect(
    useCallback(() => {
      reload();
    }, [reload])
  );

  const taskById = useMemo(() => new Map(tasks.map((t) => [t.id, t])), [tasks]);
  const projectById = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);
  const isOpen = (t: Task) => t.status !== 'done' && t.status !== 'cancelled';

  const isPersonal = (t: Task) => projectById.get(t.project_id)?.kind === 'personal';
  const shown = (t: Task) => showPersonal || !isPersonal(t);
  const allMeetings = tasks
    .filter((t) => occursOn(t, todayKey) && !meetingDoneOn(t, todayKey))
    .sort((a, b) => (a.start_time ?? '').localeCompare(b.start_time ?? ''));
  const meetings = allMeetings.filter(shown);
  const plannedIds = new Set((planned ?? []).map((i) => i.task_id));
  const allOpen = tasks.filter((t) => isOpen(t) && t.task_type !== 'meeting' && !t.blocked);
  const open = allOpen.filter(shown);
  const dueToday = open.filter((t) => dueOf(t) === todayKey && !plannedIds.has(t.id) && !t.waiting_on);
  const overdue = open
    .filter((t) => {
      const d = dueOf(t);
      return !!d && d < todayKey && !plannedIds.has(t.id) && !t.waiting_on;
    })
    .sort((a, b) => (dueOf(a) ?? '').localeCompare(dueOf(b) ?? ''));
  const plannedHours = (planned ?? []).reduce((x, i) => x + i.hours, 0);
  const shownElsewhere = new Set([...dueToday, ...overdue].map((t) => t.id));
  const allNext = nextPlanned
    .map((n) => ({ task: taskById.get(n.task_id)!, next: n }))
    .filter(({ task: t }) => !!t && isOpen(t) && !t.waiting_on && !t.blocked && !shownElsewhere.has(t.id));
  // Always try to show 5 tasks: today's open ones first, then the next planned ones.
  const openToday =
    (planned ?? []).filter((i) => {
      const t = taskById.get(i.task_id);
      return !!t && isOpen(t) && !occurrenceDone(t, i.occurrence);
    }).length + dueToday.length;
  const allWeek = allNext.map((n) => n.task);
  const week = allNext.filter(({ task }) => shown(task)).slice(0, Math.max(0, TODAY_TARGET - openToday));
  // Waiting on someone else and the date has come: chase them.
  const chase = open
    .filter((t) => !!t.waiting_on && !!t.waiting_until && t.waiting_until <= todayKey)
    .sort((a, b) => (a.waiting_until ?? '').localeCompare(b.waiting_until ?? ''));

  const hiddenPersonal = showPersonal
    ? 0
    : allMeetings.filter(isPersonal).length +
      allWeek.filter(isPersonal).length +
      allOpen.filter((t) => {
        if (!isPersonal(t) || plannedIds.has(t.id)) return false;
        const d = dueOf(t);
        return (!!d && d <= todayKey && !t.waiting_on) || (!!t.waiting_on && !!t.waiting_until && t.waiting_until <= todayKey);
      }).length;

  // Start-a-timer search: planned today first, then in progress, then work.
  const q = pick.trim().toLowerCase();
  const pickRank = (t: Task) =>
    (plannedIds.has(t.id) ? 0 : 4) + (t.status === 'in_progress' ? 0 : 2) + (projectById.get(t.project_id)?.kind === 'work' ? 0 : 1);
  // Search (same as the phone): nothing listed until you type; matches task or
  // project name; work tasks unless personal is shown.
  const pickList = !q
    ? []
    : allOpen
        .filter(
          (t) =>
            t.id !== running?.task_id &&
            shown(t) &&
            ((projectById.get(t.project_id)?.name ?? '') + ' ' + t.title).toLowerCase().includes(q)
        )
        .sort((a, b) => pickRank(a) - pickRank(b))
        .slice(0, 7);

  async function toggleTimer(task: Task) {
    if (running?.task_id === task.id) await stopTimer(db, running.id);
    else await startTimer(db, task.id);
    reload();
  }
  async function complete(task: Task, occurrence?: string) {
    await completeTask(db, task, occurrence);
    reload();
  }
  async function startFromPick(task: Task) {
    await startTimer(db, task.id);
    setPick('');
    reload();
  }
  async function addForToday() {
    const title = newTitle.trim();
    if (!title || !newProject) return;
    setNewTitle(''); // clear first so fast typing isn't lost
    await createTask(db, { title, project_id: newProject, due_date: todayKey });
    reload();
  }

  // `occurrence`: a repeating task's planned week (its own due date and done tick).
  const row = (task: Task, right?: React.ReactNode, occurrence?: string) => (
    <TaskRow
      key={task.id}
      task={task}
      due={occurrence ?? dueOf(task)}
      occurrenceDone={occurrenceDone(task, occurrence)}
      project={projectById.get(task.project_id)}
      running={running}
      selected={task.id === selectedId}
      right={right}
      compact={compact}
      onSelect={() => setSelectedId(task.id)}
      onToggleTimer={() => toggleTimer(task)}
      onComplete={() => complete(task, occurrence)}
    />
  );

  const now = new Date();
  const runningTask = running?.task_id ? taskById.get(running.task_id) : null;
  const runningLabel = runningTask?.title ?? projectById.get(running?.project_id ?? '')?.name ?? 'Timer';

  return (
    <View style={s.root}>
      <ScrollView style={s.main} contentContainerStyle={s.mainContent}>
        <View style={s.header}>
          <Text style={s.date}>
            {DAYS[now.getDay()]}, {now.getDate()} {MONTHS[now.getMonth()]}
          </Text>
          <View style={s.stats}>
            <Stat s={s} value={todaySeconds > 0 ? formatDuration(todaySeconds) : '0m'} label="logged today" />
            <Stat s={s} value={formatHours(Math.round(plannedHours * 100) / 100)} label="planned today" />
            <Stat s={s} value={weekSeconds > 0 ? formatDuration(weekSeconds) : '0m'} label="this week" />
          </View>
        </View>

        {/* Timer */}
        {running ? (
          <View style={[s.card, s.timerCard]}>
            <View style={{ flex: 1 }}>
              <Text style={s.timerLabel}>● Working on</Text>
              <Pressable onPress={() => runningTask && setSelectedId(runningTask.id)}>
                <Text style={s.timerTitle} numberOfLines={1}>
                  {runningLabel}
                </Text>
              </Pressable>
            </View>
            <ElapsedTime startTime={running.start_time} style={s.timerTime} />
            <Pressable
              style={s.pauseBtn}
              onPress={async () => {
                await pauseTimer(db);
                reload();
              }}
            >
              <Text style={s.pauseText}>⏸ Pause</Text>
            </Pressable>
            <Pressable
              style={s.stopBtn}
              onPress={async () => {
                await stopTimer(db, running.id);
                reload();
              }}
            >
              <Text style={s.stopText}>Stop</Text>
            </Pressable>
            {runningTask?.task_type === 'meeting' && (
              <Pressable
                style={s.stopBtn}
                onPress={async () => {
                  await complete(runningTask, todayKey);
                }}
              >
                <Text style={s.stopText}>Stop & close</Text>
              </Pressable>
            )}
          </View>
        ) : null}

        {/* Start a timer, or switch while one runs (the running one is paused). */}
        {(
          <View style={s.card}>
            <TextInput
              style={s.pickInput}
              value={pick}
              onChangeText={setPick}
              onSubmitEditing={() => pickList[0] && startFromPick(pickList[0])}
              placeholder={
                running
                  ? "🔍  Switch to a task…"
                  : "🔍  Any task…"
              }
              placeholderTextColor={c.textMuted}
            />
            {!!q && (
              <View style={s.pickList}>
                {pickList.length === 0 ? (
                  <Text style={s.muted}>No open tasks match.</Text>
                ) : (
                  pickList.map((t) => (
                    <Pressable
                      key={t.id}
                      onPress={() => startFromPick(t)}
                      style={(st) => [s.pickRow, (st as { hovered?: boolean }).hovered && s.pickRowHover]}
                    >
                      <View style={[s.dot, { backgroundColor: projectById.get(t.project_id)?.color ?? '#999' }]} />
                      <Text style={s.pickTitle} numberOfLines={1}>
                        {t.title}
                      </Text>
                      <Text style={s.muted}>
                        {projectById.get(t.project_id)?.name}
                        {plannedIds.has(t.id) ? ' · planned today' : t.status === 'in_progress' ? ' · in progress' : ''}
                      </Text>
                      <Text style={s.play}>▶</Text>
                    </Pressable>
                  ))
                )}
              </View>
            )}
            {/* One click = time on a whole project (assign it later), like the phone's ▶ buttons. */}
            <View style={s.chips}>
              {projects
                .filter((p) => !p.is_closed && p.kind === 'work')
                .map((p) => {
                  const on = !!running && !running.task_id && running.project_id === p.id;
                  return (
                    <Pressable
                      key={p.id}
                      style={(st) => [s.chip, (st as { hovered?: boolean }).hovered && s.pickRowHover, on && { backgroundColor: p.color, borderColor: p.color }]}
                      onPress={async () => {
                        if (on) return;
                        await startProjectTimer(db, p.id);
                        reload();
                      }}
                    >
                      <Text style={[s.chipText, on && { color: '#fff' }]}>{on ? '●' : '▶'}</Text>
                      <View style={[s.dot, { backgroundColor: on ? '#fff' : p.color }]} />
                      <Text style={[s.chipText, on && { color: '#fff' }]}>{p.name}</Text>
                    </Pressable>
                  );
                })}
            </View>
          </View>
        )}

        <UntaskedTime />

        {paused.length > 0 && (
          <View style={[s.card, { paddingVertical: 10 }]}>
            <PausedTimers paused={paused} hasRunning={!!running} onChange={reload} />
          </View>
        )}

        {meetings.length > 0 && (
          <Section s={s} title="Meetings" count={meetings.length}>
            {meetings.map((m) => (
              <Pressable
                key={m.id}
                onPress={() => setSelectedId(m.id)}
                style={(st) => [s.meetingRow, (st as { hovered?: boolean }).hovered && s.pickRowHover, m.id === selectedId && s.selected]}
              >
                <Text style={s.meetingTime}>{formatMeetingTime(m)}</Text>
                <View style={[s.dot, { backgroundColor: projectById.get(m.project_id)?.color ?? '#999' }]} />
                <Text style={s.pickTitle} numberOfLines={1}>
                  {m.title}
                </Text>
                {running?.task_id === m.id ? (
                  <Text style={s.mutedSm}>Running</Text>
                ) : (
                  <Pressable onPress={() => toggleTimer(m)}>
                    <Text style={s.play}>▶</Text>
                  </Pressable>
                )}
              </Pressable>
            ))}
          </Section>
        )}

        <Section
          s={s}
          title="Planned today"
          count={planned?.length}
          action={
            <Pressable onPress={() => router.push('/plan-week')}>
              <Text style={s.link}>Plan my week ›</Text>
            </Pressable>
          }
        >
          {planned === null ? (
            <Text style={s.muted}>No plan for this week yet.</Text>
          ) : planned.length === 0 ? (
            <Text style={s.muted}>Nothing planned today.</Text>
          ) : (
            planned.map((item, i) => {
              const t = taskById.get(item.task_id);
              if (!t) return null;
              return <View key={item.task_id + i}>{row(t, <Text style={s.hours}>{formatHours(item.hours)}</Text>, item.occurrence)}</View>;
            })
          )}
        </Section>

        {dueToday.length > 0 && (
          <Section s={s} title="Also due today" count={dueToday.length}>
            {dueToday.map((t) => row(t))}
          </Section>
        )}

        {chase.length > 0 && (
          <Section s={s} title="⏳ Time to chase" count={chase.length} danger>
            {chase.map((t) => row(t))}
          </Section>
        )}

        {overdue.length > 0 && (
          <Section s={s} title="Late" count={overdue.length} danger>
            {overdue.map((t) => row(t))}
          </Section>
        )}

        {week.length > 0 && (
          <Section s={s} title="Next" count={week.length}>
            {week.map(({ task, next }) => row(task, <Text style={s.hours}>{nextPlannedTag(next)}</Text>))}
          </Section>
        )}

        <ShowPersonalToggle shown={showPersonal} hiddenCount={hiddenPersonal} onToggle={() => setShowPersonal((v) => !v)} />

        <View style={s.addRow}>
          <Text style={s.addPlus}>＋</Text>
          <TextInput
            style={s.addInput}
            value={newTitle}
            onChangeText={setNewTitle}
            onSubmitEditing={addForToday}
            placeholder="Add a task due today and press Enter"
            placeholderTextColor={c.textMuted}
          />
          <Picker style={s.select} selectedValue={newProject} onValueChange={(v) => setNewProject(v)}>
            {projects
              .filter((p) => !p.is_closed && (showPersonal || p.kind !== 'personal' || p.id === newProject))
              .map((p) => (
                <Picker.Item key={p.id} label={p.name} value={p.id} />
              ))}
          </Picker>
        </View>
      </ScrollView>

      <View style={s.side}>
        {selectedId ? (
          <>
            <View style={[s.sideHeader, { paddingHorizontal: 16 }]}>
              <Text style={s.sideTitle}>Task</Text>
              <Pressable hitSlop={8} onPress={() => setSelectedId(null)}>
                <Text style={s.close}>✕</Text>
              </Pressable>
            </View>
            <TaskDetail key={selectedId} id={selectedId} embedded onChanged={reload} onDeleted={() => setSelectedId(null)} />
          </>
        ) : (
          <ScrollView contentContainerStyle={s.sideContent}>
            <Text style={s.mutedSm}>Click a task to see it here · ✓ done · ▶ timer</Text>
          </ScrollView>
        )}
      </View>
    </View>
  );
}

function Stat({ s, value, label }: { s: ReturnType<typeof createStyles>; value: string; label: string }) {
  return (
    <View style={s.stat}>
      <Text style={s.statValue}>{value}</Text>
      <Text style={s.statLabel}>{label}</Text>
    </View>
  );
}

function Section(props: {
  s: ReturnType<typeof createStyles>;
  title: string;
  count?: number;
  danger?: boolean;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  const { s } = props;
  return (
    <View style={s.section}>
      <View style={s.sectionHeader}>
        <Text style={[s.sectionTitle, props.danger && s.danger]}>{props.title}</Text>
        {props.count ? <Text style={s.mutedSm}>{props.count}</Text> : null}
        <View style={{ flex: 1 }} />
        {props.action}
      </View>
      {props.children}
    </View>
  );
}

function createStyles(c: ThemeColors) {
  return StyleSheet.create({
    root: { flex: 1, flexDirection: 'row', backgroundColor: c.background },
    main: { flexGrow: 1, flexShrink: 1, flexBasis: 640 },
    mainContent: { padding: 24, paddingBottom: 48, gap: 18, maxWidth: 980, width: '100%', alignSelf: 'center' },
    header: { flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 },
    date: { fontSize: 22, fontWeight: '700', color: c.text },
    stats: { flexDirection: 'row', gap: 22 },
    stat: { alignItems: 'flex-end' },
    statValue: { fontSize: 16, fontWeight: '700', color: c.text },
    statLabel: { fontSize: 11, color: c.textMuted },
    card: { backgroundColor: c.surface, borderRadius: 12, padding: 14, gap: 10 },
    timerCard: { flexDirection: 'row', alignItems: 'center', gap: 16, borderWidth: 1, borderColor: '#E11D48' },
    timerLabel: { fontSize: 11, fontWeight: '700', color: '#E11D48' },
    timerTitle: { fontSize: 17, fontWeight: '600', color: c.text, marginTop: 2 },
    timerTime: { fontSize: 24, fontWeight: '700', color: c.text },
    pauseBtn: { backgroundColor: c.surfaceAlt, borderRadius: 8, paddingHorizontal: 14, paddingVertical: 8 },
    pauseText: { color: c.text, fontWeight: '600' },
    stopBtn: { backgroundColor: c.danger, borderRadius: 8, paddingHorizontal: 18, paddingVertical: 8 },
    stopText: { color: '#fff', fontWeight: '700' },
    pickInput: {
      fontSize: 15,
      color: c.text,
      backgroundColor: c.background,
      borderWidth: 1,
      borderColor: c.border,
      borderRadius: 8,
      paddingHorizontal: 12,
      paddingVertical: 10,
    },
    pickList: { gap: 2 },
    pickRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 8, paddingVertical: 7, borderRadius: 6 },
    pickRowHover: { backgroundColor: c.surfaceAlt },
    pickTitle: { flex: 1, minWidth: 0, fontSize: 14, color: c.text, fontWeight: '500' },
    play: { fontSize: 11, color: c.textSecondary, width: 20, textAlign: 'center' },
    chips: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 },
    chip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: 14,
      borderWidth: 1,
      borderColor: c.border,
    },
    chipText: { fontSize: 12, color: c.text },
    dot: { width: 8, height: 8, borderRadius: 4 },
    section: { gap: 2 },
    sectionHeader: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 10, marginBottom: 4 },
    sectionTitle: { fontSize: 12, fontWeight: '700', color: c.textSecondary, textTransform: 'uppercase', letterSpacing: 0.4 },
    danger: { color: c.danger },
    meetingRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 10, paddingVertical: 7, borderRadius: 8 },
    meetingTime: { width: 96, fontSize: 13, fontWeight: '600', color: c.text },
    selected: { backgroundColor: c.surfaceAlt },
    hours: { width: 44, textAlign: 'right', fontSize: 12, fontWeight: '600', color: c.text },
    addRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      paddingHorizontal: 10,
      paddingVertical: 4,
      borderRadius: 8,
      borderWidth: 1,
      borderStyle: 'dashed',
      borderColor: c.border,
    },
    addPlus: { fontSize: 16, color: c.textMuted },
    addInput: { flex: 1, fontSize: 14, color: c.text, paddingVertical: 7 },
    select: {
      backgroundColor: c.background,
      color: c.text,
      borderWidth: 1,
      borderColor: c.border,
      borderRadius: 8,
      paddingHorizontal: 6,
      paddingVertical: 5,
      fontSize: 13,
      maxWidth: 170,
    },
    side: {
      flexGrow: 0,
      flexShrink: 0,
      width: 400,
      borderLeftWidth: 1,
      borderLeftColor: c.border,
      backgroundColor: c.background,
    },
    sideContent: { paddingHorizontal: 16, paddingBottom: 18, gap: 10 },
    sideHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingTop: 14 },
    sideTitle: { fontSize: 12, fontWeight: '700', color: c.textSecondary, textTransform: 'uppercase', letterSpacing: 0.4 },
    close: { fontSize: 16, color: c.textMuted },
    link: { fontSize: 13, color: c.link },
    muted: { fontSize: 13, color: c.textMuted },
    mutedSm: { fontSize: 12, color: c.textMuted },
    idea: { backgroundColor: c.surface, borderRadius: 10, borderLeftWidth: 4, padding: 12, gap: 4 },
    ideaTitle: { fontSize: 14, fontWeight: '600', color: c.text },
    ideaFooter: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 4 },
  });
}
