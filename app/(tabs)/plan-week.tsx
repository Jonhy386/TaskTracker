import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { listStaleTasks } from '../../lib/fridayReview';
import { useRemoteRefresh } from '../../lib/remoteChanges';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { DragHandle } from '../../components/DragHandle';
import { WeekObjectives } from '../../components/WeekObjectives';
import { showAlert } from '../../lib/alert';
import { formatDateDMY, formatHours, shortDate } from '../../lib/format';
import {
  DEFAULT_PLAN_RULES,
  PLAN_RULE_LABELS,
  planWeek,
  remainingHours,
  withRemainingHours,
  type PlanDay,
  type PlanItem,
  type PlanMoves,
  type PlanRule,
  type WeekPlan,
} from '../../lib/planner';
import { listProjects, listTasks } from '../../lib/queries';
import { unlockedForWeek } from '../../lib/dependencies';
import { useThemeColors, type ThemeColors } from '../../lib/theme';
import type { Project, Task } from '../../lib/types';
import { useSession } from '../../lib/useSession';
import { fromDateKey, planningWeek, startOfWeek, toDateKey } from '../../lib/workCalendar';
import { isoWeek } from '../../lib/planEmail';
import { formatDayShort, formatMeetingTime, isMeeting, isRepeatingTask, movedFrom, occurrenceDone, occurrenceKey } from '../../lib/meetings';
import { loadWorkSettings } from '../../lib/workSettings';
import { getAutoZoom, useIsDesktop } from '../../lib/useDesktop';
import {
  loadDefaultRules,
  loadPlannedElsewhere,
  loadWeekPlan,
  saveDefaultRules,
  saveWeekPlan,
  type SavedWeekPlan,
} from '../../lib/weekPlans';
import { currentEstimate } from '../../lib/estimate';

const WEEKDAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const REMOVE_ZONE = 72; // height of the drop zone at the bottom while dragging
const EDGE = 70; // auto-scroll band
// Desktop board sizes (px)
const MIN_COL = 200; // narrowest readable day column
const COL_GAP = 10;
const BOARD_GAP = 16;
const SIDE_W = 320;

function addDays(d: Date, n: number) {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
}

function weekLabel(monday: Date) {
  const fri = addDays(monday, 4);
  const thisMonday = startOfWeek(new Date());
  const rel =
    toDateKey(monday) === toDateKey(thisMonday)
      ? 'This week'
      : toDateKey(monday) === toDateKey(addDays(thisMonday, 7))
        ? 'Next week'
        : null;
  const range = `${shortDate(toDateKey(monday))} – ${shortDate(toDateKey(fri))}`;
  return { title: `Week ${isoWeek(toDateKey(monday))}`, sub: rel ? `${rel} · ${range}` : range };
}

type Shown =
  | { kind: 'saved'; plan: SavedWeekPlan }
  | { kind: 'draft'; plan: WeekPlan }
  | { kind: 'none' };

