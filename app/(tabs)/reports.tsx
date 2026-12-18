import DateTimePicker from '../../components/DateTimePickerCompat';
import { useRemoteRefresh } from '../../lib/remoteChanges';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useMemo, useState } from 'react';
import { FlatList, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { formatDateDMY, formatDuration, formatTimeOnly } from '../../lib/format';
import { showAlert } from '../../lib/alert';
import { computeGaps, type Gap } from '../../lib/gaps';
import { buildDayTimeline, type TimelineItem } from '../../lib/dayTimeline';
import { formatMin } from '../../lib/timeline';
import { useSession } from '../../lib/useSession';
import { getCachedWorkSettings, loadWorkSettings } from '../../lib/workSettings';
import { loadRegisteredDays, pendingRegistration, REGISTRATION_LOOKBACK_DAYS, setDayRegistered } from '../../lib/registeredDays';
import { fromDateKey } from '../../lib/workCalendar';
import {
  getTaskTimeForDay,
  getDayProjectTotals,
  deleteNotWorking,
  getTaskTitles,
  listNotWorkingOverlapping,
  listProjects,
  listSessionsOverlapping,
  markNotWorking,
  type TaskTimeForDay,
} from '../../lib/queries';
import { useThemeColors, type ThemeColors } from '../../lib/theme';
import type { Project } from '../../lib/types';
import { ShowPersonalToggle } from '../../components/ShowPersonalToggle';

type Mode = 'day' | 'week';
// Day view: the day in time order (with gaps), or totals per task.
type DayView = 'timeline' | 'totals';

function toDateString(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function addDays(date: Date, delta: number): Date {
  const next = new Date(date);
  next.setDate(next.getDate() + delta);
  return next;
}

function getWeekStart(date: Date): Date {
  const d = new Date(date);
  const day = d.getDay();
  const diff = (day === 0 ? -6 : 1) - day;
  d.setDate(d.getDate() + diff);
  d.setHours(0, 0, 0, 0);
  return d;
}

const WEEKDAY_SHORT = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export default function ReportsScreen() {
  const db = useSQLiteContext();
  const router = useRouter();
  const c = useThemeColors();
  const styles = useMemo(() => createStyles(c), [c]);
  const [mode, setMode] = useState<Mode>('day');
  // ?day=YYYY-MM-DD opens that day (e.g. the oldest day still to register).
  const params = useLocalSearchParams<{ day?: string }>();
  const [selectedDate, setSelectedDate] = useState(() =>
    params.day && /^\d{4}-\d{2}-\d{2}$/.test(params.day) ? fromDateKey(params.day) : new Date()
  );
  const [showDatePicker, setShowDatePicker] = useState(false);
  const [tasks, setTasks] = useState<TaskTimeForDay[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [weekTotals, setWeekTotals] = useState<Record<string, number>>({});
  const [gaps, setGaps] = useState<Gap[]>([]);
  const [dayView, setDayView] = useState<DayView>('timeline');
  const [timeline, setTimeline] = useState<TimelineItem[]>([]);
  const [taskTitles, setTaskTitles] = useState<Map<string, string>>(new Map());
  // Personal entries still fill the timeline (they're not gaps), but show only as
  // "Personal time" unless asked for.
  const [showPersonal, setShowPersonal] = useState(false);
  // Company time system: registered days, and the days still to register.
  const [registered, setRegistered] = useState<Set<string>>(new Set());
  const [pending, setPending] = useState<string[]>([]);
  const { session } = useSession();
  const userId = session?.user.id;

  const dayString = toDateString(selectedDate);
  const weekStart = getWeekStart(selectedDate);
  const weekDays = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));

  const reload = useCallback(async () => {
    if (mode === 'day') {
      const [taskRows, projectRows] = await Promise.all([
        getTaskTimeForDay(db, dayString),
        listProjects(db),
      ]);
      // Work projects only: personal time is still logged, just not reported here.
      const work = new Set(projectRows.filter((p) => p.kind === 'work').map((p) => p.id));
      setTasks(taskRows.filter((t) => t.project_id && work.has(t.project_id)));
      setProjects(projectRows);

      // Untracked gaps inside working hours (any project's entries count).
      const from = new Date(selectedDate.getFullYear(), selectedDate.getMonth(), selectedDate.getDate());
      const to = addDays(from, 1);
      const [settings, sessions, notWorking] = await Promise.all([
        userId ? loadWorkSettings(userId) : Promise.resolve(getCachedWorkSettings()),
        listSessionsOverlapping(db, from.toISOString(), to.toISOString()),
        listNotWorkingOverlapping(db, from.toISOString(), to.toISOString()),
      ]);
      setGaps(computeGaps(settings, dayString, sessions, notWorking));
      setTimeline(buildDayTimeline(settings, dayString, sessions, notWorking));
      setTaskTitles(await getTaskTitles(db, sessions.map((s) => s.task_id).filter((id): id is string => !!id)));
    } else {
      const [rows, projectRows] = await Promise.all([
        getDayProjectTotals(db, toDateString(weekStart), toDateString(addDays(weekStart, 6))),
        listProjects(db),
      ]);
      const work = new Set(projectRows.filter((p) => p.kind === 'work').map((p) => p.id));
      const map: Record<string, number> = {};
      for (const r of rows) {
        if (!r.project_id || !work.has(r.project_id)) continue;
        map[r.day] = (map[r.day] ?? 0) + r.total_seconds;
      }
      setWeekTotals(map);
    }
    await loadRegistration();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [db, mode, dayString, toDateString(weekStart), userId]);

  useRemoteRefresh(reload);

  useFocusEffect(
    useCallback(() => {
      reload();
    }, [reload])
  );

  async function loadRegistration() {
    const today = new Date();
    const todayKey = toDateString(today);
    const from = toDateString(addDays(today, -REGISTRATION_LOOKBACK_DAYS));
    const [rows, projectRows, days] = await Promise.all([
      getDayProjectTotals(db, from, todayKey),
      listProjects(db),
      loadRegisteredDays(userId, from),
    ]);
    const work = new Set(projectRows.filter((p) => p.kind === 'work').map((p) => p.id));
    const byDay: Record<string, number> = {};
    for (const r of rows) {
      if (r.project_id && work.has(r.project_id)) byDay[r.day] = (byDay[r.day] ?? 0) + r.total_seconds;
    }
    setRegistered(days);
    setPending(pendingRegistration(byDay, days, todayKey));
  }

  async function toggleRegistered(days: string[], value: boolean) {
    if (!userId) {
      showAlert('Sign in needed', 'Registered days are saved to your account.');
      return;
    }
    try {
      await Promise.all(days.map((d) => setDayRegistered(userId, d, value)));
      await loadRegistration();
    } catch (err) {
      showAlert('Could not save', err instanceof Error ? err.message : String(err));
    }
  }

  const hhmm = (d: Date) => formatMin(d.getHours() * 60 + d.getMinutes());

  function handleGap(gap: Gap) {
    const start = gap.start.toISOString();
    const end = gap.end.toISOString();
    const notWorking = async () => {
      await markNotWorking(db, start, end);
      reload();
    };
    if (gap.wholeDay) {
      showAlert('Day off', 'Mark the whole day as not working?', [
        { text: 'Not working', onPress: notWorking },
        { text: 'Other options', onPress: () => handleGap({ ...gap, wholeDay: false }) },
        { text: 'Cancel', style: 'cancel' },
      ]);
      return;
    }
    showAlert(`Untracked ${hhmm(gap.start)}–${hhmm(gap.end)}`, undefined, [
      { text: 'Assign to a task', onPress: () => router.push({ pathname: '/edit-session', params: { start, end } }) },
      { text: 'Not working', onPress: notWorking },
      { text: 'Split', onPress: () => router.push({ pathname: '/split-time', params: { start, end } }) },
      { text: 'Cancel', style: 'cancel' },
    ]);
  }

  function handleNotWorking(item: Extract<TimelineItem, { kind: 'notWorking' }>) {
    showAlert(`Not working ${hhmm(item.start)}–${hhmm(item.end)}`, undefined, [
      {
        text: 'Make it untracked again',
        onPress: async () => {
          await deleteNotWorking(db, item.id);
          reload();
        },
      },
      { text: 'Cancel', style: 'cancel' },
    ]);
  }

  const secondsBetween = (a: Date, b: Date) => Math.round((b.getTime() - a.getTime()) / 1000);

  function renderTimelineItem(item: TimelineItem) {
    const key = `${item.kind}-${item.start.toISOString()}-${item.kind === 'entry' ? item.session.id : ''}`;
    const times = (
      <View style={styles.tlTimes}>
        <Text style={[styles.tlStart, item.kind !== 'entry' && styles.tlMuted]}>{hhmm(item.start)}</Text>
        <Text style={styles.tlEnd}>{item.kind === 'entry' && item.running ? 'now' : hhmm(item.end)}</Text>
      </View>
    );
    // Minutes only: '15m', '1h 25m'.
    const mins = Math.round(secondsBetween(item.start, item.end) / 60);
    const duration = mins >= 60 ? `${Math.floor(mins / 60)}h ${mins % 60}m` : `${mins}m`;
    if (item.kind === 'entry') {
      const s = item.session;
      const project = projectById.get(s.project_id);
      const personal = project?.kind === 'personal';
      const masked = personal && !showPersonal;
      const title = masked ? 'Personal time' : (s.task_id && taskTitles.get(s.task_id)) || (s.task_id ? 'Deleted task' : 'No task');
      return (
        <Pressable
          key={key}
          style={[styles.tlRow, personal && styles.tlPersonal]}
          disabled={item.running}
          onPress={() => router.push({ pathname: '/edit-session', params: { sessionId: s.id } })}
        >
          {times}
          <View style={[styles.tlBar, { backgroundColor: masked ? '#999' : project?.color ?? '#999' }]} />
          <View style={styles.taskInfo}>
            <Text style={[styles.taskTitle, !s.task_id && styles.uncategorizedTitle]} numberOfLines={2}>
              {title}
            </Text>
            <Text style={styles.taskMeta} numberOfLines={1}>
              {masked ? 'Personal' : project?.name ?? 'Unknown project'}
              {personal && !masked ? ' · personal' : ''}
              {item.running ? ' · running' : ''}
            </Text>
          </View>
          <Text style={styles.durationText}>{duration}</Text>
        </Pressable>
      );
    }
    if (item.kind === 'gap') {
      return (
        <Pressable key={key} style={[styles.tlRow, styles.gapRow]} onPress={() => handleGap(item.gap)}>
          {times}
          <View style={[styles.tlBar, styles.tlGapBar]} />
          <View style={styles.taskInfo}>
            <Text style={styles.gapTitle}>{item.gap.wholeDay ? 'Untracked day off' : 'Untracked'}</Text>
            <Text style={styles.tlHint}>Tap to log what you did</Text>
          </View>
          <Text style={styles.gapDuration}>{duration}</Text>
        </Pressable>
      );
    }
    if (item.kind === 'notWorking') {
      return (
        <Pressable key={key} style={[styles.tlRow, styles.tlQuiet]} onPress={() => handleNotWorking(item)}>
          {times}
          <View style={[styles.tlBar, styles.tlQuietBar]} />
          <View style={styles.taskInfo}>
            <Text style={styles.tlQuietTitle}>Not working</Text>
          </View>
          <Text style={styles.gapDuration}>{duration}</Text>
        </Pressable>
      );
    }
    return (
      <View key={key} style={[styles.tlRow, styles.tlQuiet]}>
        {times}
        <View style={[styles.tlBar, styles.tlQuietBar]} />
        <View style={styles.taskInfo}>
          <Text style={styles.tlQuietTitle}>Lunch</Text>
        </View>
        <Text style={styles.gapDuration}>{duration}</Text>
      </View>
    );
  }

  // Tap a row: open its entry for this day (or pick one if there are several).
  async function openEntries(item: TaskTimeForDay) {
    const from = new Date(selectedDate.getFullYear(), selectedDate.getMonth(), selectedDate.getDate());
    const sessions = (await listSessionsOverlapping(db, from.toISOString(), addDays(from, 1).toISOString())).filter(
      (s) =>
        s.end_time &&
        toDateString(new Date(s.start_time)) === dayString &&
        (item.task_id ? s.task_id === item.task_id : !s.task_id && s.project_id === item.project_id)
    );
    const open = (id: string) => router.push({ pathname: '/edit-session', params: { sessionId: id } });
    if (sessions.length === 1) return open(sessions[0].id);
    if (sessions.length === 0) return;
    showAlert(item.title, 'Which entry?', [
      ...sessions.map((s) => ({
        text: `${formatTimeOnly(s.start_time)}–${formatTimeOnly(s.end_time!)} · ${formatDuration(s.duration_seconds ?? 0)}`,
        onPress: () => open(s.id),
      })),
      { text: 'Cancel', style: 'cancel' as const },
    ]);
  }

  const projectById = new Map(projects.map((p) => [p.id, p]));
  const totalSeconds = tasks.reduce((sum, t) => sum + t.total_seconds, 0);
  const gapSeconds = gaps.reduce((sum, g) => sum + secondsBetween(g.start, g.end), 0);
  const weekTotalSeconds = Object.values(weekTotals).reduce((sum, s) => sum + s, 0);
  const maxWeekSeconds = Math.max(1, ...Object.values(weekTotals));

  return (
    <View style={styles.container}>
      <View style={styles.modeToggleRow}>
        <Pressable
          style={[styles.modeButton, mode === 'day' && styles.modeButtonActive]}
          onPress={() => setMode('day')}
        >
          <Text style={[styles.modeButtonText, mode === 'day' && styles.modeButtonTextActive]}>
            Day
          </Text>
        </Pressable>
        <Pressable
          style={[styles.modeButton, mode === 'week' && styles.modeButtonActive]}
          onPress={() => setMode('week')}
        >
          <Text style={[styles.modeButtonText, mode === 'week' && styles.modeButtonTextActive]}>
            Week
          </Text>
        </Pressable>
      </View>

      {pending.length > 0 && (
        <Pressable
          style={styles.pendingBanner}
          onPress={() => {
            setSelectedDate(fromDateKey(pending[0]));
            setMode('day');
          }}
        >
          <Text style={styles.pendingText}>
            {pending.length} day{pending.length > 1 ? 's' : ''} to register in the company system ·{' '}
            {pending.slice(0, 5).map((d) => formatDateDMY(d).slice(0, 5)).join(', ')}
            {pending.length > 5 ? '…' : ''}
          </Text>
          <Text style={styles.pendingAction}>Open {'>'}</Text>
        </Pressable>
      )}

      {mode === 'day' ? (
        <>
          <View style={styles.dateNav}>
            <Pressable style={styles.navButton} onPress={() => setSelectedDate((d) => addDays(d, -1))}>
              <Text style={styles.navButtonText}>◀</Text>
            </Pressable>
            <Pressable style={styles.dateButton} onPress={() => setShowDatePicker(true)}>
              <Text style={styles.dateButtonText}>{formatDateDMY(dayString)}</Text>
            </Pressable>
            <Pressable style={styles.navButton} onPress={() => setSelectedDate((d) => addDays(d, 1))}>
              <Text style={styles.navButtonText}>▶</Text>
            </Pressable>
          </View>
          {dayString !== toDateString(new Date()) && (
            <Pressable style={styles.todayLink} onPress={() => setSelectedDate(new Date())}>
              <Text style={styles.todayLinkText}>Jump to today</Text>
            </Pressable>
          )}

          {showDatePicker && (
            <DateTimePicker
              value={selectedDate}
              mode="date"
              display={Platform.OS === 'ios' ? 'inline' : 'default'}
              onChange={(_e, selected) => {
                setShowDatePicker(Platform.OS === 'ios');
                if (selected) setSelectedDate(selected);
              }}
            />
          )}

          <Text style={styles.totalText}>
            Work total: {tasks.length === 0 ? '0s' : formatDuration(totalSeconds)}
            {gapSeconds > 0 ? ` · untracked ${formatDuration(gapSeconds)}` : ''}
          </Text>

          {(totalSeconds > 0 || registered.has(dayString)) && (
            <Pressable
              style={[styles.registerRow, registered.has(dayString) && styles.registerRowDone]}
              onPress={() => toggleRegistered([dayString], !registered.has(dayString))}
            >
              <Text style={[styles.registerText, registered.has(dayString) && styles.registerTextDone]}>
                {registered.has(dayString) ? '✓ Registered in company system' : '○ Not registered yet · tap when done'}
              </Text>
            </Pressable>
          )}

          <View style={styles.viewToggleRow}>
            {(['timeline', 'totals'] as const).map((v) => (
              <Pressable
                key={v}
                style={[styles.viewButton, dayView === v && styles.viewButtonActive]}
                onPress={() => setDayView(v)}
              >
                <Text style={[styles.viewButtonText, dayView === v && styles.viewButtonTextActive]}>
                  {v === 'timeline' ? 'Timeline' : 'By task'}
                </Text>
              </Pressable>
            ))}
          </View>

          {dayView === 'timeline' ? (
            <ScrollView style={styles.list} contentContainerStyle={styles.listContent}>
              {timeline.length === 0 ? (
                <Text style={styles.emptyText}>No time tracked on this day.</Text>
              ) : (
                timeline.map(renderTimelineItem)
              )}
              <ShowPersonalToggle
                shown={showPersonal}
                hiddenCount={
                  timeline.filter((i) => i.kind === 'entry' && projectById.get(i.session.project_id)?.kind === 'personal').length
                }
                onToggle={() => setShowPersonal((v) => !v)}
                style={{ alignSelf: 'center', marginTop: 12 }}
              />
            </ScrollView>
          ) : (
          <FlatList
            style={styles.list}
            contentContainerStyle={styles.listContent}
            data={tasks}
            keyExtractor={(t) => t.task_id ?? `uncategorized-${t.project_id}`}
            ListHeaderComponent={
              gaps.length > 0 ? (
                <View style={styles.gapList}>
                  {gaps.map((g) => (
                    <Pressable key={g.start.toISOString()} style={[styles.row, styles.gapRow]} onPress={() => handleGap(g)}>
                      <View style={[styles.colorDot, styles.gapDot]} />
                      <View style={styles.taskInfo}>
                        <Text style={styles.gapTitle}>
                          {g.wholeDay ? 'Untracked day off' : 'Untracked'} {hhmm(g.start)}–{hhmm(g.end)}
                        </Text>
                      </View>
                      <Text style={styles.gapDuration}>
                        {formatDuration(Math.round((g.end.getTime() - g.start.getTime()) / 1000))}
                      </Text>
                    </Pressable>
                  ))}
                </View>
              ) : null
            }
            ListEmptyComponent={
              gaps.length > 0 ? null : <Text style={styles.emptyText}>No time tracked on this day.</Text>
            }
            renderItem={({ item }) => {
              const project = projectById.get(item.project_id);
              const isUncategorized = item.task_id === null;
              return (
                <Pressable
                  style={styles.row}
                  onPress={() => openEntries(item)}
                >
                  <View style={[styles.colorDot, { backgroundColor: project?.color ?? '#999' }]} />
                  <View style={styles.taskInfo}>
                    <Text style={[styles.taskTitle, isUncategorized && styles.uncategorizedTitle]}>
                      {item.title}
                    </Text>
                    <Text style={styles.taskMeta}>{project?.name ?? 'Unknown project'}</Text>
                  </View>
                  <Text style={styles.durationText}>{formatDuration(item.total_seconds)}</Text>
                </Pressable>
              );
            }}
          />
          )}
        </>
      ) : (
        <>
          <View style={styles.dateNav}>
            <Pressable style={styles.navButton} onPress={() => setSelectedDate((d) => addDays(d, -7))}>
              <Text style={styles.navButtonText}>◀</Text>
            </Pressable>
            <Text style={styles.dateButtonText}>
              {formatDateDMY(toDateString(weekStart))} – {formatDateDMY(toDateString(addDays(weekStart, 6)))}
            </Text>
            <Pressable style={styles.navButton} onPress={() => setSelectedDate((d) => addDays(d, 7))}>
              <Text style={styles.navButtonText}>▶</Text>
            </Pressable>
          </View>

          <Text style={styles.totalText}>Work total this week: {formatDuration(weekTotalSeconds)}</Text>

          <View style={styles.weekChart}>
            {weekDays.map((d, i) => {
              const key = toDateString(d);
              const seconds = weekTotals[key] ?? 0;
              const heightPct = seconds > 0 ? Math.max(6, (seconds / maxWeekSeconds) * 100) : 0;
              return (
                <Pressable
                  key={key}
                  style={styles.weekBarColumn}
                  onPress={() => {
                    setSelectedDate(d);
                    setMode('day');
                  }}
                >
                  <View style={styles.weekBarTrack}>
                    <View style={[styles.weekBarFill, { height: `${heightPct}%` }]} />
                  </View>
                  <Text style={styles.weekBarLabel}>{WEEKDAY_SHORT[i]}</Text>
                  <Text style={styles.weekBarValue}>
                    {seconds > 0 ? formatDuration(seconds) : '—'}
                  </Text>
                  <Text style={[styles.weekBarReg, !registered.has(key) && styles.weekBarRegPending]}>
                    {registered.has(key) ? '✓' : seconds > 0 ? '○' : ' '}
                  </Text>
                </Pressable>
              );
            })}
          </View>
          <Text style={styles.weekLegend}>✓ registered in company system · ○ not yet</Text>
          {(() => {
            const todayKey = toDateString(new Date());
            const toMark = weekDays
              .map(toDateString)
              .filter((k) => k <= todayKey && (weekTotals[k] ?? 0) > 0 && !registered.has(k));
            return toMark.length > 0 ? (
              <Pressable style={styles.registerRow} onPress={() => toggleRegistered(toMark, true)}>
                <Text style={styles.registerText}>
                  Mark {toMark.length} day{toMark.length > 1 ? 's' : ''} of this week as registered
                </Text>
              </Pressable>
            ) : null;
          })()}
        </>
      )}
    </View>
  );
}

function createStyles(c: ThemeColors) {
  return StyleSheet.create({
    container: { flex: 1, backgroundColor: c.background },
    modeToggleRow: { flexDirection: 'row', gap: 8, marginHorizontal: 16, marginTop: 16 },
    modeButton: {
      flex: 1,
      paddingVertical: 8,
      borderRadius: 8,
      backgroundColor: c.surfaceAlt,
      alignItems: 'center',
    },
    modeButtonActive: { backgroundColor: c.accent },
    modeButtonText: { fontSize: 14, color: c.text },
    modeButtonTextActive: { color: c.accentText, fontWeight: '600' },
    dateNav: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 16,
      paddingTop: 16,
      paddingHorizontal: 16,
    },
    navButton: { paddingHorizontal: 12, paddingVertical: 8 },
    navButtonText: { fontSize: 16, color: c.text },
    dateButton: {
      paddingHorizontal: 16,
      paddingVertical: 8,
      borderWidth: 1,
      borderColor: c.border,
      borderRadius: 8,
    },
    dateButtonText: { fontSize: 16, fontWeight: '600', color: c.text },
    todayLink: { alignItems: 'center', marginTop: 8 },
    todayLinkText: { fontSize: 13, color: c.link },
    totalText: {
      textAlign: 'center',
      fontSize: 14,
      color: c.textSecondary,
      marginTop: 16,
      marginBottom: 8,
    },
    list: { flex: 1 },
    listContent: { padding: 16, paddingTop: 8 },
    emptyText: { textAlign: 'center', marginTop: 40, color: c.textMuted },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      padding: 12,
      borderRadius: 10,
      backgroundColor: c.surface,
      marginBottom: 8,
      gap: 10,
    },
    colorDot: { width: 10, height: 10, borderRadius: 5 },
    taskInfo: { flex: 1 },
    taskTitle: { fontSize: 15, fontWeight: '600', color: c.text },
    uncategorizedTitle: { fontStyle: 'italic', color: c.textSecondary },
    taskMeta: { fontSize: 13, color: c.textSecondary, marginTop: 2 },
    durationText: { fontSize: 14, fontWeight: '600', color: c.text },
    gapList: { marginBottom: 8 },
    gapRow: { backgroundColor: 'transparent', borderWidth: 1, borderStyle: 'dashed', borderColor: c.border },
    gapDot: { backgroundColor: c.textMuted },
    gapTitle: { fontSize: 15, color: c.textMuted },
    gapDuration: { fontSize: 14, color: c.textMuted },
    viewToggleRow: {
      flexDirection: 'row',
      alignSelf: 'center',
      marginTop: 8,
      padding: 2,
      borderRadius: 8,
      backgroundColor: c.surfaceAlt,
    },
    viewButton: { paddingHorizontal: 14, paddingVertical: 5, borderRadius: 6 },
    viewButtonActive: { backgroundColor: c.surface },
    viewButtonText: { fontSize: 13, color: c.textSecondary },
    viewButtonTextActive: { color: c.text, fontWeight: '600' },
    tlRow: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingVertical: 10,
      paddingHorizontal: 10,
      borderRadius: 10,
      backgroundColor: c.surface,
      marginBottom: 6,
      gap: 10,
    },
    tlTimes: { width: 42, alignItems: 'flex-start' },
    tlStart: { fontSize: 14, fontWeight: '600', color: c.text, fontVariant: ['tabular-nums'] },
    tlEnd: { fontSize: 12, color: c.textMuted, marginTop: 2, fontVariant: ['tabular-nums'] },
    tlMuted: { color: c.textMuted, fontWeight: '400' },
    tlBar: { width: 4, alignSelf: 'stretch', borderRadius: 2 },
    tlGapBar: { backgroundColor: c.border },
    tlQuietBar: { backgroundColor: c.surfaceAlt },
    tlHint: { fontSize: 12, color: c.link, marginTop: 2 },
    tlPersonal: { opacity: 0.6 },
    tlQuiet: { backgroundColor: 'transparent', paddingVertical: 6 },
    tlQuietTitle: { fontSize: 14, color: c.textMuted },
    weekChart: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'flex-end',
      paddingHorizontal: 16,
      marginTop: 24,
      height: 220,
    },
    weekBarColumn: { flex: 1, alignItems: 'center', height: '100%', justifyContent: 'flex-end' },
    weekBarTrack: {
      width: 24,
      height: 140,
      borderRadius: 6,
      backgroundColor: c.surfaceAlt,
      justifyContent: 'flex-end',
      overflow: 'hidden',
    },
    weekBarFill: { width: '100%', backgroundColor: c.accent, borderRadius: 6 },
    weekBarLabel: { fontSize: 12, color: c.textSecondary, marginTop: 8, fontWeight: '600' },
    weekBarValue: { fontSize: 10, color: c.textMuted, marginTop: 2 },
    weekBarReg: { fontSize: 12, color: c.text, marginTop: 2, fontWeight: '700' },
    weekBarRegPending: { color: c.warning },
    weekLegend: { textAlign: 'center', fontSize: 12, color: c.textMuted, marginTop: 12 },
    pendingBanner: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      marginHorizontal: 16,
      marginTop: 12,
      padding: 10,
      borderRadius: 8,
      backgroundColor: c.warningBg,
    },
    pendingText: { flex: 1, fontSize: 13, color: c.warning },
    pendingAction: { fontSize: 13, fontWeight: '600', color: c.warning },
    registerRow: {
      alignSelf: 'center',
      marginTop: 8,
      paddingHorizontal: 14,
      paddingVertical: 8,
      borderRadius: 16,
      borderWidth: 1,
      borderColor: c.border,
    },
    registerRowDone: { backgroundColor: c.surfaceAlt, borderColor: c.surfaceAlt },
    registerText: { fontSize: 13, color: c.link, fontWeight: '600' },
    registerTextDone: { color: c.text },
  });
}
