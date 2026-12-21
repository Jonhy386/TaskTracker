// Client view: everything open for one client (work project) on one screen,
// for client check-ups and status updates. Pick the client in the pills at
// the top, then see what's waiting on them, what's in progress, what's coming
// up in the next two weeks (meetings, planned work, due dates), what else is
// open and what was finished lately. Read-only overview: tap a task to open it.
import { useFocusEffect, useRouter } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useMemo, useState, type ReactNode } from 'react';
import { ActivityIndicator, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { currentEstimate } from '../lib/estimate';
import { loadCompletions } from '../lib/fridayReview';
import { formatDayShort, isMeeting, isRepeatingTask, nextOpenOccurrence, upcomingOccurrences } from '../lib/meetings';
import { listProjects, listTasks } from '../lib/queries';
import { useRemoteRefresh } from '../lib/remoteChanges';
import { useThemeColors, type ThemeColors } from '../lib/theme';
import type { Project, Task } from '../lib/types';
import { useSession } from '../lib/useSession';
import { getCachedWeekPlan, loadWeekPlan, type SavedWeekPlan } from '../lib/weekPlans';
import { fromDateKey, startOfWeek, toDateKey } from '../lib/workCalendar';

const WINDOW_DAYS = 14;
const isOpen = (t: Task) => t.status === 'not_started' || t.status === 'in_progress';
const PRIORITY_ORDER = { high: 0, medium: 1, low: 2 } as const;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const shortDate = (k: string) => `${Number(k.slice(8, 10))} ${MONTHS[Number(k.slice(5, 7)) - 1]}`;
const fmtH = (h: number) => `${Math.round(h * 10) / 10}h`;

function addDaysKey(key: string, n: number) {
  const d = fromDateKey(key);
  d.setDate(d.getDate() + n);
  return toDateKey(d);
}
function daysBetween(fromKey: string, toKey: string) {
  return Math.round((fromDateKey(toKey).getTime() - fromDateKey(fromKey).getTime()) / 86_400_000);
}
function dayLabel(today: string, key: string) {
  const d = daysBetween(today, key);
  if (d === 0) return 'Today';
  if (d === 1) return 'Tomorrow';
  return formatDayShort(key);
}

// The selected client is remembered between visits (web: localStorage).
const SELECTED_KEY = 'client_view_selected';
function readSelected(): string | null {
  if (Platform.OS !== 'web') return null;
  try {
    return window.localStorage.getItem(SELECTED_KEY);
  } catch {
    return null;
  }
}
function writeSelected(id: string) {
  if (Platform.OS !== 'web') return;
  try {
    window.localStorage.setItem(SELECTED_KEY, id);
  } catch {
    // ignore
  }
}

interface ComingItem {
  key: string;
  date: string;
  task: Task;
  kind: 'meeting' | 'planned' | 'due';
  time?: string;
}

/** First day (today or later) each task is placed on in the saved week plans. */
function plannedDays(plans: (SavedWeekPlan | null)[], today: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const plan of plans) {
    for (const day of plan?.days ?? []) {
      if (day.date < today) continue;
      for (const item of day.items ?? []) {
        if (item.meeting || item.excluded) continue;
        const prev = out.get(item.task_id);
        if (!prev || day.date < prev) out.set(item.task_id, day.date);
      }
    }
  }
  return out;
}

