// Unclassified tasks: every task without a category, open ones first, so they
// can be classified later. Tap a task to show the categories; picking one
// classifies it and it leaves the list.
import { useFocusEffect, useRouter } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { CategoryPicker } from '../components/CategoryPicker';
import { listCategories, listUnclassifiedTasks } from '../lib/categories';
import { formatDuration, formatHours } from '../lib/format';
import { listProjects, updateTask } from '../lib/queries';
import { useRemoteRefresh } from '../lib/remoteChanges';
import { useThemeColors, type ThemeColors } from '../lib/theme';
import type { Project, Task } from '../lib/types';
import { currentEstimate } from '../lib/estimate';

export default function ClassifyScreen() {
  const db = useSQLiteContext();
  const router = useRouter();
  const c = useThemeColors();
  const styles = useMemo(() => createStyles(c), [c]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [projects, setProjects] = useState<Record<string, Project>>({});
  const [categories, setCategories] = useState<string[]>([]);
  const [openId, setOpenId] = useState<string | null>(null);
  const [showFinished, setShowFinished] = useState(false);

  const reload = useCallback(async () => {
    const [rows, projectRows, cats] = await Promise.all([listUnclassifiedTasks(db), listProjects(db), listCategories(db)]);
    setTasks(rows);
    setProjects(Object.fromEntries(projectRows.map((p) => [p.id, p])));
    setCategories(cats);
  }, [db]);

  useRemoteRefresh(reload);
  useFocusEffect(
    useCallback(() => {
      reload();
    }, [reload])
  );

  async function classify(task: Task, category: string | null) {
    if (!category) return;
    await updateTask(db, task.id, { category });
    setOpenId(null);
    reload();
  }

  const open = tasks.filter((t) => t.status !== 'done');
  const finished = tasks.filter((t) => t.status === 'done');

  function renderTask(t: Task) {
    const p = projects[t.project_id];
    const expanded = openId === t.id;
    return (
      <View key={t.id} style={styles.row}>
        <Pressable onPress={() => setOpenId(expanded ? null : t.id)}>
          <Text style={styles.title}>{t.title}</Text>
          <View style={styles.metaRow}>
            {p && <View style={[styles.dot, { backgroundColor: p.color }]} />}
            <Text style={styles.meta} numberOfLines={1}>
              {p?.name ?? 'No project'}
              {currentEstimate(t) != null ? ` · est ${formatHours(currentEstimate(t)!)}` : ''}
              {t.total_time_seconds > 0 ? ` · logged ${formatDuration(t.total_time_seconds)}` : ''}
            </Text>
          </View>
        </Pressable>
        {expanded ? (
          <View style={styles.picker}>
            <CategoryPicker value={null} onChange={(cat) => classify(t, cat)} categories={categories} />
            <Pressable onPress={() => router.push(`/task/${t.id}`)} hitSlop={6}>
              <Text style={styles.link}>Open task</Text>
            </Pressable>
          </View>
        ) : null}
      </View>
    );
  }

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      {tasks.length === 0 ? (
        <Text style={styles.empty}>All tasks are classified. 🎉</Text>
      ) : (
        <Text style={styles.intro}>Tap a task to pick its category.</Text>
      )}

      {open.length > 0 && <Text style={styles.section}>Open · {open.length}</Text>}
      {open.map(renderTask)}

      {finished.length > 0 && (
        <Pressable onPress={() => setShowFinished((v) => !v)} hitSlop={6}>
          <Text style={styles.section}>
            Done · {finished.length} <Text style={styles.link}>{showFinished ? 'Hide' : 'Show'}</Text>
          </Text>
          {!showFinished && (
            <Text style={styles.hint}>Classifying done tasks with an estimate makes the estimate comparison more accurate.</Text>
          )}
        </Pressable>
      )}
      {showFinished && finished.map(renderTask)}
    </ScrollView>
  );
}

function createStyles(c: ThemeColors) {
  return StyleSheet.create({
    container: { flex: 1, backgroundColor: c.background },
    content: { padding: 16, paddingBottom: 48 },
    intro: { fontSize: 13, color: c.textSecondary, marginBottom: 4 },
    empty: { fontSize: 15, color: c.textSecondary, textAlign: 'center', marginTop: 40 },
    section: { fontSize: 13, fontWeight: '700', color: c.textSecondary, marginTop: 20, marginBottom: 6, textTransform: 'uppercase' },
    hint: { fontSize: 12, color: c.textMuted, marginBottom: 6 },
    row: { paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: c.border },
    title: { fontSize: 15, fontWeight: '500', color: c.text },
    metaRow: { flexDirection: 'row', alignItems: 'center', marginTop: 3, gap: 6 },
    dot: { width: 8, height: 8, borderRadius: 4 },
    meta: { flexShrink: 1, fontSize: 12, color: c.textSecondary },
    picker: { marginTop: 10, gap: 10 },
    link: { fontSize: 13, color: c.link, textTransform: 'none', fontWeight: '500' },
  });
}