export default function PlanWeekScreen() {
  const db = useSQLiteContext();
  const router = useRouter();
  const c = useThemeColors();
  const styles = useMemo(() => createStyles(c), [c]);
  const { session } = useSession();
  const userId = session?.user.id;

  const params = useLocalSearchParams<{ week?: string }>();
  // Opens on the week to plan: this one until Friday, then the next one.
  // Weeks before it are done with, so there's no going back to them.
  const firstWeek = toDateKey(planningWeek());
  const [monday, setMonday] = useState(() => planningWeek());
  // Opened from the Friday review for a given week.
  useEffect(() => {
    if (params.week && /^\d{4}-\d{2}-\d{2}$/.test(params.week)) setMonday(startOfWeek(fromDateKey(params.week)));
  }, [params.week]);
  // Stale work tasks: dealt with in the Friday review before planning.
  const [staleCount, setStaleCount] = useState(0);
  const [rules, setRules] = useState<PlanRule[]>(DEFAULT_PLAN_RULES);
  const [defaultRules, setDefaultRules] = useState<PlanRule[]>(DEFAULT_PLAN_RULES);
  const [showRules, setShowRules] = useState(false);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [shown, setShown] = useState<Shown>({ kind: 'none' });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [excluded, setExcluded] = useState<string[]>([]);
  // Meetings are fixed, so they're hidden unless asked for (their hours still count).
  const [showMeetings, setShowMeetings] = useState(false);
  const [moves, setMoves] = useState<PlanMoves>({});
  // Hours per task already in saved plans of other weeks (for the Unplanned list).
  const [elsewhere, setElsewhere] = useState<Record<string, number>>({});
  // Unplanned list: work tasks only by default; personal ones one tap away.
  const [workOnly, setWorkOnly] = useState(true);
  const [bufferMinutes, setBufferMinutes] = useState(0);
  const [pickDayFor, setPickDayFor] = useState<string | null>(null);
  // Phone: the Unplanned list is folded away until asked for.
  const [showUnplanned, setShowUnplanned] = useState(false);
  // Phone: where each day sits in the scroll, so the day strip can jump there.
  const dayY = useRef(new Map<string, number>());
  const [boardWidth, setBoardWidth] = useState(0);

  // --- Drag state ---
  // Desktop: the week as day columns side by side (drag works across columns).
  const isDesktop = useIsDesktop();
  type Rect = { top: number; bottom: number; left: number; right: number };
  const [drag, setDrag] = useState<{ taskId: string; from: string; y: number; x: number } | null>(null);
  const [hover, setHover] = useState<string | null>(null); // day date | 'remove'
  const wrapRef = useRef<View>(null);
  const scrollRef = useRef<ScrollView>(null);
  const scrollY = useRef(0);
  const dragInfo = useRef<{
    wrap: Rect;
    scrollAtStart: number;
    days: { date: string; rect: Rect }[];
    lastY: number;
    lastX: number;
  } | null>(null);
  const dayRefs = useRef(new Map<string, View | null>());

  const load = useCallback(
    async (week: Date) => {
      if (!userId) return;
      setLoading(true);
      try {
        const [taskRows, projectRows, saved, defaults, other] = await Promise.all([
          listTasks(db),
          listProjects(db),
          loadWeekPlan(userId, toDateKey(week)),
          loadDefaultRules(userId),
          loadPlannedElsewhere(userId, toDateKey(week), toDateKey(startOfWeek(new Date()))),
        ]);
        setElsewhere(other);
        listStaleTasks(db, userId, { tasks: taskRows, projects: projectRows }).then((r) => setStaleCount(r.stale.length));
        loadWorkSettings(userId).then((s) => setBufferMinutes(s.bufferMinutes));
        setTasks(taskRows);
        setProjects(projectRows);
        setDefaultRules(defaults);
        setRules(saved?.rules?.length ? saved.rules : defaults);
        setExcluded(saved?.excluded ?? []);
        setMoves(saved?.moves ?? {});
        setShown(saved ? { kind: 'saved', plan: saved } : { kind: 'none' });
      } finally {
        setLoading(false);
      }
    },
    [db, userId]
  );

  useRemoteRefresh(() => {
    listTasks(db).then(setTasks);
    listProjects(db).then(setProjects);
  });

  useFocusEffect(
    useCallback(() => {
      load(monday);
    }, [load, monday])
  );

  async function generate(nextExcluded: string[] = excluded, nextMoves: PlanMoves = moves, autoSave = false) {
    if (!userId) return;
    const [settings, plannedElsewhere, unlocked] = await Promise.all([
      loadWorkSettings(userId),
      loadPlannedElsewhere(userId, toDateKey(monday), toDateKey(startOfWeek(new Date()))),
      unlockedForWeek(db, userId, toDateKey(monday), toDateKey(startOfWeek(new Date()))),
    ]);
    const [taskRows, projectRows] = await Promise.all([listTasks(db), listProjects(db)]);
    setElsewhere(plannedElsewhere);
    setBufferMinutes(settings.bufferMinutes);
    setTasks(taskRows);
    setProjects(projectRows);
    const plan = planWeek({
      tasks: taskRows,
      projects: projectRows,
      settings,
      weekStart: monday,
      rules,
      excluded: nextExcluded,
      moves: nextMoves,
      plannedElsewhere,
      unlocked,
    });
    if (!autoSave) {
      setShown({ kind: 'draft', plan });
      return;
    }
    try {
      setShown({ kind: 'saved', plan: await saveWeekPlan(userId, plan) });
    } catch (err) {
      setShown({ kind: 'draft', plan });
      showAlert('Could not save', err instanceof Error ? err.message : String(err));
    }
  }

  /** Planning a coming week: stale tasks first (Friday review), unless skipped. */
  function askThenGenerate() {
    const future = toDateKey(monday) > toDateKey(startOfWeek(new Date()));
    if (!future || staleCount === 0) {
      generate();
      return;
    }
    showAlert(
      `${staleCount} stale task${staleCount === 1 ? '' : 's'} first?`,
      'Some work tasks have been untouched for a while. Decide on them in the Friday review so the plan starts from a clean list.',
      [
        { text: 'Plan anyway', onPress: () => generate() },
        { text: 'Review them', onPress: () => router.push({ pathname: '/friday-review', params: { week: toDateKey(startOfWeek(new Date())) } }) },
      ]
    );
  }

  /** Moving by hand is a decision, so it's saved straight away. */
  function applyMove(taskId: string, target: string | null) {
    setPickDayFor(null);
    const next = { ...moves };
    if (target) next[taskId] = target;
    else delete next[taskId];
    setMoves(next);
    generate(excluded, next, true);
  }

  // --- Drag and drop ---
  const measure = (v: View | null) =>
    new Promise<Rect | null>((resolve) => {
      if (!v) return resolve(null);
      v.measureInWindow((x, y, w, h) => resolve({ top: y, bottom: y + h, left: x, right: x + w }));
    });

  async function startDrag(taskId: string, from: string, y: number, x: number) {
    setDrag({ taskId, from, y, x });
    const wrap = await measure(wrapRef.current);
    const days: { date: string; rect: Rect }[] = [];
    for (const [date, ref] of dayRefs.current) {
      const rect = await measure(ref);
      if (rect) days.push({ date, rect });
    }
    dragInfo.current = { wrap: wrap ?? { top: 0, bottom: 9999, left: 0, right: 9999 }, scrollAtStart: scrollY.current, days, lastY: y, lastX: x };
  }

  function targetAt(y: number, x: number): string | null {
    const info = dragInfo.current;
    if (!info) return null;
    if (y > info.wrap.bottom - REMOVE_ZONE) return 'remove';
    const shift = scrollY.current - info.scrollAtStart;
    const hit = info.days.find(
      (d) => y >= d.rect.top - shift && y <= d.rect.bottom - shift && x >= d.rect.left && x <= d.rect.right
    );
    return hit?.date ?? null;
  }

  function moveDrag(y: number, x: number) {
    if (dragInfo.current) {
      dragInfo.current.lastY = y;
      dragInfo.current.lastX = x;
    }
    setDrag((d) => (d ? { ...d, y, x } : d));
    setHover(targetAt(y, x));
  }

  function endDrag(dropped: boolean) {
    const d = drag;
    const target = dropped && dragInfo.current ? targetAt(dragInfo.current.lastY, dragInfo.current.lastX) : null;
    setDrag(null);
    setHover(null);
    dragInfo.current = null;
    if (!d || !target) return;
    if (target === 'remove') applyMove(d.taskId, 'removed');
    else if (target !== d.from) applyMove(d.taskId, target);
  }

  // Auto-scroll while holding a task near the top or bottom edge.
  useEffect(() => {
    if (!drag) return;
    const timer = setInterval(() => {
      const info = dragInfo.current;
      if (!info) return;
      const y = info.lastY;
      let dy = 0;
      if (y < info.wrap.top + EDGE) dy = -10;
      else if (y > info.wrap.bottom - REMOVE_ZONE - EDGE && y < info.wrap.bottom - REMOVE_ZONE) dy = 10;
      if (dy) {
        const next = Math.max(0, scrollY.current + dy);
        scrollRef.current?.scrollTo({ y: next, animated: false });
        scrollY.current = next;
        setHover(targetAt(y, info.lastX));
      }
    }, 16);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [!!drag]);

  async function save() {
    if (!userId || shown.kind !== 'draft') return;
    setSaving(true);
    try {
      const saved = await saveWeekPlan(userId, shown.plan);
      setShown({ kind: 'saved', plan: saved });
    } catch (err) {
      showAlert('Could not save', err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  function toggleMeeting(taskId: string, date: string) {
    const key = occurrenceKey(taskId, date);
    const next = excluded.includes(key) ? excluded.filter((k) => k !== key) : [...excluded, key];
    setExcluded(next);
    generate(next);
  }

  function moveRule(i: number, dir: -1 | 1) {
    const j = i + dir;
    if (j < 0 || j >= rules.length) return;
    const next = [...rules];
    [next[i], next[j]] = [next[j], next[i]];
    setRules(next);
  }

  async function makeDefault() {
    if (!userId) return;
    try {
      await saveDefaultRules(userId, rules);
      setDefaultRules(rules);
    } catch (err) {
      showAlert('Could not save', err instanceof Error ? err.message : String(err));
    }
  }

  const taskMap = useMemo(() => new Map(tasks.map((t) => [t.id, t])), [tasks]);
  const projectMap = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);
  const weekKey = toDateKey(monday);
  const rulesAreDefault = rules.join() === defaultRules.join();

  // A saved plan is a snapshot: tasks cancelled or deleted after saving are
  // left out here (and from the hours) until the plan is regenerated.
  const live = (i: PlanItem) => tasks.length === 0 || (taskMap.has(i.task_id) && taskMap.get(i.task_id)!.status !== 'cancelled');
  // Time logged since saving is taken off, so it shows the hours really left.
  const shownPlan = shown.kind === 'saved' ? withRemainingHours(shown.plan, tasks) : shown.kind === 'draft' ? shown.plan : null;
  const days: PlanDay[] = shownPlan ? shownPlan.days.map((d) => ({ ...d, items: d.items.filter(live) })) : [];
  const overflow: PlanItem[] = shownPlan ? shownPlan.overflow.filter(live) : [];
  const plannedIds = shownPlan ? new Set(days.flatMap((d) => d.items.filter((i) => !i.meeting).map((i) => i.task_id))) : null;
  const capacity = days.reduce((s, d) => s + d.capacity, 0);
  const meetingHoursOf = (d: PlanDay) =>
    Math.round(d.items.filter((i) => i.meeting && !i.excluded).reduce((x, i) => x + i.hours, 0) * 100) / 100;
  const usedHours = (d: PlanDay) => d.items.filter((i) => !i.excluded).reduce((x, i) => x + i.hours, 0);
  const planned = days.filter((d) => d.capacity > 0).reduce((s, d) => s + usedHours(d), 0);
  const draft = shown.kind === 'draft' ? shown.plan : null;

  function renderItem(item: PlanItem, key: string, late = false, day?: PlanDay, from = day?.date ?? 'overflow') {
    const task = taskMap.get(item.task_id);
    const project = task ? projectMap.get(task.project_id) : undefined;
    // A repeating task's occurrence ticked done counts as finished here.
    const finished = task?.status === 'done' || task?.status === 'cancelled' || occurrenceDone(task, item.occurrence);
    const draggable = !item.meeting && !finished && (!day || day.reason !== 'Past');
    const isDragged = drag?.taskId === item.task_id;
    // Works for saved plans too (not only fresh drafts).
    const due = item.occurrence ?? task?.due_date;
    const isLate = late || (!item.meeting && !!day && !!due && day.date > due);
    return (
      <Pressable
        key={key}
        style={[styles.item, isDesktop && styles.itemDesktop, isDragged && styles.itemDragging]}
        onPress={() => task && router.push(`/task/${task.id}`)}
      >
        {draggable && (
          <DragHandle
            color={c.textMuted}
            onStart={(y, x) => startDrag(item.task_id, from, y, x)}
            onMove={moveDrag}
            onEnd={endDrag}
          />
        )}
        <View style={[styles.dot, { backgroundColor: project?.color ?? '#999' }]} />
        <View style={{ flex: 1 }}>
          <Text style={[styles.itemTitle, (finished || item.excluded) && styles.finished]} numberOfLines={2}>
            {item.meeting ? `🗓 ${task ? formatMeetingTime(task) : ''}  ` : ''}
            {task?.pinned_week === weekKey ? '📌 ' : ''}
            {task?.title ?? 'Deleted task'}
          </Text>
          <Text style={styles.itemMeta}>
            {project?.name ?? ''}
            {task?.due_date && !task.repeat_days ? ` · due ${shortDate(task.due_date)}` : ''}
            {item.moved ? ' · ✋ moved' : ''}
            {task && day && movedFrom(task, day.date) ? ` · moved from ${formatDayShort(movedFrom(task, day.date)!)}` : ''}
            {finished && item.occurrence && task?.status !== 'cancelled' ? ` · ✓ done for ${formatDayShort(item.occurrence)}` : ''}
            {isLate && !finished && !item.offDay ? ' · ⚠ after due date' : ''}
            {item.offDay && !finished && item.occurrence
              ? ` · ⚠ ${formatDayShort(item.occurrence)} is off: drag it to the day you'll do it`
              : ''}
            {item.meeting && !item.excluded && day && day.capacity === 0 && day.reason !== 'Past'
              ? ` · ⚠ ${day.reason}`
              : ''}
          </Text>
        </View>
        <Text style={[styles.itemHours, item.excluded && styles.finished]}>{formatHours(item.hours)}</Text>
        {item.meeting && day && day.reason !== 'Past' && (
          <Pressable
            hitSlop={8}
            onPress={() => toggleMeeting(item.task_id, day.date)}
            style={[styles.toggle, !item.excluded && styles.toggleOn]}
          >
            <Text style={[styles.toggleText, !item.excluded && styles.toggleTextOn]}>{item.excluded ? 'Off' : 'On'}</Text>
          </Pressable>
        )}
      </Pressable>
    );
  }


  const label = weekLabel(monday);
  const canGoBack = weekKey > firstWeek;
  const weekNav = (
    <View style={[styles.weekNav, isDesktop && styles.weekNavDesktop]}>
      <Pressable hitSlop={12} disabled={!canGoBack} onPress={() => setMonday(addDays(monday, -7))}>
        <Text style={[styles.navArrow, !canGoBack && styles.navArrowOff]}>‹</Text>
      </Pressable>
      <View style={{ alignItems: 'center' }}>
        <Text style={styles.weekLabel}>{label.title}</Text>
        <Text style={styles.weekSub}>{label.sub}</Text>
      </View>
      <Pressable hitSlop={12} onPress={() => setMonday(addDays(monday, 7))}>
        <Text style={styles.navArrow}>›</Text>
      </Pressable>
    </View>
  );

  const rulesBox = showRules && (
    <View style={[styles.rulesBox, isDesktop && { maxWidth: 560 }]}>
      <Text style={styles.rulesTitle}>⚙️ Priority order · 📌 pinned first</Text>
      {rules.map((r, i) => (
        <View key={r} style={styles.ruleRow}>
          <Text style={styles.ruleText}>
            {i + 1}. {PLAN_RULE_LABELS[r]}
          </Text>
          <Pressable hitSlop={8} onPress={() => moveRule(i, -1)} disabled={i === 0}>
            <Text style={[styles.arrow, i === 0 && styles.arrowOff]}>▲</Text>
          </Pressable>
          <Pressable hitSlop={8} onPress={() => moveRule(i, 1)} disabled={i === rules.length - 1}>
            <Text style={[styles.arrow, i === rules.length - 1 && styles.arrowOff]}>▼</Text>
          </Pressable>
        </View>
      ))}
      {!rulesAreDefault && (
        <Pressable onPress={makeDefault}>
          <Text style={styles.link}>Make this my default order</Text>
        </Pressable>
      )}
    </View>
  );

  const hasManualMoves = Object.values(moves).some((v) => v !== 'removed');
  const undoMoves = () => {
    const kept = Object.fromEntries(Object.entries(moves).filter(([, v]) => v === 'removed'));
    setMoves(kept);
    generate(excluded, kept, true);
  };
  const iconBtn = (icon: string, onPress: () => void, on = false, key?: string) => (
    <Pressable key={key} hitSlop={6} onPress={onPress} style={[styles.iconBtn, on && styles.iconBtnOn]}>
      <Text style={styles.iconBtnText}>{icon}</Text>
    </Pressable>
  );

  // One row: the main button (Generate / Save / ✓ Saved), then small icon buttons.
  const actions = (
    <View style={[styles.actions, isDesktop && styles.actionsDesktop]}>
      {shown.kind === 'none' && (
        <Pressable style={[styles.button, styles.buttonPrimary, isDesktop && styles.buttonDesktop]} onPress={askThenGenerate}>
          <Text style={styles.buttonPrimaryText}>✨ Generate plan</Text>
        </Pressable>
      )}
      {shown.kind === 'draft' && (
        <Pressable style={[styles.button, styles.buttonPrimary, isDesktop && styles.buttonDesktop]} onPress={save} disabled={saving}>
          <Text style={styles.buttonPrimaryText}>{saving ? 'Saving…' : '💾 Save plan'}</Text>
        </Pressable>
      )}
      {shown.kind === 'saved' && (
        <View style={[styles.savedChip, isDesktop && styles.buttonDesktop]}>
          <Text style={styles.savedChipText}>✓ Saved</Text>
        </View>
      )}
      {shown.kind !== 'none' && iconBtn('↻', askThenGenerate)}
      {shown.kind !== 'none' && iconBtn('🗓', () => setShowMeetings((v) => !v), showMeetings)}
      {hasManualMoves && iconBtn('↩', undoMoves)}
      {iconBtn('⚙️', () => setShowRules(!showRules), showRules)}
      {staleCount > 0 && (
        <Pressable
          hitSlop={6}
          style={styles.staleChip}
          onPress={() => router.push({ pathname: '/friday-review', params: { week: toDateKey(startOfWeek(new Date())) } })}
        >
          <Text style={styles.staleChipText}>🧹 {staleCount}</Text>
        </Pressable>
      )}
    </View>
  );

  const weekOver = planned > capacity + 0.001;
  const summary = (
    <View style={[styles.summary, isDesktop && styles.summaryDesktop]}>
      <Text style={styles.summaryText}>
        <Text style={[styles.big, weekOver && styles.warn]}>{formatHours(Math.round(planned * 100) / 100)}</Text>
        {'  '}/ {formatHours(capacity)}
      </Text>
      <View style={styles.bar}>
        <View
          style={[
            styles.barFill,
            { width: `${capacity ? Math.min(100, (planned / capacity) * 100) : 0}%` },
            weekOver && { backgroundColor: c.warning },
          ]}
        />
      </View>
    </View>
  );

  // This week: days already gone are hidden (other weeks show every day).
  const todayKey = toDateKey(new Date());
  const isThisWeek = weekKey === toDateKey(startOfWeek(new Date()));
  const visibleDays = days.filter(
    (d) =>
      !(isThisWeek && d.date < todayKey) &&
      (d.capacity > 0 || d.items.length > 0 || (d.reason && d.reason !== 'Not a work day'))
  );

  // Desktop board layout, from the board's measured width. Wide: day columns
  // plus the side column. Narrower: side column moves below, and day columns
  // wrap into balanced rows (e.g. 3 + 2) so none gets thinner than MIN_COL.
  const n = Math.max(1, visibleDays.length);
  const sideBeside = boardWidth >= n * (MIN_COL + COL_GAP) + BOARD_GAP + SIDE_W;
  const colsWidth = sideBeside ? boardWidth - SIDE_W - BOARD_GAP : boardWidth;
  const fit = Math.max(1, Math.floor((colsWidth + COL_GAP) / (MIN_COL + COL_GAP)));
  const perRow = Math.ceil(n / Math.ceil(n / fit));
  const colWidth = boardWidth ? Math.floor((colsWidth - COL_GAP * (perRow - 1)) / perRow) - 1 : undefined;
  const wrapped = perRow < n;

  const dayBox = (d: PlanDay) => {
    const date = fromDateKey(d.date);
    const used = usedHours(d);
    const over = d.reason !== 'Past' && used > d.capacity + 0.001;
    const canDrop = d.reason !== 'Past';
    const isToday = d.date === toDateKey(new Date());
    return (
      <View
        key={d.date}
        ref={(r) => {
          if (canDrop) dayRefs.current.set(d.date, r);
          else dayRefs.current.delete(d.date);
        }}
        onLayout={isDesktop ? undefined : (e) => dayY.current.set(d.date, e.nativeEvent.layout.y)}
        style={[
          styles.day,
          styles.dropTarget,
          isDesktop && styles.dayColumn,
          isDesktop && colWidth != null && { flexGrow: 0, flexShrink: 0, flexBasis: 'auto', width: colWidth },
          isDesktop && wrapped && { minHeight: 220 },
          isDesktop && isToday && styles.dayToday,
          isDesktop && d.reason === 'Past' && styles.dayPast,
          hover === d.date && styles.dropHover,
        ]}
      >
        {isDesktop ? (
          <View style={styles.colHeader}>
            <Text style={[styles.dayHeader, { marginBottom: 0 }, isToday && { color: c.link }]}>
              {WEEKDAY[date.getDay()]} {shortDate(d.date)}
            </Text>
            <Text style={[styles.dayMeta, over && styles.warn]}>
              {d.capacity > 0
                ? `${formatHours(Math.round(used * 100) / 100)} / ${formatHours(d.capacity)}${over ? ' ⚠' : ''}`
                : d.reason}
            </Text>
            {d.capacity > 0 && (
              <View style={[styles.bar, { height: 4, marginTop: 6 }]}>
                <View
                  style={[
                    styles.barFill,
                    { height: 4, width: `${Math.min(100, (used / d.capacity) * 100)}%` },
                    over && { backgroundColor: c.warning },
                  ]}
                />
              </View>
            )}
          </View>
        ) : (
          <View style={styles.dayHeadRow}>
            <Text style={[styles.dayHeader, { marginBottom: 0 }, isToday && { color: c.link }]}>
              {WEEKDAY[date.getDay()]} {shortDate(d.date)}
            </Text>
            {d.capacity > 0 ? (
              <>
                <View style={[styles.bar, styles.dayBar]}>
                  <View
                    style={[
                      styles.barFill,
                      { height: 6, width: `${Math.min(100, (used / d.capacity) * 100)}%` },
                      over && { backgroundColor: c.warning },
                    ]}
                  />
                </View>
                <Text style={[styles.dayMeta, over && styles.warn]}>
                  {formatHours(Math.round(used * 100) / 100)} / {formatHours(d.capacity)}
                  {over ? ' ⚠' : ''}
                </Text>
              </>
            ) : (
              <Text style={[styles.dayMeta, { flex: 1, textAlign: 'right' }]}>{d.reason}</Text>
            )}
          </View>
        )}
        {!showMeetings && meetingHoursOf(d) > 0 && (
          <Text style={styles.free}>🗓 {formatHours(meetingHoursOf(d))}</Text>
        )}
        {d.items.map((it, idx) =>
          !showMeetings && it.meeting ? null : renderItem(it, `${d.date}-${idx}`, !!draft?.late.includes(it.task_id), d)
        )}
        {d.capacity > 0 && d.items.length === 0 && <Text style={styles.free}>—</Text>}
      </View>
    );
  };

  const dayStrip = !isDesktop && visibleDays.some((d) => d.capacity > 0) && (
    <View style={styles.strip}>
      {visibleDays.map((d) => {
        const used = usedHours(d);
        const over = d.capacity > 0 && used > d.capacity + 0.001;
        const pct = d.capacity > 0 ? Math.min(1, used / d.capacity) : 0;
        const isToday = d.date === toDateKey(new Date());
        return (
          <Pressable
            key={d.date}
            style={styles.stripDay}
            onPress={() => {
              const y = dayY.current.get(d.date);
              if (y != null) scrollRef.current?.scrollTo({ y: Math.max(0, y - 8), animated: true });
            }}
          >
            <View style={[styles.stripTrack, d.capacity === 0 && styles.stripOff]}>
              <View
                style={[
                  styles.stripFill,
                  { height: `${pct * 100}%` },
                  over && { backgroundColor: c.warning },
                ]}
              />
            </View>
            <Text style={[styles.stripLabel, isToday && { color: c.link }]}>{WEEKDAY[fromDateKey(d.date).getDay()]}</Text>
            <Text style={[styles.stripHours, over && styles.warn]}>{d.capacity > 0 ? formatHours(Math.round(used * 10) / 10) : '–'}</Text>
          </Pressable>
        );
      })}
    </View>
  );

  // --- Unplanned: open tasks that aren't on any day of this week ---
  const inWeek = new Set(days.flatMap((d) => d.items.map((i) => i.task_id)));
  const overflowHours = new Map(overflow.map((i) => [i.task_id, i.hours]));
  const weekEnd = days.length ? days[days.length - 1].date : weekKey;
  const dropDays = visibleDays.filter((d) => d.reason !== 'Past');
  const isWork = (t: Task) => projectMap.get(t.project_id)?.kind === 'work' && !projectMap.get(t.project_id)?.is_closed;
  const whyUnplanned = (t: Task): { text: string; warn?: boolean } => {
    if (moves[t.id] === 'removed') return { text: 'Removed from this week' };
    if (!isWork(t)) return { text: 'Not a work project' };
    if (t.waiting_on) return { text: `⏳ ${t.waiting_on}` };
    if (t.blocked) return { text: '🔒 Waits for another task' };
    if (currentEstimate(t) == null) return { text: 'No estimate', warn: true };
    if (remainingHours(t) <= 0) return { text: 'Estimate used up', warn: true };
    if (overflowHours.has(t.id)) return { text: `Doesn't fit · ${formatHours(overflowHours.get(t.id)!)}`, warn: true };
    if (elsewhere[t.id]) return { text: 'Planned in another week' };
    if (t.start_date && t.start_date > weekEnd) return { text: `Starts ${shortDate(t.start_date)}` };
    return { text: shown.kind === 'saved' ? 'New since the plan was saved' : 'Not planned' };
  };
  const unplanned = tasks
    .filter(
      (t) =>
        (t.status === 'not_started' || t.status === 'in_progress') &&
        !isMeeting(t) &&
        !isRepeatingTask(t) &&
        !inWeek.has(t.id) &&
        (!workOnly || isWork(t))
    )
    .sort(
      (a, b) =>
        Number(isWork(b)) - Number(isWork(a)) ||
        (a.due_date ?? '9999').localeCompare(b.due_date ?? '9999') ||
        a.title.localeCompare(b.title)
    );

  const unplannedRow = (t: Task) => {
    const project = projectMap.get(t.project_id);
    const why = whyUnplanned(t);
    const picking = pickDayFor === t.id;
    return (
      <View key={t.id} style={[styles.item, styles.unplannedItem, isDesktop && styles.itemDesktop, drag?.taskId === t.id && styles.itemDragging]}>
        <View style={styles.unplannedRow}>
          {dropDays.length > 0 && (
            <DragHandle
              color={c.textMuted}
              onStart={(y, x) => startDrag(t.id, 'unplanned', y, x)}
              onMove={moveDrag}
              onEnd={endDrag}
            />
          )}
          <View style={[styles.dot, { backgroundColor: project?.color ?? '#999' }]} />
          <Pressable style={{ flex: 1, minWidth: 0 }} onPress={() => router.push(`/task/${t.id}`)}>
            <Text style={styles.itemTitle} numberOfLines={2}>
              {t.title}
            </Text>
            <View style={styles.metaRow}>
              <Text style={styles.itemMeta} numberOfLines={1}>
                {project?.name ?? ''}
                {t.due_date ? ` · due ${shortDate(t.due_date)}` : ''}
              </Text>
              <View style={[styles.pill, why.warn && styles.pillWarn]}>
                <Text style={[styles.pillText, why.warn && styles.warn]}>{why.text}</Text>
              </View>
            </View>
          </Pressable>
          {moves[t.id] === 'removed' && (
            <Pressable hitSlop={8} onPress={() => applyMove(t.id, null)}>
              <Text style={styles.link}>Restore</Text>
            </Pressable>
          )}
          {dropDays.length > 0 && (
            <Pressable hitSlop={8} onPress={() => setPickDayFor(picking ? null : t.id)} style={[styles.addBtn, picking && styles.toggleOn]}>
              <Text style={[styles.toggleText, picking && styles.toggleTextOn]}>{picking ? 'Cancel' : '+ Day'}</Text>
            </Pressable>
          )}
        </View>
        {picking && (
          <View style={styles.dayChips}>
            {dropDays.map((d) => (
              <Pressable key={d.date} style={styles.dayChip} onPress={() => applyMove(t.id, d.date)}>
                <Text style={styles.dayChipText}>
                  {WEEKDAY[fromDateKey(d.date).getDay()]} {Number(d.date.slice(8, 10))}
                </Text>
              </Pressable>
            ))}
          </View>
        )}
      </View>
    );
  };

  const unplannedOpen = isDesktop || showUnplanned;
  const needsLook = unplanned.filter((t) => whyUnplanned(t).warn).length;
  const unplannedBox = (
    <View style={[styles.day, isDesktop && styles.sideBox]}>
      <Pressable
        style={[styles.unplannedHeader, !isDesktop && styles.unplannedHeaderPhone]}
        disabled={isDesktop}
        onPress={() => setShowUnplanned((v) => !v)}
      >
        <Text style={[styles.dayHeader, { marginBottom: 0 }]}>📥 Unplanned</Text>
        <View style={styles.countBadge}>
          <Text style={styles.countBadgeText}>{unplanned.length}</Text>
        </View>
        {needsLook > 0 && (
          <View style={[styles.pill, styles.pillWarn]}>
            <Text style={[styles.pillText, styles.warn]}>⚠ {needsLook}</Text>
          </View>
        )}
        <View style={{ flex: 1 }} />
        {unplannedOpen && (
          <Pressable hitSlop={8} onPress={() => setWorkOnly((v) => !v)} style={[styles.iconBtn, styles.iconBtnSmall, !workOnly && styles.iconBtnOn]}>
            <Text style={styles.pillText}>{workOnly ? '💼' : '💼 + 🏠'}</Text>
          </Pressable>
        )}
        {!isDesktop && <Text style={styles.chevron}>{showUnplanned ? '▾' : '▸'}</Text>}
      </Pressable>
      {unplannedOpen &&
        (unplanned.length === 0 ? <Text style={styles.free}>✓</Text> : unplanned.map(unplannedRow))}
    </View>
  );

  // Tasks partly planned this week: the hours that didn't fit.
  const partlyPlanned = overflow.filter((i) => inWeek.has(i.task_id));

  const extras = (
    <>
      {unplannedBox}
      {partlyPlanned.length > 0 && (
        <View style={[styles.day, isDesktop && styles.sideBox]}>
          <Text style={[styles.dayHeader, styles.warn]}>⚠ Doesn't fit</Text>
          {partlyPlanned.map((it, idx) => renderItem(it, `of-${idx}`, false, undefined, 'overflow'))}
        </View>
      )}
    </>
  );

  // Positions from the pointer are in screen pixels; the page may be zoomed (see useAutoZoom).
  const zoom = getAutoZoom();
  const overlays = drag && (
    <>
      <View
        pointerEvents="none"
        style={[
          styles.ghost,
          { top: (drag.y - (dragInfo.current?.wrap.top ?? 0)) / zoom - 22 },
          isDesktop && { left: (drag.x - (dragInfo.current?.wrap.left ?? 0)) / zoom - 20, right: 'auto', width: 260 },
        ]}
      >
        <Text style={styles.itemTitle} numberOfLines={1}>
          {taskMap.get(drag.taskId)?.title ?? ''}
        </Text>
      </View>
      <View pointerEvents="none" style={[styles.removeZone, hover === 'remove' && styles.removeZoneHover]}>
        <Text style={styles.removeText}>🗑  Out of this week</Text>
      </View>
    </>
  );

  if (isDesktop) {
    return (
      <View ref={wrapRef} style={styles.container}>
        <ScrollView
          ref={scrollRef}
          style={styles.container}
          contentContainerStyle={styles.contentDesktop}
          scrollEnabled={!drag}
          scrollEventThrottle={16}
          onScroll={(e) => (scrollY.current = e.nativeEvent.contentOffset.y)}
        >
          <View style={styles.toolbar}>
            {weekNav}
            {shown.kind !== 'none' && !loading ? summary : <View style={{ flex: 1 }} />}
            {actions}
          </View>
          {rulesBox}
          {!loading && <WeekObjectives userId={userId} weekKey={weekKey} tasks={tasks} projects={projects} plannedIds={plannedIds} />}
          {loading ? (
            <ActivityIndicator style={{ marginTop: 24 }} />
          ) : shown.kind === 'none' ? (
            <Text style={styles.empty}>🗓️</Text>
          ) : (
            <View
              style={[styles.board, !sideBeside && { flexDirection: 'column', alignItems: 'stretch' }]}
              onLayout={(e) => setBoardWidth(Math.floor(e.nativeEvent.layout.width))}
            >
              <View style={[styles.columns, !sideBeside && { flexGrow: 0, flexShrink: 0, flexBasis: 'auto' }]}>{visibleDays.map(dayBox)}</View>
              <View style={[styles.sideCol, !sideBeside && { width: '100%', maxWidth: 720 }]}>{extras}</View>
            </View>
          )}
        </ScrollView>
        {overlays}
      </View>
    );
  }

  return (
    <View ref={wrapRef} style={styles.container}>
    <ScrollView
      ref={scrollRef}
      style={styles.container}
      contentContainerStyle={styles.content}
      scrollEnabled={!drag}
      scrollEventThrottle={16}
      onScroll={(e) => (scrollY.current = e.nativeEvent.contentOffset.y)}
    >
      {weekNav}
      {!loading && shown.kind !== 'none' && summary}
      {!loading && shown.kind !== 'none' && dayStrip}
      {actions}
      {rulesBox}
      {!loading && <WeekObjectives userId={userId} weekKey={weekKey} tasks={tasks} projects={projects} plannedIds={plannedIds} />}

      {loading ? (
        <ActivityIndicator style={{ marginTop: 24 }} />
      ) : shown.kind === 'none' ? (
        <Text style={styles.empty}>🗓️</Text>
      ) : (
        <>
          {visibleDays.map(dayBox)}
          {extras}
        </>
      )}
    </ScrollView>
    {overlays}
    </View>
  );
}

function createStyles(c: ThemeColors) {
  return StyleSheet.create({
    container: { flex: 1, backgroundColor: c.background },
    content: { padding: 16, paddingBottom: 48 },
    // Desktop board
    contentDesktop: { padding: 20, paddingBottom: 110, gap: 10 },
    toolbar: { flexDirection: 'row', alignItems: 'center', gap: 16, flexWrap: 'wrap' },
    weekNavDesktop: { marginBottom: 0, gap: 4, minWidth: 260 },
    rulesHeaderDesktop: { paddingVertical: 8, maxWidth: 560 },
    actionsDesktop: { marginTop: 0 },
    buttonDesktop: { flexGrow: 0, flexShrink: 0, flexBasis: 'auto', paddingHorizontal: 18, paddingVertical: 9 },
    summaryDesktop: { flex: 1, minWidth: 260, marginTop: 0, gap: 4 },
    board: { flexDirection: 'row', alignItems: 'flex-start', gap: BOARD_GAP, marginTop: 8 },
    columns: { flex: 1, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'stretch', gap: COL_GAP, minWidth: 0 },
    unplannedItem: { flexDirection: 'column', alignItems: 'stretch', gap: 6 },
    unplannedRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    unplannedHeader: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 4 },
    addBtn: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 10, borderWidth: 1, borderColor: c.border },
    dayChips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, paddingLeft: 4 },
    dayChip: { paddingHorizontal: 10, paddingVertical: 5, borderRadius: 8, backgroundColor: c.surfaceAlt },
    dayChipText: { color: c.text, fontSize: 13 },
    dayColumn: {
      flex: 1,
      minWidth: 0,
      marginTop: 0,
      marginHorizontal: 0,
      padding: 8,
      minHeight: 420,
      backgroundColor: c.surface,
      borderColor: c.border,
    },
    dayToday: { borderColor: c.link },
    dayPast: { opacity: 0.6 },
    colHeader: { paddingHorizontal: 4, paddingBottom: 8, marginBottom: 6, borderBottomWidth: 1, borderBottomColor: c.border },
    sideCol: { width: SIDE_W, flexShrink: 0 },
    sideBox: { marginTop: 0, marginBottom: 14 },
    itemDesktop: { backgroundColor: c.background, padding: 8, gap: 8 },
    weekNav: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 },
    navArrow: { fontSize: 28, color: c.text, paddingHorizontal: 12 },
    navArrowOff: { color: c.border },
    weekLabel: { fontSize: 19, fontWeight: '800', color: c.text },
    weekSub: { fontSize: 12, color: c.textMuted, marginTop: 1 },
    rulesTitle: { color: c.textSecondary, fontSize: 13, fontWeight: '600' },
    iconBtn: {
      minWidth: 44,
      height: 44,
      paddingHorizontal: 10,
      borderRadius: 10,
      borderWidth: 1,
      borderColor: c.border,
      alignItems: 'center',
      justifyContent: 'center',
    },
    iconBtnSmall: { minWidth: 0, height: 28, paddingHorizontal: 8, borderRadius: 8 },
    iconBtnOn: { backgroundColor: c.surfaceAlt, borderColor: c.link },
    iconBtnText: { fontSize: 18, color: c.text },
    savedChip: {
      flex: 1,
      borderRadius: 10,
      paddingVertical: 12,
      alignItems: 'center',
      backgroundColor: c.surface,
    },
    savedChipText: { color: '#059669', fontWeight: '700' },
    staleChip: {
      height: 44,
      paddingHorizontal: 10,
      borderRadius: 10,
      backgroundColor: c.surfaceAlt,
      alignItems: 'center',
      justifyContent: 'center',
    },
    staleChipText: { color: c.warning, fontWeight: '700', fontSize: 14 },
    big: { fontSize: 26, fontWeight: '800', color: c.text },
    dayHeadRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 6 },
    dayBar: { flex: 1, height: 6 },
    strip: { flexDirection: 'row', gap: 8, marginTop: 14 },
    stripDay: { flex: 1, alignItems: 'center', gap: 3 },
    stripTrack: {
      width: '100%',
      height: 56,
      borderRadius: 8,
      backgroundColor: c.surfaceAlt,
      overflow: 'hidden',
      justifyContent: 'flex-end',
    },
    stripOff: { opacity: 0.35 },
    stripFill: { width: '100%', backgroundColor: c.link, borderRadius: 8 },
    stripLabel: { fontSize: 12, fontWeight: '700', color: c.text },
    stripHours: { fontSize: 11, color: c.textMuted },
    metaRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 2, flexWrap: 'wrap' },
    pill: { paddingHorizontal: 7, paddingVertical: 1, borderRadius: 8, backgroundColor: c.surfaceAlt },
    pillWarn: { backgroundColor: 'rgba(217,119,6,0.14)' },
    pillText: { fontSize: 11, color: c.textSecondary },
    countBadge: { minWidth: 22, paddingHorizontal: 6, height: 20, borderRadius: 10, backgroundColor: c.surfaceAlt, alignItems: 'center', justifyContent: 'center' },
    countBadgeText: { fontSize: 12, fontWeight: '700', color: c.text },
    unplannedHeaderPhone: { backgroundColor: c.surface, borderRadius: 10, padding: 12, marginBottom: 8 },
    chevron: { fontSize: 16, color: c.textMuted, marginLeft: 4 },
    rulesHeader: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      backgroundColor: c.surface,
      borderRadius: 10,
      padding: 12,
    },
    rulesHeaderText: { color: c.textSecondary, fontSize: 13, flex: 1, marginRight: 8 },
    link: { color: c.link, fontSize: 13 },
    rulesBox: { backgroundColor: c.surface, borderRadius: 10, padding: 12, marginTop: 6, gap: 8 },
    ruleRow: { flexDirection: 'row', alignItems: 'center', gap: 14 },
    ruleText: { flex: 1, color: c.text, fontSize: 14 },
    arrow: { color: c.text, fontSize: 14 },
    arrowOff: { color: c.border },
    actions: { flexDirection: 'row', gap: 8, marginTop: 14, alignItems: 'center' },
    button: {
      flex: 1,
      borderRadius: 10,
      paddingVertical: 12,
      alignItems: 'center',
      borderWidth: 1,
      borderColor: c.border,
    },
    buttonPrimary: { backgroundColor: c.accent, borderColor: c.accent },
    buttonText: { color: c.text, fontWeight: '600' },
    buttonPrimaryText: { color: c.accentText, fontWeight: '600' },
    helper: { color: c.textMuted, fontSize: 12, marginTop: 8 },
    empty: { color: c.textMuted, textAlign: 'center', marginTop: 40, fontSize: 48, opacity: 0.4 },
    summary: { marginTop: 4, gap: 8 },
    summaryText: { color: c.textSecondary, fontSize: 14 },
    bold: { color: c.text, fontWeight: '700' },
    bar: { height: 8, borderRadius: 4, backgroundColor: c.surfaceAlt, overflow: 'hidden' },
    barFill: { height: 8, backgroundColor: c.text },
    day: { marginTop: 18 },
    dayHeader: { fontSize: 15, fontWeight: '700', color: c.text, marginBottom: 6 },
    dayMeta: { fontWeight: '400', color: c.textMuted, fontSize: 13 },
    warn: { color: c.warning },
    item: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      backgroundColor: c.surface,
      borderRadius: 10,
      padding: 10,
      marginBottom: 6,
    },
    dot: { width: 10, height: 10, borderRadius: 5 },
    itemTitle: { color: c.text, fontSize: 14, fontWeight: '600' },
    itemMeta: { color: c.textMuted, fontSize: 12, marginTop: 2 },
    itemHours: { color: c.text, fontSize: 14, fontWeight: '600' },
    finished: { textDecorationLine: 'line-through', color: c.textMuted },
    free: { color: c.textMuted, fontSize: 13, marginLeft: 4 },
    itemDragging: { opacity: 0.35 },
    // Same box with or without a drag, so nothing shifts when dragging starts.
    dropTarget: { borderRadius: 10, borderWidth: 1, borderColor: 'transparent', padding: 4, marginHorizontal: -5 },
    dropHover: { borderColor: c.link, borderStyle: 'dashed', backgroundColor: c.surfaceAlt },
    ghost: {
      position: 'absolute',
      left: 24,
      right: 24,
      padding: 12,
      borderRadius: 10,
      backgroundColor: c.surface,
      borderWidth: 1,
      borderColor: c.link,
      shadowColor: '#000',
      shadowOpacity: 0.3,
      shadowRadius: 8,
      elevation: 6,
    },
    removeZone: {
      position: 'absolute',
      left: 0,
      right: 0,
      bottom: 0,
      height: REMOVE_ZONE,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: c.surfaceAlt,
      borderTopWidth: 1,
      borderColor: c.border,
    },
    removeZoneHover: { backgroundColor: c.danger },
    removeText: { color: c.text, fontWeight: '600' },
    toggle: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 10, borderWidth: 1, borderColor: c.border, marginLeft: 4 },
    toggleOn: { backgroundColor: c.accent, borderColor: c.accent },
    toggleText: { fontSize: 12, lineHeight: 16, color: c.textSecondary },
    toggleTextOn: { color: c.accentText, fontWeight: '600' },
  });
}
