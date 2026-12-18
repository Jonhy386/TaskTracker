// Estimate vs actual: for finished tasks that had an estimate, how the time
// logged compares, per category and per project. Tap a row to see its tasks.
import { useFocusEffect, useRouter } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import {
  countUnclassifiedTasks,
  describeRatio,
  groupAccuracy,
  listAccuracyTasks,
  type AccuracyRow,
  type AccuracyTask,
} from '../lib/categories';
import { formatDuration, formatHours } from '../lib/format';
import { listProjects } from '../lib/queries';
import { useRemoteRefresh } from '../lib/remoteChanges';
import { useThemeColors, type ThemeColors } from '../lib/theme';
import type { Project } from '../lib/types';

const PERIODS = [
  { key: '4w', label: '4 weeks', days: 28 },
  { key: '3m', label: '3 months', days: 91 },
  { key: 'all', label: 'All time', days: null },
] as const;
type PeriodKey = (typeof PERIODS)[number]['key'];

const NONE = '__none__';

function sinceFor(days: number | null): string | null {
  if (days == null) return null;
  const d = new Date(Date.now() - days * 86400000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const hoursText = (h: number) => formatDuration(Math.round(h * 3600));

export default function EstimatesScreen() {
  const db = useSQLiteContext();
  const router = useRouter();
  const c = useThemeColors();
  const styles = useMemo(() => createStyles(c), [c]);
  const [period, setPeriod] = useState<PeriodKey>('3m');
  const [tasks, setTasks] = useState<AccuracyTask[]>([]);
  const [projects, setProjects] = useState<Record<string, Project>>({});
  const [unclassified, setUnclassified] = useState(0);
  const [expanded, setExpanded] = useState<string | null>(null);

  const reload = useCallback(async () => {
    const days = PERIODS.find((p) => p.key === period)!.days;
    const [rows, projectRows, n] = await Promise.all([
      listAccuracyTasks(db, sinceFor(days)),
      listProjects(db),
      countUnclassifiedTasks(db),
    ]);
    setTasks(rows);
    setProjects(Object.fromEntries(projectRows.map((p) => [p.id, p])));
    setUnclassified(n);
  }, [db, period]);

  useRemoteRefresh(reload);
  useFocusEffect(
    useCallback(() => {
      reload();
    }, [reload])
  );

  const overall = groupAccuracy(tasks, () => 'all', () => ({ label: 'All' }))[0];
  const byCategory = groupAccuracy(
    tasks,
    (t) => t.category ?? NONE,
    (k) => ({ label: k === NONE ? 'Not classified' : k })
  );
  const byProject = groupAccuracy(
    tasks,
    (t) => t.project_id,
    (k) => ({ label: projects[k]?.name ?? 'Unknown project', color: projects[k]?.color })
  );

  function ratioStyle(ratio: number) {
    if (ratio >= 1.2) return styles.badgeOver;
    if (ratio <= 0.8) return styles.badgeUnder;
    return styles.badgeOk;
  }

  function renderRow(group: string, row: AccuracyRow, match: (t: AccuracyTask) => boolean) {
    const id = `${group}:${row.key}`;
    const open = expanded === id;
    return (
      <View key={id} style={styles.row}>
        <Pressable onPress={() => setExpanded(open ? null : id)}>
          <View style={styles.rowTop}>
            {row.color && <View style={[styles.dot, { backgroundColor: row.color }]} />}
            <Text style={[styles.rowLabel, row.key === NONE && styles.muted]} numberOfLines={1}>
              {row.label}
            </Text>
            <Text style={[styles.badge, ratioStyle(row.ratio)]}>{describeRatio(row.ratio)}</Text>
          </View>
          <Text style={styles.rowMeta}>
            {row.tasks} {row.tasks === 1 ? 'task' : 'tasks'} · estimated {hoursText(row.estimateHours)} · logged{' '}
            {hoursText(row.actualHours)}
          </Text>
        </Pressable>
        {open &&
          tasks
            .filter(match)
            .sort((a, b) => b.finished.localeCompare(a.finished))
            .map((t) => {
              const r = t.total_time_seconds / 3600 / t.estimate_hours;
              return (
                <Pressable key={t.id} style={styles.taskRow} onPress={() => router.push(`/task/${t.id}`)}>
                  <Text style={styles.taskTitle} numberOfLines={2}>
                    {t.title}
                  </Text>
                  <Text style={styles.taskMeta}>
                    est {formatHours(t.estimate_hours)} · logged {formatDuration(t.total_time_seconds)} ·{' '}
                    <Text style={r >= 1.2 ? styles.over : r <= 0.8 ? styles.under : undefined}>{Math.round(r * 100)}%</Text>
                  </Text>
                </Pressable>
              );
            })}
      </View>
    );
  }

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      <View style={styles.periods}>
        {PERIODS.map((p) => (
          <Pressable key={p.key} style={[styles.chip, period === p.key && styles.chipOn]} onPress={() => setPeriod(p.key)}>
            <Text style={[styles.chipText, period === p.key && styles.chipTextOn]}>{p.label}</Text>
          </Pressable>
        ))}
      </View>

      {overall ? (
        <View style={styles.summary}>
          <Text style={styles.summaryBig}>
            {describeRatio(overall.ratio) === 'On target'
              ? 'Your estimates are on target'
              : `Tasks ${describeRatio(overall.ratio).toLowerCase().replace('takes', 'take')} than estimated`}
          </Text>
          <Text style={styles.summaryText}>
            Over {overall.tasks} done {overall.tasks === 1 ? 'task' : 'tasks'}: {hoursText(overall.estimateHours)} estimated,{' '}
            {hoursText(overall.actualHours)} logged.
            {Math.abs(overall.ratio - 1) >= 0.1 ? ` For planning, multiply estimates by about ${overall.ratio.toFixed(1)}.` : ''}
          </Text>
        </View>
      ) : (
        <Text style={styles.empty}>
          No done tasks with an estimate and logged time in this period yet. Add estimates to tasks and the comparison
          fills in as you finish them.
        </Text>
      )}

      {unclassified > 0 && (
        <Pressable style={styles.banner} onPress={() => router.push('/classify')}>
          <Text style={styles.bannerText}>
            {unclassified} {unclassified === 1 ? 'task is' : 'tasks are'} not classified yet. <Text style={styles.link}>Classify</Text>
          </Text>
        </Pressable>
      )}

      {byCategory.length > 0 && <Text style={styles.section}>By category</Text>}
      {byCategory.map((r) => renderRow('cat', r, (t) => (t.category ?? NONE) === r.key))}

      {byProject.length > 0 && <Text style={styles.section}>By project</Text>}
      {byProject.map((r) => renderRow('proj', r, (t) => t.project_id === r.key))}

      {tasks.length > 0 && (
        <Text style={styles.footnote}>
          Counts done one-off tasks that had an estimate and logged time. Meetings and repeating tasks are left out.
        </Text>
      )}
    </ScrollView>
  );
}

function createStyles(c: ThemeColors) {
  return StyleSheet.create({
    container: { flex: 1, backgroundColor: c.background },
    content: { padding: 16, paddingBottom: 48 },
    periods: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 16 },
    chip: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 16, borderWidth: 1, borderColor: c.border, backgroundColor: c.surface },
    chipOn: { backgroundColor: c.accent, borderColor: c.accent },
    chipText: { fontSize: 13, lineHeight: 18, color: c.text },
    chipTextOn: { color: c.accentText, fontWeight: '600' },
    summary: { backgroundColor: c.surface, borderRadius: 12, padding: 14 },
    summaryBig: { fontSize: 22, fontWeight: '700', color: c.text },
    summaryText: { fontSize: 13, lineHeight: 18, color: c.textSecondary, marginTop: 4 },
    empty: { fontSize: 14, lineHeight: 20, color: c.textSecondary },
    banner: { backgroundColor: c.warningBg, borderRadius: 10, padding: 12, marginTop: 12 },
    bannerText: { fontSize: 13, lineHeight: 18, color: c.warning },
    link: { color: c.link, fontWeight: '600' },
    section: { fontSize: 13, fontWeight: '700', color: c.textSecondary, marginTop: 24, marginBottom: 4, textTransform: 'uppercase' },
    row: { paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: c.border },
    rowTop: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    dot: { width: 10, height: 10, borderRadius: 5 },
    rowLabel: { flex: 1, fontSize: 15, fontWeight: '600', color: c.text },
    muted: { color: c.textSecondary, fontStyle: 'italic' },
    rowMeta: { fontSize: 12, color: c.textSecondary, marginTop: 4 },
    badge: { fontSize: 12, fontWeight: '600', paddingHorizontal: 8, paddingVertical: 3, borderRadius: 10, overflow: 'hidden' },
    badgeOver: { backgroundColor: c.warningBg, color: c.warning },
    badgeUnder: { backgroundColor: c.surfaceAlt, color: c.link },
    badgeOk: { backgroundColor: c.surfaceAlt, color: c.textSecondary },
    taskRow: { paddingVertical: 8, paddingLeft: 18 },
    taskTitle: { fontSize: 14, color: c.text },
    taskMeta: { fontSize: 12, color: c.textSecondary, marginTop: 2 },
    over: { color: c.warning, fontWeight: '600' },
    under: { color: c.link, fontWeight: '600' },
    footnote: { fontSize: 12, color: c.textMuted, marginTop: 20 },
  });
}
