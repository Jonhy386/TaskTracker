// Calendar: the week's plan as a time view.
// Day = one day on an hour grid. Week = the work days side by side on the
// same grid. Meetings sit at their times; planned tasks fill the free time
// from 09:00 (see lib/timeline.ts). Uses the saved plan, or a preview with
// the default rules when the week has none.
// The past shows what really happened: time logged sits at its real times
// (past days, and today up to now). Today's plan fills the rest from now on.
import { useFocusEffect, useRouter } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { formatDateDMY, formatHours } from '../lib/format';
import { planWeek, withRemainingHours, type PlanDay } from '../lib/planner';
import { listProjects, listSessionsOverlapping, listTasks } from '../lib/queries';
import { useRemoteRefresh } from '../lib/remoteChanges';
import { useThemeColors, type ThemeColors } from '../lib/theme';
import { dayTimes, formatMin, hourRange, layoutDay, type DayTimes, type TimeBlock } from '../lib/timeline';
import type { Project, Task, TimeSession } from '../lib/types';
import { useSession } from '../lib/useSession';
import { loadDefaultRules, loadPlannedElsewhere, loadWeekPlan } from '../lib/weekPlans';
import { unlockedForWeek } from '../lib/dependencies';
import { fromDateKey, startOfWeek, toDateKey } from '../lib/workCalendar';
import { getCachedWorkSettings, loadWorkSettings } from '../lib/workSettings';
import { useIsDesktop } from '../lib/useDesktop';

const WEEKDAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DAY_PX = 72; // px per hour, day view
const WEEK_PX = 44; // px per hour, week view
const AXIS = 40;

type Mode = 'day' | 'week';

/** A calendar block: planned, or time really logged. */
type CalBlock = TimeBlock & { logged?: boolean; project_id?: string; sessionId?: string };

/** Logged time on one day, as blocks at their real times (clipped to the day). */
function loggedBlocks(sessions: TimeSession[], date: string, nowMs: number): CalBlock[] {
  const dayStart = fromDateKey(date).getTime();
  const dayEnd = dayStart + 24 * 3600e3;
  const out: CalBlock[] = [];
  for (const s of sessions) {
    const a = Math.max(new Date(s.start_time).getTime(), dayStart);
    const b = Math.min(s.end_time ? new Date(s.end_time).getTime() : nowMs, dayEnd);
    if (b - a < 60e3) continue;
    out.push({
      task_id: s.task_id ?? '',
      project_id: s.project_id,
      sessionId: s.id,
      start: (a - dayStart) / 60e3,
      end: (b - dayStart) / 60e3,
      meeting: false,
      excluded: false,
      continued: false,
      logged: true,
    });
  }
  return out.sort((x, y) => x.start - y.start);
}

const blockHours = (blocks: CalBlock[]) => blocks.reduce((sum, b) => sum + (b.end - b.start) / 60, 0);
const roundHours = (h: number) => Math.round(h * 4) / 4;