export default function ClientsScreen() {
  const db = useSQLiteContext();
  const router = useRouter();
  const c = useThemeColors();
  const styles = useMemo(() => createStyles(c), [c]);
  const { session } = useSession();
  const userId = session?.user.id;

  const today = toDateKey(new Date());
  const thisWeek = toDateKey(startOfWeek(new Date()));
  const nextWeek = addDaysKey(thisWeek, 7);

  const [loading, setLoading] = useState(true);
  const [projects, setProjects] = useState<Project[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [plans, setPlans] = useState<(SavedWeekPlan | null)[]>([getCachedWeekPlan(thisWeek), getCachedWeekPlan(nextWeek)]);
  const [monthHours, setMonthHours] = useState<Map<string, number>>(new Map());
  // task id -> day it was finished (cloud completed_at); falls back to the last change
  const [finishedOn, setFinishedOn] = useState<Map<string, string>>(new Map());
  const [selectedId, setSelectedId] = useState<string | null>(readSelected());
  const [showOther, setShowOther] = useState(false);
  const [showDone, setShowDone] = useState(false);

  const reload = useCallback(async () => {
    const monthStart = `${today.slice(0, 8)}01`;
    const [p, t, hours] = await Promise.all([
      listProjects(db),
      listTasks(db),
      db.getAllAsync<{ project_id: string; secs: number }>(
        `SELECT project_id, SUM(duration_seconds) AS secs FROM time_sessions
         WHERE duration_seconds IS NOT NULL AND date(start_time, 'localtime') >= ? GROUP BY project_id`,
        monthStart
      ),
    ]);
    setProjects(p);
    setTasks(t);
    setMonthHours(new Map(hours.map((r) => [r.project_id, (r.secs ?? 0) / 3600])));
    setLoading(false);
    if (userId) {
      const fromIso = fromDateKey(addDaysKey(today, -WINDOW_DAYS)).toISOString();
      loadCompletions(userId, fromIso, '9999-12-31T00:00:00Z', [])
        .then((m) => setFinishedOn(new Map([...m].map(([id, iso]) => [id, toDateKey(new Date(iso))]))))
        .catch(() => {});
      const loaded = await Promise.all([thisWeek, nextWeek].map((w) => loadWeekPlan(userId, w).catch(() => getCachedWeekPlan(w))));
      setPlans(loaded);
    }
  }, [db, userId, today, thisWeek, nextWeek]);

  useRemoteRefresh(reload);
  useFocusEffect(
    useCallback(() => {
      reload();
    }, [reload])
  );

  const clients = useMemo(
    () =>
      projects
        .filter((p) => p.kind === 'work' && !p.is_closed)
        .sort((a, b) => PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority] || a.name.localeCompare(b.name)),
    [projects]
  );
  const client = clients.find((p) => p.id === selectedId) ?? clients[0];
  const planned = useMemo(() => plannedDays(plans, today), [plans, today]);

  function select(id: string) {
    setSelectedId(id);
    writeSelected(id);
    setShowOther(false);
    setShowDone(false);
  }

  if (loading) {
    return (
      <View style={[styles.container, { alignItems: 'center', justifyContent: 'center' }]}>
        <ActivityIndicator />
      </View>
    );
  }
  if (!client) {
    return (
      <View style={[styles.container, { alignItems: 'center', justifyContent: 'center' }]}>
        <Text style={styles.meta}>No open work projects.</Text>
      </View>
    );
  }

  // ---------- everything for the picked client ----------
  const mine = tasks.filter((t) => t.project_id === client.id);
  const windowEnd = addDaysKey(today, WINDOW_DAYS - 1);

  const waiting = mine
    .filter((t) => isOpen(t) && !isMeeting(t) && !!t.waiting_on)
    .sort((a, b) => (a.waiting_until ?? '9999').localeCompare(b.waiting_until ?? '9999'));
  const lateWaiting = waiting.filter((t) => t.waiting_until && t.waiting_until < today).length;
  const waitingIds = new Set(waiting.map((t) => t.id));

  const doing = mine.filter((t) => t.status === 'in_progress' && !isMeeting(t) && !waitingIds.has(t.id));
  const doingIds = new Set(doing.map((t) => t.id));

  const coming: ComingItem[] = [];
  for (const t of mine) {
    if (t.status === 'cancelled') continue;
    if (isMeeting(t)) {
      if (!t.due_date) continue;
      const dates = t.repeat_days
        ? upcomingOccurrences(t, today, 10)
            .map((o) => o.date)
            .filter((d): d is string => !!d)
        : [t.due_date];
      for (const d of dates) {
        if (d >= today && d <= windowEnd) coming.push({ key: `${t.id}@${d}`, date: d, task: t, kind: 'meeting', time: t.start_time ?? undefined });
      }
      continue;
    }
    if (!isOpen(t) || waitingIds.has(t.id)) continue;
    const plannedOn = planned.get(t.id);
    const due = isRepeatingTask(t) ? nextOpenOccurrence(t) : t.due_date;
    if (plannedOn && plannedOn <= windowEnd) coming.push({ key: t.id, date: plannedOn, task: t, kind: 'planned' });
    else if (due && due <= windowEnd) coming.push({ key: t.id, date: due < today ? today : due, task: t, kind: 'due' });
  }
  coming.sort((a, b) => a.date.localeCompare(b.date) || (a.time ?? '99').localeCompare(b.time ?? '99'));
  const comingIds = new Set(coming.filter((i) => i.kind !== 'meeting').map((i) => i.task.id));
  const meetingsSoon = coming.filter((i) => i.kind === 'meeting').length;

  const other = mine.filter(
    (t) => isOpen(t) && !isMeeting(t) && !waitingIds.has(t.id) && !doingIds.has(t.id) && !comingIds.has(t.id)
  );
  const since = addDaysKey(today, -WINDOW_DAYS);
  const doneOn = (t: Task) => finishedOn.get(t.id) ?? toDateKey(new Date(t.updated_at));
  const done = mine
    .filter((t) => t.status === 'done' && !isMeeting(t) && doneOn(t) >= since)
    .sort((a, b) => doneOn(b).localeCompare(doneOn(a)));

  const open = (id: string) => router.push(`/task/${id}`);
  const hours = monthHours.get(client.id) ?? 0;

  // group "coming up" by day
  const days: { date: string; items: ComingItem[] }[] = [];
  for (const item of coming) {
    const last = days[days.length - 1];
    if (last?.date === item.date) last.items.push(item);
    else days.push({ date: item.date, items: [item] });
  }

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      {/* client switcher */}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.pills}>
        {clients.map((p) => {
          const on = p.id === client.id;
          return (
            <Pressable key={p.id} onPress={() => select(p.id)} style={[styles.pill, on && { backgroundColor: p.color, borderColor: p.color }]}>
              {!on && <View style={[styles.dot, { backgroundColor: p.color }]} />}
              <Text style={[styles.pillText, on && styles.pillTextOn]}>{p.name}</Text>
            </Pressable>
          );
        })}
      </ScrollView>

      {/* at a glance */}
      <View style={styles.tiles}>
        <Tile styles={styles} icon="⏳" value={String(waiting.length)} label="Waiting" color={lateWaiting ? c.danger : undefined} />
        <Tile styles={styles} icon="▶" value={String(doing.length)} label="Doing" />
        <Tile styles={styles} icon="📅" value={String(coming.length - meetingsSoon)} label="2 weeks" sub={meetingsSoon ? `+${meetingsSoon} 👥` : undefined} />
        <Tile styles={styles} icon="⏱" value={fmtH(hours)} label={MONTHS[Number(today.slice(5, 7)) - 1]} />
      </View>

      {/* waiting on the client */}
      {waiting.length > 0 && (
        <Section styles={styles} icon="⏳" title="Waiting on them" count={waiting.length}>
          {waiting.map((t) => {
            const late = !!t.waiting_until && t.waiting_until < today;
            return (
              <Pressable key={t.id} style={[styles.card, late && styles.cardLate]} onPress={() => open(t.id)}>
                <Text style={styles.cardTitle} numberOfLines={2}>
                  {t.title}
                </Text>
                <View style={styles.row}>
                  <View style={styles.who}>
                    <Text style={styles.whoText}>👤 {t.waiting_on}</Text>
                  </View>
                  {t.waiting_until ? (
                    <Text style={[styles.metaStrong, late && { color: c.danger }]}>
                      {late ? `${daysBetween(t.waiting_until, today)}d late` : shortDate(t.waiting_until)}
                    </Text>
                  ) : null}
                </View>
              </Pressable>
            );
          })}
        </Section>
      )}

      {/* in progress */}
      {doing.length > 0 && (
        <Section styles={styles} icon="▶" title="In progress" count={doing.length}>
          {doing.map((t) => {
            const est = currentEstimate(t);
            const logged = t.total_time_seconds / 3600;
            return (
              <Pressable key={t.id} style={styles.card} onPress={() => open(t.id)}>
                <View style={styles.row}>
                  <Text style={[styles.cardTitle, { flex: 1 }]} numberOfLines={2}>
                    {t.title}
                  </Text>
                  <Text style={styles.metaStrong}>
                    {fmtH(logged)}
                    {est ? ` / ${fmtH(est)}` : ''}
                  </Text>
                </View>
                {est ? (
                  <View style={styles.barTrack}>
                    <View
                      style={[
                        styles.barFill,
                        { width: `${Math.round(Math.min(1, logged / est) * 100)}%`, backgroundColor: logged > est ? c.danger : client.color },
                      ]}
                    />
                  </View>
                ) : null}
              </Pressable>
            );
          })}
        </Section>
      )}

      {/* next two weeks */}
      <Section styles={styles} icon="📅" title="Next 2 weeks" count={coming.length}>
        {days.length === 0 && <Text style={styles.empty}>Nothing planned</Text>}
        {days.map((d) => (
          <View key={d.date} style={styles.dayBlock}>
            <View style={[styles.dayChip, d.date === today && { backgroundColor: client.color }]}>
              <Text style={[styles.dayChipText, d.date === today && { color: '#ffffff' }]}>{dayLabel(today, d.date)}</Text>
            </View>
            <View style={{ flex: 1, gap: 4 }}>
              {d.items.map((i) => (
                <Pressable key={i.key} style={styles.itemRow} onPress={() => open(i.task.id)}>
                  <Text style={styles.itemIcon}>{i.kind === 'meeting' ? '👥' : i.kind === 'due' ? '🚩' : '•'}</Text>
                  <Text style={styles.itemTitle} numberOfLines={1}>
                    {i.time ? `${i.time} ` : ''}
                    {i.task.title}
                  </Text>
                </Pressable>
              ))}
            </View>
          </View>
        ))}
      </Section>

      {/* other open work, folded */}
      {other.length > 0 && (
        <Fold styles={styles} icon="📦" title="Other open" count={other.length} open={showOther} onToggle={() => setShowOther(!showOther)}>
          {other.map((t) => (
            <Pressable key={t.id} style={styles.itemRow} onPress={() => open(t.id)}>
              <Text style={styles.itemTitle} numberOfLines={1}>
                {t.title}
              </Text>
              {t.due_date ? <Text style={styles.meta}>🚩 {shortDate(t.due_date)}</Text> : null}
            </Pressable>
          ))}
        </Fold>
      )}

      {/* done lately, folded */}
      {done.length > 0 && (
        <Fold styles={styles} icon="✓" title="Done · 2 weeks" count={done.length} open={showDone} onToggle={() => setShowDone(!showDone)}>
          {done.map((t) => (
            <Pressable key={t.id} style={styles.itemRow} onPress={() => open(t.id)}>
              <Text style={[styles.itemTitle, { color: c.textSecondary }]} numberOfLines={1}>
                {t.title}
              </Text>
              {t.total_time_seconds > 0 && <Text style={styles.metaStrong}>⏱ {fmtH(t.total_time_seconds / 3600)}</Text>}
              <Text style={[styles.meta, styles.doneDate]}>{shortDate(doneOn(t))}</Text>
            </Pressable>
          ))}
        </Fold>
      )}
    </ScrollView>
  );
}

