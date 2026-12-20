import { useFocusEffect, useRouter, type Href } from 'expo-router';
import { useRemoteRefresh } from '../../lib/remoteChanges';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { formatDateDMY, formatHours } from '../../lib/format';
import { remainingHours } from '../../lib/planner';
import { effectiveDue, isRepeatingTask } from '../../lib/meetings';
import { getDayProjectTotals, listProjects, listTasks } from '../../lib/queries';
import { useThemeColors, type ThemeColors } from '../../lib/theme';
import type { Project, Task } from '../../lib/types';
import { useSession } from '../../lib/useSession';
import { getCachedWeekPlan, loadWeekPlan, type SavedWeekPlan } from '../../lib/weekPlans';
import { loadRegisteredDays, pendingRegistration, REGISTRATION_LOOKBACK_DAYS } from '../../lib/registeredDays';
import { fromDateKey, isWorkDay, startOfWeek, toDateKey, workWeek } from '../../lib/workCalendar';
import { getCachedWorkSettings, loadWorkSettings } from '../../lib/workSettings';
import { useIsDesktop } from '../../lib/useDesktop';
import { currentEstimate } from '../../lib/estimate';

const TREND_WEEKS = 6;
const TREND_DAYS = 6;
const WEEKDAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

interface TrendPoint {
  key: string;
  label: string;
  logged: number;
  capacity: number;
}
const round1 = (h: number) => Math.round(h * 10) / 10;

function addDays(d: Date, n: number) {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
}

interface Data {
  todayKey: string;
  weekEnd: string;
  workLogged: number;
  capacity: number;
  /** Capacity of work days up to and including today. */
  capacitySoFar: number;
  plan: SavedWeekPlan | null;
  planDone: number;
  planTotal: number;
  overdue: Task[];
  dueThisWeek: Task[];
  noEstimate: Task[];
  overEstimate: Task[];
  openWork: Task[];
  byProject: { project: Project; hours: number }[];
  trend: { weekStart: string; logged: number; capacity: number }[];
  /** Last work days up to today (weekends, holidays, days off skipped). */
  dayTrend: TrendPoint[];
  projects: Map<string, Project>;
  /** Past days with work time not yet registered in the company system. */
  toRegister: string[];
}