export default function CalendarScreen() {
  const db = useSQLiteContext();
  const router = useRouter();
  const c = useThemeColors();
  const styles = useMemo(() => createStyles(c), [c]);
  const { session } = useSession();
  const userId = session?.user.id;

  // Desktop: full width, opens on the week, taller hours and readable blocks.
  const isDesktop = useIsDesktop();
  const weekPx = isDesktop ? 64 : WEEK_PX;
  const dayPx = isDesktop ? 84 : DAY_PX;
  const todayKey = toDateKey(new Date());
  const [mode, setMode] = useState<Mode>(() => (isDesktop ? 'week' : 'day'));
  const [monday, setMonday] = useState(() => startOfWeek(new Date()));
  const [selected, setSelected] = useState(todayKey);
  const [days, setDays] = useState<PlanDay[] | null>(null);
  const [saved, setSaved] = useState(false);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [sessions, setSessions] = useState<TimeSession[]>([]);
  const [times, setTimes] = useState<DayTimes>(() => dayTimes(getCachedWorkSettings()));

  const weekKey = toDateKey(monday);

  const reload = useCallback(async () => {
    if (!userId) return;
    const weekEnd = new Date(monday);
    weekEnd.setDate(weekEnd.getDate() + 7);
    const [taskRows, projectRows, settings, plan, rules, sessionRows] = await Promise.all([
      listTasks(db),
      listProjects(db),
      loadWorkSettings(userId),
      loadWeekPlan(userId, weekKey),
      loadDefaultRules(userId),
      listSessionsOverlapping(db, monday.toISOString(), weekEnd.toISOString()),
    ]);
    setTasks(taskRows);
    setProjects(projectRows);
    setSessions(sessionRows.filter((s) => !s.paused || s.end_time));
    setTimes(dayTimes(settings));
    if (plan) {
      // Hours left, not the hours planned when the plan was saved.
      setDays(withRemainingHours(plan, taskRows).days);
      setSaved(true);
    } else {
      const plannedElsewhere = await loadPlannedElsewhere(userId, weekKey, toDateKey(startOfWeek(new Date())));
      const unlocked = await unlockedForWeek(db, userId, weekKey, toDateKey(startOfWeek(new Date())));
      const draft = planWeek({ tasks: taskRows, projects: projectRows, settings, weekStart: monday, rules, plannedElsewhere, unlocked });
      setDays(draft.days);
      setSaved(false);
    }
  }, [db, userId, weekKey, monday]);

  useRemoteRefresh(reload);
  useFocusEffect(
    useCallback(() => {
      reload();
    }, [reload])
  );

  const taskMap = useMemo(() => new Map(tasks.map((t) => [t.id, t])), [tasks]);
  const projectMap = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);

  const nowMs = Date.now();
  const nowMin = (() => {
    const n = new Date(nowMs);
    return n.getHours() * 60 + n.getMinutes();
  })();
  const logged = new Map((days ?? []).map((d) => [d.date, d.date <= todayKey ? loggedBlocks(sessions, d.date, nowMs) : []]));

  // Weekends only when something is on them.
  const shownDays = (days ?? []).filter((d) => {
    const wd = fromDateKey(d.date).getDay();
    return (wd !== 0 && wd !== 6) || d.items.length > 0 || (logged.get(d.date)?.length ?? 0) > 0;
  });

  function blocksFor(d: PlanDay): CalBlock[] {
    const done = logged.get(d.date) ?? [];
    // Past days: only what was logged.
    if (d.date < todayKey) return done;
    // Cancelled tasks can linger in an older saved plan: leave them out.
    const day = { ...d, items: d.items.filter((i) => taskMap.get(i.task_id)?.status !== 'cancelled') };
    if (d.date > todayKey) return layoutDay(day, taskMap, times);
    // Today: logged time up to now, then the plan from now on.
    const from = Math.max(times.dayStart, Math.ceil(nowMin / 5) * 5);
    const planned = layoutDay(day, taskMap, { ...times, dayStart: from }).filter(
      (b) => b.end > nowMin && !(b.meeting && done.some((l) => l.task_id === b.task_id))
    );
    return [...done, ...planned].sort((a, b) => a.start - b.start);
  }
  const layouts = new Map(shownDays.map((d) => [d.date, blocksFor(d)]));
  const weekIsPast = shownDays.length > 0 && shownDays.every((d) => d.date < todayKey);

  function shiftWeek(n: number) {
    const next = new Date(monday);
    next.setDate(next.getDate() + n * 7);
    setMonday(next);
    setDays(null);
    const nextKey = toDateKey(next);
    setSelected(todayKey >= nextKey && todayKey < toDateKey(new Date(next.getTime() + 7 * 864e5)) ? todayKey : nextKey);
  }

  const selectedDay = shownDays.find((d) => d.date === selected) ?? shownDays[0];

  function renderBlock(b: CalBlock, from: number, px: number, compact: boolean, key: string) {
    if (b.lunch) {
      const top = ((b.start - from) / 60) * px;
      const height = ((b.end - b.start) / 60) * px - 2;
      return (
        <View key={key} pointerEvents="none" style={[styles.block, styles.lunchBlock, { top, height }]}>
          <Text style={compact ? styles.blockTextSm : styles.lunchText}>🍽 {compact ? '' : 'Lunch'}</Text>
        </View>
      );
    }
    const task = b.task_id ? taskMap.get(b.task_id) : undefined;
    const project = projectMap.get(b.project_id ?? task?.project_id ?? '');
    // Logged personal time fills the day but stays anonymous.
    const masked = b.logged && project?.kind === 'personal';
    const color = (!masked && project?.color) || '#999';
    const done = task?.status === 'done' || task?.status === 'cancelled';
    const isMeeting = b.meeting || (b.logged && task?.task_type === 'meeting');
    const top = ((b.start - from) / 60) * px;
    const height = Math.max(((b.end - b.start) / 60) * px - 2, compact ? 10 : 16);
    const roomy = height >= (compact ? 26 : 36);
    const tiny = compact || height < 28;
    const title = masked ? 'Personal' : task?.title ?? (b.logged ? project?.name ?? '…' : '…');
    return (
      <Pressable
        key={key}
        disabled={masked}
        onPress={() =>
          task ? router.push(`/task/${task.id}`) : b.sessionId && router.push({ pathname: '/edit-session', params: { sessionId: b.sessionId } })
        }
        style={[
          styles.block,
          { top, height, borderLeftColor: color },
          b.logged
            ? { backgroundColor: color + (masked ? '33' : '66') }
            : b.meeting
              ? styles.meetingBlock
              : [styles.plannedBlock, { backgroundColor: color + '22', borderColor: color + '88', borderLeftColor: color }],
          tiny && { paddingVertical: 0 },
          !b.logged && (b.excluded || done) && { opacity: 0.4 },
        ]}
      >
        <Text style={[tiny ? styles.blockTextSm : styles.blockText, !compact && tiny && { fontSize: 12, lineHeight: 14, fontWeight: '600' }, !b.logged && done && styles.strike]} numberOfLines={roomy ? 2 : 1}>
          {b.logged && done ? '✓ ' : ''}
          {isMeeting ? '🗓 ' : ''}
          {b.continued ? '↳ ' : ''}
          {title}
        </Text>
        {roomy && !compact && (
          <Text style={styles.blockTime}>
            {formatMin(b.start)}–{formatMin(b.end)}
            {b.excluded ? ' · off' : ''}
          </Text>
        )}
      </Pressable>
    );
  }

  function renderGrid(from: number, to: number, px: number) {
    const lines = [];
    for (let m = from; m <= to; m += 60) {
      lines.push(
        <View key={m} style={[styles.hourLine, { top: ((m - from) / 60) * px }]}>
          <Text style={styles.hourLabel}>{formatMin(m)}</Text>
        </View>
      );
    }
    return lines;
  }

  function nowLine(date: string, from: number, to: number, px: number) {
    if (date !== todayKey) return null;
    const now = new Date();
    const m = now.getHours() * 60 + now.getMinutes();
    if (m < from || m > to) return null;
    return <View pointerEvents="none" style={[styles.now, { top: ((m - from) / 60) * px }]} />;
  }

  function renderDay(d: PlanDay) {
    const blocks = layouts.get(d.date) ?? [];
    if (blocks.length === 0) {
      return (
        <Text style={styles.empty}>
          {d.reason && d.reason !== 'Past' ? d.reason : d.date < todayKey ? 'Nothing logged.' : 'Nothing planned.'}
        </Text>
      );
    }
    const { from, to } = hourRange(blocks, d.capacity, times);
    const height = ((to - from) / 60) * dayPx;
    return (
      <View style={{ height: height + 12, marginTop: 8 }}>
        {renderGrid(from, to, dayPx)}
        <View style={[styles.lane, { left: AXIS }]}>
          {blocks.map((b, i) => renderBlock(b, from, dayPx, false, `${b.task_id}-${i}`))}
        </View>
        {nowLine(d.date, from, to, dayPx)}
      </View>
    );
  }

  function renderWeek() {
    const all = shownDays.flatMap((d) => layouts.get(d.date) ?? []);
    const maxCap = Math.max(...shownDays.map((d) => d.capacity), 0);
    const { from, to } = hourRange(all, maxCap, times);
    const height = ((to - from) / 60) * weekPx;
    return (
      <>
        <View style={[styles.weekHeader, { marginLeft: AXIS }]}>
          {shownDays.map((d) => {
            const date = fromDateKey(d.date);
            const off = d.capacity === 0 && d.reason && d.reason !== 'Past';
            const hours = roundHours(blockHours(logged.get(d.date) ?? []));
            return (
              <Pressable
                key={d.date}
                style={styles.weekCol}
                onPress={() => {
                  setSelected(d.date);
                  setMode('day');
                }}
              >
                <Text style={[styles.weekDay, d.date === todayKey && styles.todayText]}>{WEEKDAY[date.getDay()]}</Text>
                <Text style={[styles.weekDate, d.date === todayKey && styles.todayText]}>{date.getDate()}</Text>
                {off ? (
                  <Text style={styles.weekOff}>off</Text>
                ) : d.date <= todayKey && hours > 0 ? (
                  <Text style={styles.weekLogged}>{formatHours(hours)}</Text>
                ) : null}
              </Pressable>
            );
          })}
        </View>
        <View style={{ height: height + 12, marginTop: 4 }}>
          {renderGrid(from, to, weekPx)}
          <View style={[styles.weekLanes, { left: AXIS }]}>
            {shownDays.map((d) => (
              <View
                key={d.date}
                style={[styles.weekLane, d.capacity === 0 && d.reason && d.reason !== 'Past' && styles.offLane]}
              >
                {(layouts.get(d.date) ?? []).map((b, i) => renderBlock(b, from, weekPx, !isDesktop, `${d.date}-${i}`))}
                {nowLine(d.date, from, to, weekPx)}
              </View>
            ))}
          </View>
        </View>
      </>
    );
  }

  const usedHours = (d: PlanDay) =>
    Math.round(d.items.filter((i) => !i.excluded).reduce((s, i) => s + i.hours, 0) * 100) / 100;

  return (
    <ScrollView style={styles.container} contentContainerStyle={[styles.content, isDesktop && styles.contentDesktop]}>
      <View style={isDesktop ? styles.toolbar : undefined}>
      <View style={[styles.weekNav, isDesktop && styles.weekNavDesktop]}>
        <Pressable onPress={() => shiftWeek(-1)} hitSlop={12}>
          <Text style={styles.navArrow}>‹</Text>
        </Pressable>
        <Text style={styles.weekTitle}>
          {formatDateDMY(weekKey).slice(0, 5)} – {formatDateDMY(toDateKey(new Date(monday.getTime() + 4 * 864e5))).slice(0, 5)}
        </Text>
        <Pressable onPress={() => shiftWeek(1)} hitSlop={12}>
          <Text style={styles.navArrow}>›</Text>
        </Pressable>
      </View>

      <View style={[styles.segment, isDesktop && { width: 200 }]}>
        {(['day', 'week'] as const).map((m) => (
          <Pressable key={m} style={[styles.segItem, mode === m && styles.segItemOn]} onPress={() => setMode(m)}>
            <Text style={[styles.segText, mode === m && styles.segTextOn]}>{m === 'day' ? 'Day' : 'Week'}</Text>
          </Pressable>
        ))}
      </View>

      {!weekIsPast && (
        <Pressable onPress={() => router.push('/plan-week')}>
          <Text style={styles.status}>
            {saved ? '✓ Saved plan' : 'Not saved'} · <Text style={styles.link}>Plan my week ›</Text>
          </Text>
        </Pressable>
      )}
      </View>

      {!days ? (
        <ActivityIndicator style={{ marginTop: 32 }} />
      ) : mode === 'week' ? (
        renderWeek()
      ) : (
        <>
          <View style={styles.chips}>
            {shownDays.map((d) => {
              const date = fromDateKey(d.date);
              const on = d.date === selectedDay?.date;
              return (
                <Pressable key={d.date} style={[styles.chip, on && styles.chipOn]} onPress={() => setSelected(d.date)}>
                  <Text style={[styles.chipText, on && styles.chipTextOn]}>{WEEKDAY[date.getDay()]}</Text>
                  <Text style={[styles.chipDate, on && styles.chipTextOn]}>{date.getDate()}</Text>
                </Pressable>
              );
            })}
          </View>
          {selectedDay && (
            <>
              <Text style={styles.dayMeta}>
                {selectedDay.date < todayKey
                  ? `${formatHours(roundHours(blockHours(logged.get(selectedDay.date) ?? [])))} logged`
                  : selectedDay.capacity > 0
                    ? `${formatHours(usedHours(selectedDay))} planned of ${formatHours(selectedDay.capacity)}`
                    : selectedDay.reason}
              </Text>
              {renderDay(selectedDay)}
            </>
          )}
        </>
      )}
    </ScrollView>
  );
}

