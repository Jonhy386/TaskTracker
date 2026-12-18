// Plan my week: the week's objectives (from the Friday review) with progress
// from their linked tasks, so it's clear which are on track and which slip:
// an objective slips when some of its open tasks aren't in this week's plan.
import { useRouter } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { loadObjectives, objectiveProgress, type WeeklyObjective } from '../lib/fridayReview';
import { useThemeColors, type ThemeColors } from '../lib/theme';
import type { Project, Task } from '../lib/types';

const isOpen = (t: Task) => t.status === 'not_started' || t.status === 'in_progress';

export function WeekObjectives(props: {
  userId: string | undefined;
  weekKey: string;
  tasks: Task[];
  projects: Project[];
  /** Task ids in this week's plan (shown plan); null = no plan yet. */
  plannedIds: Set<string> | null;
}) {
  const { userId, weekKey, tasks, projects, plannedIds } = props;
  const router = useRouter();
  const c = useThemeColors();
  const styles = useMemo(() => createStyles(c), [c]);
  const [objectives, setObjectives] = useState<WeeklyObjective[]>([]);

  useEffect(() => {
    if (!userId) return;
    let alive = true;
    loadObjectives(userId, weekKey, weekKey).then((list) => alive && setObjectives(list));
    return () => {
      alive = false;
    };
  }, [userId, weekKey, tasks]);

  const tasksById = useMemo(() => new Map(tasks.map((t) => [t.id, t])), [tasks]);
  const projectsById = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);
  const openReview = () => router.push({ pathname: '/friday-review', params: { week: weekKey } });

  if (!objectives.length) {
    return (
      <Pressable hitSlop={6} onPress={openReview} style={{ marginTop: 6 }}>
        <Text style={styles.muted}>
          🎯 No objectives for this week · <Text style={styles.link}>add them in the Friday review →</Text>
        </Text>
      </Pressable>
    );
  }

  return (
    <View style={styles.box}>
      <Text style={styles.title}>🎯 Objectives this week</Text>
      {objectives.map((o) => {
        const prog = objectiveProgress(o, tasksById);
        const p = o.project_id ? projectsById.get(o.project_id) : undefined;
        const openTasks = o.task_ids.map((id) => tasksById.get(id)).filter((t): t is Task => !!t && isOpen(t));
        const unplanned = plannedIds ? openTasks.filter((t) => !plannedIds.has(t.id)).length : 0;
        let state: { text: string; color: string };
        if (o.status === 'achieved' || (prog.total > 0 && prog.done === prog.total)) state = { text: '✓ Done', color: '#059669' };
        else if (o.status === 'blocked') state = { text: '🔴 Blocked', color: c.danger };
        else if (o.status === 'in_progress') state = { text: '🟡 In progress', color: '#D97706' };
        else if (prog.total === 0) state = { text: 'No linked tasks', color: c.textMuted };
        else if (unplanned > 0) state = { text: `⚠ Slipping: ${unplanned} open task${unplanned === 1 ? '' : 's'} not in this week's plan`, color: '#D97706' };
        else state = { text: plannedIds ? 'On track' : 'No plan yet', color: plannedIds ? '#059669' : c.textMuted };
        return (
          <Pressable key={o.id} style={styles.row} onPress={openReview}>
            <View style={styles.head}>
              {p && <View style={[styles.dot, { backgroundColor: p.color }]} />}
              <Text style={styles.name} numberOfLines={2}>
                {o.title}
              </Text>
              {prog.total > 0 && (
                <Text style={styles.count}>
                  {prog.done} of {prog.total}
                </Text>
              )}
            </View>
            {prog.total > 0 && (
              <View style={styles.bar}>
                <View style={[styles.fill, { width: `${(prog.done / prog.total) * 100}%`, backgroundColor: state.color }]} />
              </View>
            )}
            <Text style={[styles.state, { color: state.color }]}>{state.text}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

function createStyles(c: ThemeColors) {
  return StyleSheet.create({
    box: { marginTop: 12, padding: 12, borderRadius: 10, backgroundColor: c.surface, borderWidth: 1, borderColor: c.border, maxWidth: 720 },
    title: { fontSize: 14, fontWeight: '700', color: c.text, marginBottom: 4 },
    row: { paddingVertical: 6 },
    head: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    dot: { width: 8, height: 8, borderRadius: 4 },
    name: { flex: 1, fontSize: 14, color: c.text },
    count: { fontSize: 12, color: c.textSecondary, fontWeight: '600' },
    bar: { height: 5, borderRadius: 3, backgroundColor: c.surfaceAlt, overflow: 'hidden', marginTop: 4 },
    fill: { height: 5 },
    state: { fontSize: 12, marginTop: 3 },
    muted: { fontSize: 13, color: c.textMuted },
    link: { color: c.link, fontWeight: '500' },
  });
}
