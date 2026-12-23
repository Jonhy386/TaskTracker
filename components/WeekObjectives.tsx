// Plan my week: the week's objectives (from the Friday review) with progress
// from their linked tasks, so it's clear which are on track and which slip:
// an objective slips when some of its open tasks aren't in this week's plan.
import { useRouter } from 'expo-router';
import { RecoverObjectives } from './RecoverObjectives';
import { useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { formatDateDMY } from '../lib/format';
import {
  PICK_FOLD,
  addDaysKey,
  createObjective,
  loadObjectives,
  objectiveProgress,
  pickerGroups,
  updateObjective,
  type WeeklyObjective,
} from '../lib/fridayReview';
import { isoWeek } from '../lib/planEmail';
import { loadPhases, type ProjectPhase } from '../lib/projectPlan';
import { toDateKey, startOfWeek } from '../lib/workCalendar';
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
  const [phases, setPhases] = useState<ProjectPhase[]>([]);
  const [pickingId, setPickingId] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [adding, setAdding] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [reload, setReload] = useState(0);

  useEffect(() => {
    if (!userId) return;
    let alive = true;
    loadObjectives(userId, weekKey, weekKey).then((list) => alive && setObjectives(list));
    return () => {
      alive = false;
    };
  }, [userId, weekKey, tasks, reload]);

  useEffect(() => {
    if (userId) loadPhases(userId).then(setPhases).catch(() => {});
  }, [userId]);

  const tasksById = useMemo(() => new Map(tasks.map((t) => [t.id, t])), [tasks]);
  const projectsById = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);
  const openReview = () => router.push({ pathname: '/friday-review', params: { week: weekKey } });

  const projName = (id: string) => projectsById.get(id)?.name ?? '';
  const phName = (id: string | null | undefined) => (id ? phases.find((ph) => ph.id === id)?.name ?? null : null);
  const today = toDateKey(new Date());

  async function toggleTask(o: WeeklyObjective, taskId: string) {
    if (!userId) return;
    const ids = o.task_ids.includes(taskId) ? o.task_ids.filter((x) => x !== taskId) : [...o.task_ids, taskId];
    setObjectives((list) => list.map((x) => (x.id === o.id ? { ...x, task_ids: ids } : x)));
    await updateObjective(userId, o.id, { task_ids: ids });
  }

  const curMonday = toDateKey(startOfWeek(new Date()));
  const moveTargets = [addDaysKey(weekKey, 7), addDaysKey(weekKey, -7)].filter((w) => w >= curMonday);
  async function moveTo(o: WeeklyObjective, week: string) {
    if (!userId) return;
    setObjectives((list) => list.filter((x) => x.id !== o.id));
    await updateObjective(userId, o.id, { week_start: week });
    setReload((n) => n + 1);
  }

  async function addObjective() {
    const title = newTitle.trim();
    if (!userId || !title) return;
    await createObjective(userId, { week_start: weekKey, title, project_id: null, phase_id: null, task_ids: [] });
    setNewTitle('');
    setAdding(false);
    setReload((n) => n + 1);
  }

  const addBox = adding ? (
    <View style={{ marginTop: 6 }}>
      <TextInput
        style={styles.input}
        value={newTitle}
        onChangeText={setNewTitle}
        placeholder="Objective"
        placeholderTextColor={c.textMuted}
        autoFocus
        onSubmitEditing={addObjective}
        returnKeyType="done"
      />
      <View style={{ flexDirection: 'row', gap: 16, marginTop: 6 }}>
        <Pressable hitSlop={6} onPress={addObjective}>
          <Text style={styles.link}>Add</Text>
        </Pressable>
        <Pressable hitSlop={6} onPress={() => setAdding(false)}>
          <Text style={styles.muted}>Cancel</Text>
        </Pressable>
      </View>
    </View>
  ) : (
    <Pressable hitSlop={6} onPress={() => setAdding(true)} style={{ marginTop: 6 }}>
      <Text style={styles.link}>+ Objective</Text>
    </Pressable>
  );

  // Earlier objectives that were not achieved, offered while planning this week or a coming one.
  const recover =
    weekKey >= toDateKey(startOfWeek(new Date())) ? (
      <RecoverObjectives userId={userId} targets={[weekKey, addDaysKey(weekKey, 7)]} projects={projects} tasks={tasks} onChanged={() => setReload((n) => n + 1)} />
    ) : null;

  if (!objectives.length) {
    return (
      <View style={{ marginTop: 6 }}>
        {recover}
        <Text style={styles.muted}>🎯</Text>
        {addBox}
      </View>
    );
  }

  function renderPicker(o: WeeklyObjective) {
    if (pickingId !== o.id) {
      return (
        <Pressable
          hitSlop={6}
          onPress={() => {
            setPickingId(o.id);
            setSearch('');
          }}
          style={{ marginTop: 4 }}
        >
          <Text style={styles.link}>+ Task</Text>
        </Pressable>
      );
    }
    const q = search.trim().toLowerCase();
    const groups = pickerGroups({
      tasks,
      projectId: o.project_id,
      phaseId: o.phase_id ?? null,
      planned: plannedIds ?? new Set<string>(),
      workProjectIds: new Set(projects.filter((p) => !p.is_closed && p.kind !== 'personal').map((p) => p.id)),
      projName,
      phName,
      query: q,
      weekLabel: `📅 Week ${isoWeek(weekKey)}`,
    });
    return (
      <View style={{ marginTop: 6 }}>
        <TextInput
          style={styles.input}
          value={search}
          onChangeText={setSearch}
          placeholder="🔍 Task, project or phase"
          placeholderTextColor={c.textMuted}
          autoFocus
        />
        {groups.map((g) => {
          const shown = q || g.planned ? g.tasks : g.tasks.slice(0, PICK_FOLD);
          return (
            <View key={g.key} style={{ marginTop: 8 }}>
              <Text style={styles.group}>
                {g.label} <Text style={styles.muted}>{g.tasks.length}</Text>
              </Text>
              {shown.map((t) => {
                const on = o.task_ids.includes(t.id);
                const late = !!t.due_date && t.due_date < today;
                return (
                  <Pressable key={t.id} style={[styles.pickRow, on && { backgroundColor: c.surfaceAlt }]} onPress={() => toggleTask(o, t.id)}>
                    <Text style={[styles.mark, on && { color: c.accent }]}>{on ? '✓' : '+'}</Text>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.name} numberOfLines={2}>
                        {t.title}
                      </Text>
                      <Text style={styles.muted} numberOfLines={1}>
                        {[projName(t.project_id), phName(t.phase_id)].filter((x) => x && x !== g.label).join(' · ')}
                        {t.due_date ? <Text style={late ? { color: c.danger } : undefined}> {formatDateDMY(t.due_date)}</Text> : null}
                      </Text>
                    </View>
                  </Pressable>
                );
              })}
              {shown.length < g.tasks.length && <Text style={styles.muted}>+{g.tasks.length - shown.length} more: search to find them</Text>}
            </View>
          );
        })}
        {groups.length === 0 && <Text style={[styles.muted, { marginTop: 6 }]}>No open tasks match.</Text>}
        <Pressable hitSlop={6} onPress={() => setPickingId(null)} style={{ marginTop: 8 }}>
          <Text style={styles.link}>✓ Done</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <View style={{ maxWidth: 720 }}>
    {recover}
    <View style={styles.box}>
      <Text style={styles.title}>🎯 Objectives</Text>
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
        else if (unplanned > 0) state = { text: `⚠ ${unplanned} not planned`, color: '#D97706' };
        else state = { text: plannedIds ? 'On track' : 'No plan yet', color: plannedIds ? '#059669' : c.textMuted };
        return (
          <View key={o.id} style={styles.row}>
            <Pressable onPress={openReview}>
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
            {weekKey >= curMonday && (
              <View style={styles.moveRow}>
                {moveTargets.map((w) => (
                  <Pressable key={w} hitSlop={6} style={styles.moveChip} onPress={() => moveTo(o, w)}>
                    <Text style={styles.moveText}>→ W{isoWeek(w)}</Text>
                  </Pressable>
                ))}
              </View>
            )}
            {renderPicker(o)}
          </View>
        );
      })}
      {addBox}
    </View>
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
    input: { fontSize: 15, paddingHorizontal: 10, paddingVertical: 7, borderRadius: 8, borderWidth: 1, borderColor: c.border, color: c.text },
    group: { fontSize: 13, fontWeight: '700', color: c.textSecondary, marginBottom: 2 },
    pickRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 7, paddingHorizontal: 6, borderRadius: 8 },
    mark: { width: 18, fontSize: 18, fontWeight: '700', color: c.textMuted, textAlign: 'center' },
    moveRow: { flexDirection: 'row', gap: 8, marginTop: 6 },
    moveChip: { paddingHorizontal: 10, paddingVertical: 5, borderRadius: 12, borderWidth: 1, borderColor: c.border },
    moveText: { fontSize: 13, fontWeight: '600', color: c.text },
    muted: { fontSize: 13, color: c.textMuted },
    link: { color: c.link, fontWeight: '500' },
  });
}
