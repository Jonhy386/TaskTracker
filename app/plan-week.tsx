import { useFocusEffect, useRouter } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { showAlert } from '../lib/alert';
import { formatDateDMY, formatHours } from '../lib/format';
import {
  DEFAULT_PLAN_RULES,
  PLAN_RULE_LABELS,
  planWeek,
  type PlanDay,
  type PlanItem,
  type PlanRule,
  type WeekPlan,
} from '../lib/planner';
import { listProjects, listTasks } from '../lib/queries';
import { useThemeColors, type ThemeColors } from '../lib/theme';
import type { Project, Task } from '../lib/types';
import { useSession } from '../lib/useSession';
import { fromDateKey, startOfWeek, toDateKey } from '../lib/workCalendar';
import { loadWorkSettings } from '../lib/workSettings';
import {
  loadDefaultRules,
  loadWeekPlan,
  saveDefaultRules,
  saveWeekPlan,
  type SavedWeekPlan,
} from '../lib/weekPlans';

const WEEKDAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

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
  const range = `${formatDateDMY(toDateKey(monday)).slice(0, 5)} – ${formatDateDMY(toDateKey(fri)).slice(0, 5)}`;
  return rel ? `${rel} · ${range}` : range;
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

  const [monday, setMonday] = useState(() => startOfWeek(new Date()));
  const [rules, setRules] = useState<PlanRule[]>(DEFAULT_PLAN_RULES);
  const [defaultRules, setDefaultRules] = useState<PlanRule[]>(DEFAULT_PLAN_RULES);
  const [showRules, setShowRules] = useState(false);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [shown, setShown] = useState<Shown>({ kind: 'none' });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const load = useCallback(
    async (week: Date) => {
      if (!userId) return;
      setLoading(true);
      try {
        const [taskRows, projectRows, saved, defaults] = await Promise.all([
          listTasks(db),
          listProjects(db),
          loadWeekPlan(userId, toDateKey(week)),
          loadDefaultRules(userId),
        ]);
        setTasks(taskRows);
        setProjects(projectRows);
        setDefaultRules(defaults);
        setRules(saved?.rules?.length ? saved.rules : defaults);
        setShown(saved ? { kind: 'saved', plan: saved } : { kind: 'none' });
      } finally {
        setLoading(false);
      }
    },
    [db, userId]
  );

  useFocusEffect(
    useCallback(() => {
      load(monday);
    }, [load, monday])
  );

  async function generate() {
    if (!userId) return;
    const settings = await loadWorkSettings(userId);
    const [taskRows, projectRows] = await Promise.all([listTasks(db), listProjects(db)]);
    setTasks(taskRows);
    setProjects(projectRows);
    setShown({
      kind: 'draft',
      plan: planWeek({ tasks: taskRows, projects: projectRows, settings, weekStart: monday, rules }),
    });
  }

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

  const days: PlanDay[] = shown.kind === 'none' ? [] : shown.plan.days;
  const overflow: PlanItem[] = shown.kind === 'none' ? [] : shown.plan.overflow;
  const capacity = days.reduce((s, d) => s + d.capacity, 0);
  const planned = days.reduce((s, d) => s + d.items.reduce((x, i) => x + i.hours, 0), 0);
  const draft = shown.kind === 'draft' ? shown.plan : null;

  function renderItem(item: PlanItem, key: string, late = false) {
    const task = taskMap.get(item.task_id);
    const project = task ? projectMap.get(task.project_id) : undefined;
    const finished = task?.status === 'done' || task?.status === 'cancelled';
    return (
      <Pressable key={key} style={styles.item} onPress={() => task && router.push(`/task/${task.id}`)}>
        <View style={[styles.dot, { backgroundColor: project?.color ?? '#999' }]} />
        <View style={{ flex: 1 }}>
          <Text style={[styles.itemTitle, finished && styles.finished]} numberOfLines={2}>
            {task?.pinned_week === weekKey ? '📌 ' : ''}
            {task?.title ?? 'Deleted task'}
          </Text>
          <Text style={styles.itemMeta}>
            {project?.name ?? ''}
            {task?.due_date ? ` · due ${formatDateDMY(task.due_date).slice(0, 5)}` : ''}
            {late ? ' · ⚠ after due date' : ''}
          </Text>
        </View>
        <Text style={styles.itemHours}>{formatHours(item.hours)}</Text>
      </Pressable>
    );
  }

  const taskTitles = (ids: string[]) =>
    ids.map((id) => taskMap.get(id)).filter((t): t is Task => !!t);

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      <View style={styles.weekNav}>
        <Pressable hitSlop={12} onPress={() => setMonday(addDays(monday, -7))}>
          <Text style={styles.navArrow}>‹</Text>
        </Pressable>
        <Text style={styles.weekLabel}>{weekLabel(monday)}</Text>
        <Pressable hitSlop={12} onPress={() => setMonday(addDays(monday, 7))}>
          <Text style={styles.navArrow}>›</Text>
        </Pressable>
      </View>

      <Pressable style={styles.rulesHeader} onPress={() => setShowRules(!showRules)}>
        <Text style={styles.rulesHeaderText}>
          Priority: {rules.slice(0, 2).map((r) => PLAN_RULE_LABELS[r].split(' (')[0]).join(' → ')}…
        </Text>
        <Text style={styles.link}>{showRules ? 'Hide' : 'Change'}</Text>
      </Pressable>
      {showRules && (
        <View style={styles.rulesBox}>
          <Text style={styles.helper}>📌 Pinned tasks always go first. Then, top rule wins:</Text>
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
      )}

      <View style={styles.actions}>
        <Pressable style={[styles.button, styles.buttonPrimary]} onPress={generate}>
          <Text style={styles.buttonPrimaryText}>{shown.kind === 'none' ? 'Generate plan' : 'Regenerate'}</Text>
        </Pressable>
        {shown.kind === 'draft' && (
          <Pressable style={styles.button} onPress={save} disabled={saving}>
            <Text style={styles.buttonText}>{saving ? 'Saving…' : 'Save plan'}</Text>
          </Pressable>
        )}
      </View>
      {shown.kind === 'saved' && (
        <Text style={styles.helper}>
          ✓ Saved plan · {new Date(shown.plan.updated_at).toLocaleString('pt-PT', { dateStyle: 'short', timeStyle: 'short' })}
        </Text>
      )}
      {shown.kind === 'draft' && <Text style={styles.helper}>Not saved yet.</Text>}

      {loading ? (
        <ActivityIndicator style={{ marginTop: 24 }} />
      ) : shown.kind === 'none' ? (
        <Text style={styles.empty}>No plan for this week yet. Press Generate.</Text>
      ) : (
        <>
          <View style={styles.summary}>
            <Text style={styles.summaryText}>
              Planned <Text style={styles.bold}>{formatHours(Math.round(planned * 100) / 100)}</Text> of{' '}
              {formatHours(capacity)} available
            </Text>
            <View style={styles.bar}>
              <View style={[styles.barFill, { width: `${capacity ? Math.min(100, (planned / capacity) * 100) : 0}%` }]} />
            </View>
          </View>

          {days
            .filter((d) => d.capacity > 0 || d.items.length > 0 || (d.reason && d.reason !== 'Not a work day'))
            .map((d) => {
              const date = fromDateKey(d.date);
              const used = d.items.reduce((s, i) => s + i.hours, 0);
              return (
                <View key={d.date} style={styles.day}>
                  <Text style={styles.dayHeader}>
                    {WEEKDAY[date.getDay()]} {formatDateDMY(d.date).slice(0, 5)}
                    <Text style={styles.dayMeta}>
                      {d.capacity > 0
                        ? `  ·  ${formatHours(Math.round(used * 100) / 100)} / ${formatHours(d.capacity)}`
                        : `  ·  ${d.reason}`}
                    </Text>
                  </Text>
                  {d.items.map((it, idx) => renderItem(it, `${d.date}-${idx}`, !!draft?.late.includes(it.task_id)))}
                  {d.capacity > 0 && d.items.length === 0 && <Text style={styles.free}>Free</Text>}
                </View>
              );
            })}

          {overflow.length > 0 && (
            <View style={styles.day}>
              <Text style={[styles.dayHeader, styles.warn]}>Doesn't fit this week</Text>
              {overflow.map((it, idx) => renderItem(it, `of-${idx}`))}
            </View>
          )}

          {draft && draft.missingEstimate.length > 0 && (
            <View style={styles.day}>
              <Text style={[styles.dayHeader, styles.warn]}>⚠ No estimate (left out) · tap to add one</Text>
              {taskTitles(draft.missingEstimate).map((t) => (
                <Pressable key={t.id} style={styles.item} onPress={() => router.push(`/task/${t.id}`)}>
                  <View style={[styles.dot, { backgroundColor: projectMap.get(t.project_id)?.color ?? '#999' }]} />
                  <Text style={[styles.itemTitle, { flex: 1 }]}>{t.title}</Text>
                </Pressable>
              ))}
            </View>
          )}
          {draft && draft.overEstimate.length > 0 && (
            <View style={styles.day}>
              <Text style={[styles.dayHeader, styles.warn]}>⚠ Estimate used up (left out)</Text>
              {taskTitles(draft.overEstimate).map((t) => (
                <Pressable key={t.id} style={styles.item} onPress={() => router.push(`/task/${t.id}`)}>
                  <View style={[styles.dot, { backgroundColor: projectMap.get(t.project_id)?.color ?? '#999' }]} />
                  <Text style={[styles.itemTitle, { flex: 1 }]}>{t.title}</Text>
                </Pressable>
              ))}
            </View>
          )}
          <Text style={styles.helper}>Only open tasks in Work projects are planned.</Text>
        </>
      )}
    </ScrollView>
  );
}

function createStyles(c: ThemeColors) {
  return StyleSheet.create({
    container: { flex: 1, backgroundColor: c.background },
    content: { padding: 16, paddingBottom: 48 },
    weekNav: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 },
    navArrow: { fontSize: 28, color: c.text, paddingHorizontal: 12 },
    weekLabel: { fontSize: 17, fontWeight: '700', color: c.text },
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
    actions: { flexDirection: 'row', gap: 10, marginTop: 14 },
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
    empty: { color: c.textMuted, textAlign: 'center', marginTop: 32 },
    summary: { marginTop: 16, gap: 6 },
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
  });
}