export default function DashboardScreen() {
  const db = useSQLiteContext();
  const router = useRouter();
  // Desktop: cards in a two-column grid instead of one long column.
  const isDesktop = useIsDesktop();
  const half = isDesktop ? { flexBasis: '45%', flexGrow: 1, minWidth: 0 } as const : null;
  const c = useThemeColors();
  const styles = useMemo(() => createStyles(c), [c]);
  const { session } = useSession();
  const [data, setData] = useState<Data | null>(null);
  const [trendMode, setTrendMode] = useState<'weeks' | 'days'>('weeks');

  const load = useCallback(async () => {
    const now = new Date();
    const todayKey = toDateKey(now);
    const monday = startOfWeek(now);
    const weekKey = toDateKey(monday);
    const weekEnd = toDateKey(addDays(monday, 6));
    const firstMonday = addDays(monday, -7 * (TREND_WEEKS - 1));

    const registrationFrom = toDateKey(addDays(now, -REGISTRATION_LOOKBACK_DAYS));
    const [tasks, projectRows, totals, settings, plan, registered] = await Promise.all([
      listTasks(db),
      listProjects(db),
      getDayProjectTotals(db, toDateKey(firstMonday), weekEnd),
      session ? loadWorkSettings(session.user.id) : Promise.resolve(getCachedWorkSettings()),
      session ? loadWeekPlan(session.user.id, weekKey) : Promise.resolve(getCachedWeekPlan(weekKey)),
      loadRegisteredDays(session?.user.id, registrationFrom),
    ]);
    const projects = new Map(projectRows.map((p) => [p.id, p]));
    const isWork = (projectId: string | null) => !!projectId && projects.get(projectId)?.kind === 'work';

    // Everything on the dashboard is work only; personal projects are left out.
    const trend = Array.from({ length: TREND_WEEKS }, (_, i) => {
      const start = addDays(firstMonday, i * 7);
      return { weekStart: toDateKey(start), logged: 0, capacity: workWeek(settings, start).totalHours };
    });
    const perProject = new Map<string, number>();
    for (const row of totals) {
      const hours = (row.total_seconds ?? 0) / 3600;
      if (isWork(row.project_id)) {
        const idx = trend.findIndex((w, i) => row.day >= w.weekStart && (i === trend.length - 1 || row.day < trend[i + 1].weekStart));
        if (idx >= 0) trend[idx].logged += hours;
      }
      if (row.day >= weekKey && row.project_id && isWork(row.project_id)) {
        perProject.set(row.project_id, (perProject.get(row.project_id) ?? 0) + hours);
      }
    }
    trend.forEach((w) => (w.logged = round1(w.logged)));

    const workByDay = new Map<string, number>();
    for (const row of totals) {
      if (isWork(row.project_id)) workByDay.set(row.day, (workByDay.get(row.day) ?? 0) + (row.total_seconds ?? 0) / 3600);
    }
    const dayTrend: TrendPoint[] = [];
    for (let d = new Date(now); dayTrend.length < TREND_DAYS && d >= firstMonday; d = addDays(d, -1)) {
      if (!isWorkDay(settings, d)) continue;
      const key = toDateKey(d);
      dayTrend.unshift({
        key,
        label: `${WEEKDAY[d.getDay()]} ${d.getDate()}`,
        logged: round1(workByDay.get(key) ?? 0),
        capacity: settings.hoursPerDay,
      });
    }

    const week = workWeek(settings, now);
    const capacitySoFar = week.days.filter((d) => d.date <= todayKey).reduce((s, d) => s + d.hours, 0);

    // Meetings are fixed slots, not deliverables: no overdue / estimate checks.
    const open = tasks.filter((t) => (t.status === 'not_started' || t.status === 'in_progress') && t.task_type !== 'meeting');
    const skip = (d: string) => !isWorkDay(settings, fromDateKey(d));
    const openWork = open
      .filter((t) => isWork(t.project_id) && !projects.get(t.project_id)?.is_closed)
      .map((t) => (isRepeatingTask(t) ? { ...t, due_date: effectiveDue(t, skip) } : t));
    const byDue = (a: Task, b: Task) => (a.due_date ?? '').localeCompare(b.due_date ?? '');

    const planItems = plan ? plan.days.flatMap((d) => d.items) : [];
    const taskById = new Map(tasks.map((t) => [t.id, t]));
    const planTotal = planItems.reduce((s, i) => s + i.hours, 0);
    const planDone = planItems
      .filter((i) => taskById.get(i.task_id)?.status === 'done')
      .reduce((s, i) => s + i.hours, 0);

    setData({
      toRegister: pendingRegistration(
        Object.fromEntries([...workByDay].filter(([day]) => day >= registrationFrom)),
        registered,
        todayKey
      ),
      todayKey,
      weekEnd,
      workLogged: trend[trend.length - 1].logged,
      capacity: week.totalHours,
      capacitySoFar,
      plan,
      planDone: round1(planDone),
      planTotal: round1(planTotal),
      overdue: openWork.filter((t) => t.due_date && t.due_date < todayKey).sort(byDue),
      dueThisWeek: openWork.filter((t) => t.due_date && t.due_date >= todayKey && t.due_date <= weekEnd).sort(byDue),
      noEstimate: openWork.filter((t) => currentEstimate(t) == null),
      overEstimate: openWork.filter((t) => !isRepeatingTask(t) && currentEstimate(t) != null && remainingHours(t) <= 0),
      openWork,
      byProject: [...perProject.entries()]
        .map(([id, hours]) => ({ project: projects.get(id)!, hours: round1(hours) }))
        .filter((x) => x.project && x.hours > 0)
        .sort((a, b) => b.hours - a.hours),
      trend,
      dayTrend,
      projects,
    });
  }, [db, session]);

  useRemoteRefresh(load);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load])
  );

  if (!data) return <View style={styles.container} />;

  // --- The one suggestion at the top: first matching rule wins. ---
  const behind = round1(data.capacitySoFar - data.workLogged);
  let next: { text: string; action: string; to: Href; tone: 'warn' | 'ok' | 'info' };
  if (data.overdue.length > 0) {
    next = {
      text: `${data.overdue.length} overdue task${data.overdue.length > 1 ? 's' : ''}`,
      action: 'Review',
      to: `/task/${data.overdue[0].id}`,
      tone: 'warn',
    };
  } else if (data.toRegister.length > 0) {
    next = {
      text: `${data.toRegister.length} day${data.toRegister.length > 1 ? 's' : ''} to register in the company system`,
      action: 'Time Report',
      to: `/reports?day=${data.toRegister[0]}`,
      tone: 'info',
    };
  } else if (!data.plan && data.openWork.length > 0 && data.capacity > 0) {
    next = { text: 'No plan for this week yet', action: 'Plan my week', to: '/plan-week', tone: 'info' };
  } else if (data.noEstimate.length > 0) {
    next = {
      text: `${data.noEstimate.length} work task${data.noEstimate.length > 1 ? 's' : ''} without an estimate`,
      action: 'Add estimate',
      to: `/task/${data.noEstimate[0].id}`,
      tone: 'info',
    };
  } else if (data.capacity === 0) {
    next = { text: 'No work days this week. Enjoy the break', action: 'Settings', to: '/settings', tone: 'ok' };
  } else if (behind > 1) {
    next = { text: `${formatHours(behind)} behind pace this week`, action: 'Fill in time', to: '/reports', tone: 'info' };
  } else {
    next = { text: "You're on track this week", action: 'See plan', to: '/plan-week', tone: 'ok' };
  }

  const pct = (a: number, b: number) => (b > 0 ? Math.min(100, (a / b) * 100) : 0);
  const atRisk = [...data.overdue, ...data.dueThisWeek].slice(0, 5);
  const maxProject = Math.max(1, ...data.byProject.map((p) => p.hours));
  const points: TrendPoint[] =
    trendMode === 'weeks'
      ? data.trend.map((w) => ({ key: w.weekStart, label: formatDateDMY(w.weekStart).slice(0, 5), logged: w.logged, capacity: w.capacity }))
      : data.dayTrend;
  const maxTrend = Math.max(1, ...points.map((w) => Math.max(w.logged, w.capacity)));
  const isCurrent = (p: TrendPoint, i: number) =>
    trendMode === 'weeks' ? i === points.length - 1 : p.key === data.todayKey;

  return (
    <ScrollView style={styles.container} contentContainerStyle={[styles.content, isDesktop && styles.contentDesktop]}>
      {/* Next step */}
      <Pressable
        style={[styles.next, next.tone === 'warn' && styles.nextWarn, next.tone === 'ok' && styles.nextOk, isDesktop && { width: '100%' }]}
        onPress={() => router.push(next.to)}
      >
        <Text style={styles.nextIcon}>{next.tone === 'warn' ? '⚠️' : next.tone === 'ok' ? '✅' : '👉'}</Text>
        <Text style={styles.nextText}>{next.text}</Text>
        <Text style={styles.nextAction}>{next.action} ›</Text>
      </Pressable>

      {/* Work this week */}
      <Pressable style={[styles.card, half]} onPress={() => router.push('/reports')}>
        <View style={styles.cardHeader}>
          <Text style={styles.cardTitle}>Work this week</Text>
          <Text style={styles.chev}>›</Text>
        </View>
        <Text style={styles.hero}>
          {formatHours(data.workLogged)}
          <Text style={styles.heroOf}> / {formatHours(data.capacity)}</Text>
        </Text>
        <View style={styles.track}>
          <View style={[styles.fill, { width: `${pct(data.workLogged, data.capacity)}%` }]} />
          {data.capacity > 0 && data.capacitySoFar < data.capacity && (
            <View style={[styles.paceTick, { left: `${pct(data.capacitySoFar, data.capacity)}%` }]} />
          )}
        </View>
        <Text style={styles.caption}>
          Logged on work projects · expected by today {formatHours(data.capacitySoFar)}
        </Text>
      </Pressable>

      {/* Tiles */}
      <View style={[styles.tiles, half, isDesktop && { alignContent: 'flex-start' }]}>
        <Tile
          styles={styles}
          value={data.plan ? `${Math.round(pct(data.planDone, data.planTotal))}%` : '–'}
          label={data.plan ? 'Plan done' : 'No plan yet'}
          onPress={() => router.push('/plan-week')}
        />
        <Tile
          styles={styles}
          value={String(data.overdue.length)}
          label="Overdue"
          warn={data.overdue.length > 0}
          onPress={() => router.push('/tasks')}
        />
        <Tile
          styles={styles}
          value={String(data.dueThisWeek.length)}
          label="Due this week"
          onPress={() => router.push('/tasks')}
        />
        <Tile
          styles={styles}
          value={String(data.noEstimate.length + data.overEstimate.length)}
          label="Estimates to fix"
          warn={data.noEstimate.length + data.overEstimate.length > 0}
          onPress={() => router.push('/plan-week')}
        />
      </View>

      {/* At risk */}
      {atRisk.length > 0 && (
        <View style={[styles.card, half]}>
          <Text style={styles.cardTitle}>Coming up · work</Text>
          {atRisk.map((t) => {
            const late = t.due_date! < data.todayKey;
            return (
              <Pressable key={t.id} style={styles.listRow} onPress={() => router.push(`/task/${t.id}`)}>
                <View style={[styles.dot, { backgroundColor: data.projects.get(t.project_id)?.color ?? '#999' }]} />
                <Text style={styles.listTitle} numberOfLines={1}>
                  {t.title}
                </Text>
                <Text style={[styles.listMeta, late && styles.lateText]}>
                  {late ? '⚠ ' : ''}
                  {formatDateDMY(t.due_date!).slice(0, 5)}
                </Text>
              </Pressable>
            );
          })}
        </View>
      )}

      {/* Time by project */}
      <Pressable style={[styles.card, half]} onPress={() => router.push('/reports')}>
        <View style={styles.cardHeader}>
          <Text style={styles.cardTitle}>Work time by project · this week</Text>
          <Text style={styles.chev}>›</Text>
        </View>
        {data.byProject.length === 0 ? (
          <Text style={styles.caption}>No time logged yet this week.</Text>
        ) : (
          data.byProject.slice(0, 6).map(({ project, hours }) => (
            <View key={project.id} style={styles.hbarRow}>
              <Text style={styles.hbarLabel} numberOfLines={1}>
                {project.name}
              </Text>
              <View style={styles.hbarTrack}>
                <View style={[styles.hbar, { width: `${(hours / maxProject) * 100}%`, backgroundColor: project.color }]} />
              </View>
              <Text style={styles.hbarValue}>{formatHours(hours)}</Text>
            </View>
          ))
        )}
      </Pressable>

      {/* Trend */}
      <View style={[styles.card, isDesktop && { width: '100%' }]}>
        <View style={styles.cardHeader}>
          <Text style={styles.cardTitle}>
            Work hours · last {trendMode === 'weeks' ? `${TREND_WEEKS} weeks` : `${TREND_DAYS} work days`}
          </Text>
          <View style={styles.toggle}>
            {(['weeks', 'days'] as const).map((m) => (
              <Pressable key={m} onPress={() => setTrendMode(m)} style={[styles.toggleItem, trendMode === m && styles.toggleItemOn]}>
                <Text style={[styles.toggleText, trendMode === m && styles.toggleTextOn]}>{m === 'weeks' ? 'Weeks' : 'Days'}</Text>
              </Pressable>
            ))}
          </View>
        </View>
        <View style={styles.trend}>
          {points.map((w, i) => {
            const current = isCurrent(w, i);
            return (
              <View key={w.key} style={styles.trendCol}>
                <Text style={styles.trendValue}>{w.logged > 0 || current ? formatHours(w.logged) : ''}</Text>
                <View style={styles.trendPlot}>
                  {w.capacity > 0 && (
                    <View style={[styles.trendCap, { height: `${(w.capacity / maxTrend) * 100}%` }]} />
                  )}
                  <View
                    style={[
                      styles.trendBar,
                      current && styles.trendBarCurrent,
                      { height: `${(w.logged / maxTrend) * 100}%` },
                    ]}
                  />
                </View>
                <Text style={[styles.trendLabel, current && styles.trendLabelCurrent]}>
                  {w.label}
                </Text>
              </View>
            );
          })}
        </View>
        <Text style={styles.caption}>Bars: hours logged · outline: available hours</Text>
      </View>
    </ScrollView>
  );
}