type Styles = ReturnType<typeof createStyles>;

function Tile(props: { styles: Styles; icon: string; value: string; label: string; sub?: string; color?: string }) {
  const { styles } = props;
  return (
    <View style={styles.tile}>
      <Text style={styles.tileIcon}>{props.icon}</Text>
      <Text style={[styles.tileValue, props.color ? { color: props.color } : null]} numberOfLines={1}>
        {props.value}
      </Text>
      <Text style={styles.tileLabel} numberOfLines={1}>
        {props.label}
        {props.sub ? ` ${props.sub}` : ''}
      </Text>
    </View>
  );
}

function Section(props: { styles: Styles; icon: string; title: string; count: number; children: ReactNode }) {
  const { styles } = props;
  return (
    <View style={{ marginTop: 20 }}>
      <View style={styles.sectionHead}>
        <Text style={styles.section}>
          {props.icon} {props.title}
        </Text>
        {props.count > 0 && <Text style={styles.count}>{props.count}</Text>}
      </View>
      <View style={{ gap: 8 }}>{props.children}</View>
    </View>
  );
}

function Fold(props: { styles: Styles; icon: string; title: string; count: number; open: boolean; onToggle: () => void; children: ReactNode }) {
  const { styles } = props;
  return (
    <View style={styles.fold}>
      <Pressable style={styles.foldHead} onPress={props.onToggle}>
        <Text style={styles.section}>
          {props.icon} {props.title}
        </Text>
        <Text style={styles.count}>{props.count}</Text>
        <View style={{ flex: 1 }} />
        <Text style={styles.chevron}>{props.open ? '⌃' : '⌄'}</Text>
      </Pressable>
      {props.open && <View style={{ marginTop: 8, gap: 2 }}>{props.children}</View>}
    </View>
  );
}