function createStyles(c: ThemeColors) {
  return StyleSheet.create({
    container: { flex: 1, backgroundColor: c.background },
    content: { padding: 16, paddingBottom: 48 },
    contentDesktop: { padding: 24 },
    toolbar: { flexDirection: 'row', alignItems: 'center', gap: 20, flexWrap: 'wrap' },
    weekNavDesktop: { marginBottom: 0, gap: 8, minWidth: 200 },
    weekNav: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 },
    navArrow: { fontSize: 26, color: c.text, paddingHorizontal: 8 },
    weekTitle: { fontSize: 16, fontWeight: '700', color: c.text },
    segment: { flexDirection: 'row', backgroundColor: c.surfaceAlt, borderRadius: 10, padding: 3 },
    segItem: { flex: 1, paddingVertical: 8, borderRadius: 8, alignItems: 'center' },
    segItemOn: { backgroundColor: c.background },
    segText: { fontSize: 14, color: c.textSecondary },
    segTextOn: { color: c.text, fontWeight: '600' },
    status: { fontSize: 12, color: c.textMuted, marginTop: 10 },
    link: { color: c.link },
    chips: { flexDirection: 'row', gap: 6, marginTop: 14 },
    chip: { flex: 1, alignItems: 'center', paddingVertical: 6, borderRadius: 10, backgroundColor: c.surfaceAlt },
    chipOn: { backgroundColor: c.accent },
    chipText: { fontSize: 12, color: c.textSecondary },
    chipDate: { fontSize: 15, fontWeight: '600', color: c.text },
    chipTextOn: { color: c.accentText },
    dayMeta: { fontSize: 13, color: c.textSecondary, marginTop: 12 },
    empty: { color: c.textMuted, marginTop: 24, textAlign: 'center' },
    hourLine: {
      position: 'absolute',
      left: 0,
      right: 0,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
    },
    hourLabel: { fontSize: 10, color: c.textMuted, marginTop: -7, width: AXIS - 6, backgroundColor: c.background },
    lane: { position: 'absolute', top: 0, bottom: 0, right: 0 },
    block: {
      position: 'absolute',
      left: 0,
      right: 0,
      borderRadius: 6,
      borderLeftWidth: 3,
      paddingHorizontal: 6,
      paddingVertical: 2,
      overflow: 'hidden',
    },
    meetingBlock: { backgroundColor: c.surfaceAlt },
    lunchBlock: { borderLeftColor: 'transparent', borderStyle: 'dashed', borderWidth: 1, borderColor: c.border, justifyContent: 'center' },
    lunchText: { fontSize: 12, color: c.textMuted },
    blockText: { fontSize: 13, fontWeight: '600', color: c.text },
    blockTextSm: { fontSize: 10, lineHeight: 12, color: c.text },
    blockTime: { fontSize: 11, color: c.textSecondary },
    strike: { textDecorationLine: 'line-through' },
    now: { position: 'absolute', left: AXIS - 4, right: 0, height: 2, backgroundColor: c.danger },
    weekHeader: { flexDirection: 'row', marginTop: 14, gap: 3 },
    weekCol: { flex: 1, alignItems: 'center', paddingVertical: 4 },
    weekDay: { fontSize: 11, color: c.textSecondary },
    weekDate: { fontSize: 15, fontWeight: '600', color: c.text },
    weekOff: { fontSize: 10, color: c.textMuted },
    todayText: { color: c.link },
    weekLanes: { position: 'absolute', top: 0, bottom: 0, right: 0, flexDirection: 'row', gap: 3 },
    weekLane: { flex: 1, position: 'relative' },
    offLane: { backgroundColor: c.surfaceAlt, opacity: 0.5, borderRadius: 6 },
    weekLogged: { fontSize: 10, color: c.textSecondary, fontWeight: '600' },
    plannedBlock: { borderWidth: 1, borderStyle: 'dashed', borderLeftWidth: 3 },
  });
}