function Tile(props: {
  styles: ReturnType<typeof createStyles>;
  value: string;
  label: string;
  warn?: boolean;
  onPress: () => void;
}) {
  const { styles } = props;
  return (
    <Pressable style={styles.tile} onPress={props.onPress}>
      <Text style={[styles.tileValue, props.warn && styles.tileValueWarn]}>
        {props.warn ? '⚠ ' : ''}
        {props.value}
      </Text>
      <Text style={styles.tileLabel}>{props.label}</Text>
    </Pressable>
  );
}

function createStyles(c: ThemeColors) {
  return StyleSheet.create({
    container: { flex: 1, backgroundColor: c.background },
    content: { padding: 16, paddingBottom: 48, gap: 12 },
    contentDesktop: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'stretch', padding: 28, gap: 16, width: '100%', maxWidth: 1600, alignSelf: 'center' },
    next: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      padding: 14,
      borderRadius: 12,
      backgroundColor: c.surface,
      borderWidth: 1,
      borderColor: c.border,
    },
    nextWarn: { backgroundColor: c.warningBg, borderColor: c.warningBg },
    nextOk: {},
    nextIcon: { fontSize: 18 },
    nextText: { flex: 1, color: c.text, fontSize: 15, fontWeight: '600' },
    nextAction: { color: c.link, fontSize: 14, fontWeight: '600' },
    card: { backgroundColor: c.surface, borderRadius: 12, padding: 14, gap: 8 },
    cardHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
    cardTitle: { color: c.textSecondary, fontSize: 13, fontWeight: '600' },
    chev: { color: c.textMuted, fontSize: 18 },
    hero: { color: c.text, fontSize: 30, fontWeight: '700' },
    heroOf: { color: c.textMuted, fontSize: 18, fontWeight: '500' },
    track: { height: 10, borderRadius: 5, backgroundColor: c.surfaceAlt, overflow: 'hidden', position: 'relative' },
    fill: { height: 10, borderRadius: 5, backgroundColor: c.link },
    paceTick: { position: 'absolute', top: 0, bottom: 0, width: 2, backgroundColor: c.text },
    caption: { color: c.textMuted, fontSize: 12 },
    tiles: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
    tile: { flexBasis: '47%', flexGrow: 1, backgroundColor: c.surface, borderRadius: 12, padding: 14, gap: 2 },
    tileValue: { color: c.text, fontSize: 24, fontWeight: '700' },
    tileValueWarn: { color: c.danger },
    tileLabel: { color: c.textSecondary, fontSize: 13 },
    listRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 4 },
    dot: { width: 10, height: 10, borderRadius: 5 },
    listTitle: { flex: 1, color: c.text, fontSize: 14 },
    listMeta: { color: c.textSecondary, fontSize: 13 },
    lateText: { color: c.danger, fontWeight: '600' },
    hbarRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    hbarLabel: { width: 96, color: c.text, fontSize: 13 },
    hbarTrack: { flex: 1, height: 10 },
    hbar: { height: 10, borderTopRightRadius: 4, borderBottomRightRadius: 4, minWidth: 2 },
    hbarValue: { width: 44, textAlign: 'right', color: c.text, fontSize: 13, fontWeight: '600' },
    trend: { flexDirection: 'row', gap: 8, height: 140, alignItems: 'flex-end' },
    trendCol: { flex: 1, alignItems: 'center', height: '100%' },
    trendValue: { color: c.textSecondary, fontSize: 11, height: 16 },
    trendPlot: { flex: 1, width: '100%', justifyContent: 'flex-end', alignItems: 'center' },
    trendCap: {
      position: 'absolute',
      bottom: 0,
      width: '80%',
      borderWidth: 1,
      borderColor: c.border,
      borderStyle: 'dashed',
      borderTopLeftRadius: 4,
      borderTopRightRadius: 4,
    },
    trendBar: {
      width: '56%',
      backgroundColor: c.textMuted,
      borderTopLeftRadius: 4,
      borderTopRightRadius: 4,
      minHeight: 1,
    },
    trendBarCurrent: { backgroundColor: c.link },
    trendLabel: { color: c.textMuted, fontSize: 11, marginTop: 4 },
    trendLabelCurrent: { color: c.text, fontWeight: '600' },
    toggle: { flexDirection: 'row', backgroundColor: c.surfaceAlt, borderRadius: 8, padding: 2 },
    toggleItem: { paddingHorizontal: 10, paddingVertical: 3, borderRadius: 6 },
    toggleItemOn: { backgroundColor: c.background },
    toggleText: { fontSize: 12, lineHeight: 16, color: c.textSecondary },
    toggleTextOn: { color: c.text, fontWeight: '600' },
  });
}