function createStyles(c: ThemeColors) {
  return StyleSheet.create({
    container: { flex: 1, backgroundColor: c.background },
    content: { padding: 16, paddingBottom: 64, width: '100%', maxWidth: 720, alignSelf: 'center' },
    meta: { fontSize: 12, color: c.textMuted },
    metaStrong: { fontSize: 13, fontWeight: '600', color: c.textSecondary },
    dot: { width: 10, height: 10, borderRadius: 5 },
    chevron: { fontSize: 18, color: c.textMuted },
    doneDate: { minWidth: 44, textAlign: 'right' },
    empty: { fontSize: 14, color: c.textMuted, paddingVertical: 8 },

    pills: { gap: 8, paddingBottom: 4 },
    pill: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      borderWidth: 1,
      borderColor: c.border,
      borderRadius: 20,
      paddingHorizontal: 14,
      paddingVertical: 8,
      backgroundColor: c.surface,
    },
    pillText: { fontSize: 15, fontWeight: '600', color: c.text },
    pillTextOn: { color: '#ffffff' },

    tiles: { flexDirection: 'row', gap: 8, marginTop: 14 },
    tile: { flex: 1, paddingVertical: 12, paddingHorizontal: 6, borderRadius: 12, backgroundColor: c.surface, borderWidth: 1, borderColor: c.border, alignItems: 'center' },
    tileIcon: { fontSize: 16 },
    tileValue: { fontSize: 22, fontWeight: '800', color: c.text, marginTop: 2 },
    tileLabel: { fontSize: 11, fontWeight: '600', color: c.textMuted, textTransform: 'uppercase', letterSpacing: 0.4, marginTop: 2 },

    sectionHead: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 8 },
    section: { fontSize: 17, fontWeight: '700', color: c.text },
    count: { fontSize: 12, fontWeight: '700', color: c.textSecondary, backgroundColor: c.surfaceAlt, borderRadius: 10, paddingHorizontal: 8, paddingVertical: 2, overflow: 'hidden' },

    card: { padding: 12, borderRadius: 12, backgroundColor: c.surface, borderWidth: 1, borderColor: c.border, gap: 8 },
    cardLate: { borderColor: c.danger, borderLeftWidth: 5 },
    cardTitle: { fontSize: 15, fontWeight: '600', color: c.text },
    row: { flexDirection: 'row', alignItems: 'center', gap: 8, justifyContent: 'space-between' },
    who: { backgroundColor: c.surfaceAlt, borderRadius: 10, paddingHorizontal: 8, paddingVertical: 3 },
    whoText: { fontSize: 13, fontWeight: '600', color: c.text },
    barTrack: { height: 6, borderRadius: 3, backgroundColor: c.surfaceAlt, overflow: 'hidden' },
    barFill: { height: 6, borderRadius: 3 },

    dayBlock: { flexDirection: 'row', gap: 10, alignItems: 'flex-start', paddingVertical: 6, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: c.border },
    dayChip: { width: 92, borderRadius: 8, paddingVertical: 4, alignItems: 'center', backgroundColor: c.surfaceAlt },
    dayChipText: { fontSize: 12, fontWeight: '700', color: c.text },
    itemRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 4 },
    itemIcon: { fontSize: 13, width: 18, textAlign: 'center', color: c.textSecondary },
    itemTitle: { flex: 1, fontSize: 15, color: c.text },

    fold: { marginTop: 16, padding: 12, borderRadius: 12, backgroundColor: c.surface, borderWidth: 1, borderColor: c.border },
    foldHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  });
}
