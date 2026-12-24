// Versions (personal projects): plan development per version.
// - Versions view: one card per version (name, expected delivery date, tasks) plus a
//   Backlog card. Tap a task to move it to another version. No dates/estimates on tasks.
// - Board view: ONE kanban of the tasks of every active version, across all personal
//   projects; columns = status, cards coloured by version.
// The delivery date is set by João (tap it) or predicted by Claude (🤖) through the connector.
import { useFocusEffect } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View, useWindowDimensions } from 'react-native';
import DateTimePicker from '../components/DateTimePickerCompat';
import { showAlert } from '../lib/alert';
import { createTask, listProjects, listTasks, updateTask } from '../lib/queries';
import { useRemoteRefresh } from '../lib/remoteChanges';
import { useThemeColors, type ThemeColors } from '../lib/theme';
import type { Project, Task, TaskStatus } from '../lib/types';
import { useIsDesktop } from '../lib/useDesktop';
import { useSession } from '../lib/useSession';
import { createVersion, isVersionTask, loadVersions, nextVersionName, sortVersions, updateVersion, versionProgress, type ProjectVersion } from '../lib/versions';
import { fromDateKey, toDateKey } from '../lib/workCalendar';

const PALETTE = ['#4F46E5', '#059669', '#D97706', '#DB2777', '#0891B2', '#7C3AED', '#DC2626', '#65A30D'];
// Colour by order of creation, so versions side by side never share one (until 8+).
let colorOrder = new Map<string, number>();
const versionColor = (id: string) => PALETTE[(colorOrder.get(id) ?? 0) % PALETTE.length];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function dateLabel(key: string | null): string {
  if (!key) return '—';
  const d = fromDateKey(key);
  return `${d.getDate()} ${MONTHS[d.getMonth()]}${d.getFullYear() !== new Date().getFullYear() ? ` ${d.getFullYear() % 100}` : ''}`;
}

// Board columns. 'In tests' is stored as status in_progress + in_tests = 1 (so work screens never see it).
const COLUMNS: { key: string; status: TaskStatus; inTests: boolean; icon: string; hint: string }[] = [
  { key: 'todo', status: 'not_started', inTests: false, icon: '○', hint: 'nothing made yet' },
  { key: 'doing', status: 'in_progress', inTests: false, icon: '◐', hint: 'being made' },
  { key: 'tests', status: 'in_progress', inTests: true, icon: '🧪', hint: 'checking on my PC' },
  { key: 'done', status: 'done', inTests: false, icon: '●', hint: 'in a playable version' },
];
const columnOf = (t: Task) => (t.status === 'done' ? 3 : t.status === 'in_progress' ? (t.in_tests ? 2 : 1) : 0);

export default function VersionsScreen() {
  const db = useSQLiteContext();
  const { session } = useSession();
  const c = useThemeColors();
  const styles = useMemo(() => createStyles(c), [c]);
  const desktop = useIsDesktop();
  const { width } = useWindowDimensions();

  const [loading, setLoading] = useState(true);
  const [projects, setProjects] = useState<Project[]>([]);
  const [versions, setVersions] = useState<ProjectVersion[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [mode, setMode] = useState<'versions' | 'board'>('versions');
  const [projectId, setProjectId] = useState<string | null>(null);
  const [selectedTask, setSelectedTask] = useState<string | null>(null);
  const [dateFor, setDateFor] = useState<string | null>(null);
  const [adding, setAdding] = useState<string | null>(null); // version id or 'backlog'
  const [draft, setDraft] = useState('');
  const [hidden, setHidden] = useState<Set<string>>(new Set()); // board filter: versions switched off

  const userId = session?.user.id;

  const reload = useCallback(async () => {
    if (!userId) return;
    const personal = (await listProjects(db, false)).filter((p) => p.kind === 'personal');
    const ids = new Set(personal.map((p) => p.id));
    const [vs, ts] = await Promise.all([loadVersions(userId), listTasks(db)]);
    setProjects(personal);
    setVersions(vs.filter((v) => ids.has(v.project_id)));
    setTasks(ts.filter((t) => ids.has(t.project_id) && isVersionTask(t)));
    setProjectId((cur) => (cur && ids.has(cur) ? cur : personal[0]?.id ?? null));
    setLoading(false);
  }, [db, userId]);

  useFocusEffect(
    useCallback(() => {
      reload();
    }, [reload])
  );
  useRemoteRefresh(reload);

  const fail = (e: unknown) => showAlert('Could not save', e instanceof Error ? e.message : 'Try again.');
  const run = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      await reload();
    } catch (e) {
      fail(e);
    }
  };

  colorOrder = new Map([...versions].sort((a, b) => a.created_at.localeCompare(b.created_at)).map((v, i) => [v.id, i]));
  const project = projects.find((p) => p.id === projectId) ?? null;
  const projectVersions = sortVersions(versions.filter((v) => v.project_id === projectId));
  const projectTasks = tasks.filter((t) => t.project_id === projectId);
  const versionIds = new Set(projectVersions.map((v) => v.id));
  const backlog = projectTasks.filter((t) => !t.version_id || !versionIds.has(t.version_id));

  const addVersion = () =>
    projectId && userId && run(() => createVersion(userId, { project_id: projectId, name: nextVersionName(projectVersions) }));
  const addTask = (versionId: string | null) => {
    const title = draft.trim();
    if (!title || !projectId) return;
    setDraft('');
    run(() => createTask(db, { title, project_id: projectId, version_id: versionId }));
  };
  const toggleDone = (t: Task) => run(() => updateTask(db, t.id, { status: t.status === 'done' ? 'not_started' : 'done' }));
  const moveTask = (t: Task, versionId: string | null) => {
    setSelectedTask(null);
    return run(() => updateTask(db, t.id, { version_id: versionId }));
  };
  const setDate = (v: ProjectVersion, key: string | null) =>
    userId && run(() => updateVersion(userId, v.id, { delivery_date: key, delivery_source: 'me' }));
  const today = toDateKey(new Date());

  // ---------- cards ----------
  const taskRow = (t: Task, others: ProjectVersion[], current: string | null) => {
    const open = selectedTask === t.id;
    return (
      <View key={t.id}>
        <View style={styles.taskRow}>
          <Pressable onPress={() => toggleDone(t)} hitSlop={8} style={[styles.check, t.status === 'done' && styles.checkDone]}>
            {t.status === 'done' && <Text style={styles.checkMark}>✓</Text>}
          </Pressable>
          <Pressable style={{ flex: 1 }} onPress={() => setSelectedTask(open ? null : t.id)}>
            <Text style={[styles.taskTitle, t.status === 'done' && styles.taskDone]} numberOfLines={open ? 0 : 2}>
              {t.title}
            </Text>
          </Pressable>
          {t.status === 'in_progress' && <Text style={styles.doing}>{t.in_tests ? '🧪' : '◐'}</Text>}
        </View>
        {open && (
          <View style={styles.moveRow}>
            {current !== null && (
              <Pressable style={[styles.movePill, { borderColor: c.border }]} onPress={() => moveTask(t, null)}>
                <Text style={styles.moveText}>🗃</Text>
              </Pressable>
            )}
            {others
              .filter((v) => v.id !== current)
              .map((v) => (
                <Pressable key={v.id} style={[styles.movePill, { backgroundColor: versionColor(v.id) }]} onPress={() => moveTask(t, v.id)}>
                  <Text style={[styles.moveText, { color: '#fff' }]}>{v.name}</Text>
                </Pressable>
              ))}
          </View>
        )}
      </View>
    );
  };

  const addRow = (key: string, versionId: string | null) =>
    adding === key ? (
      <TextInput
        autoFocus
        value={draft}
        onChangeText={setDraft}
        onSubmitEditing={() => addTask(versionId)}
        onBlur={() => {
          if (!draft.trim()) setAdding(null);
        }}
        placeholder="+"
        placeholderTextColor={c.textMuted}
        returnKeyType="done"
        style={styles.addInput}
      />
    ) : (
      <Pressable onPress={() => (setAdding(key), setDraft(''))} style={styles.addBtn} hitSlop={6}>
        <Text style={styles.addPlus}>＋</Text>
      </Pressable>
    );

  const sortTasks = (list: Task[]) => [...list].sort((a, b) => Number(a.status === 'done') - Number(b.status === 'done') || a.created_at.localeCompare(b.created_at));
  const cardStyle = [styles.card, desktop ? { width: 340 } : null];

  const versionCard = (v: ProjectVersion) => {
    const list = projectTasks.filter((t) => t.version_id === v.id);
    const { done, total } = versionProgress(list);
    const late = !!v.delivery_date && v.delivery_date < today && (total === 0 || done < total);
    const color = versionColor(v.id);
    return (
      <View key={v.id} style={[...cardStyle, { borderTopColor: color }, !v.active && { opacity: 0.55 }]}>
        <View style={styles.cardHead}>
          <TextInput
            defaultValue={v.name}
            onEndEditing={(e) => {
              const name = e.nativeEvent.text.trim();
              if (name && name !== v.name && userId) run(() => updateVersion(userId, v.id, { name }));
            }}
            style={styles.cardName}
            selectTextOnFocus
          />
          <Pressable
            accessibilityLabel={v.active ? 'Active' : 'Inactive'}
            hitSlop={8}
            onPress={() => userId && run(() => updateVersion(userId, v.id, { active: !v.active }))}
            style={[styles.activeDot, { backgroundColor: v.active ? '#059669' : c.border }]}
          />
        </View>
        <View style={styles.dateRow}>
          <Pressable style={[styles.dateChip, late && { backgroundColor: c.danger }]} onPress={() => setDateFor(dateFor === v.id ? null : v.id)}>
            <Text style={[styles.dateText, late && { color: '#fff' }]}>
              📅 {dateLabel(v.delivery_date)}
              {v.delivery_source === 'claude' && v.delivery_date ? '  🤖' : ''}
            </Text>
          </Pressable>
          {v.delivery_date && (
            <Pressable hitSlop={8} onPress={() => setDate(v, null)}>
              <Text style={styles.clear}>✕</Text>
            </Pressable>
          )}
          <View style={{ flex: 1 }} />
          <Text style={styles.count}>
            {done}/{total}
          </Text>
        </View>
        <View style={styles.bar}>
          <View style={[styles.barFill, { width: `${total ? (done / total) * 100 : 0}%`, backgroundColor: color }]} />
        </View>
        {dateFor === v.id && (
          <DateTimePicker
            value={v.delivery_date ? fromDateKey(v.delivery_date) : new Date()}
            mode="date"
            display={Platform.OS === 'ios' ? 'inline' : 'default'}
            onChange={(_e, selected) => {
              if (Platform.OS !== 'ios') setDateFor(null);
              if (selected) setDate(v, toDateKey(selected));
            }}
          />
        )}
        {sortTasks(list).map((t) => taskRow(t, [...projectVersions], v.id))}
        {addRow(v.id, v.id)}
      </View>
    );
  };

  const backlogCard = (
    <View key="backlog" style={[...cardStyle, styles.backlog]}>
      <View style={styles.cardHead}>
        <Text style={styles.backlogTitle}>🗃</Text>
        <View style={{ flex: 1 }} />
        <Text style={styles.count}>{backlog.filter((t) => t.status !== 'done').length}</Text>
      </View>
      {sortTasks(backlog).map((t) => taskRow(t, projectVersions, null))}
      {addRow('backlog', null)}
    </View>
  );

  // ---------- board ----------
  const activeVersions = sortVersions(versions.filter((v) => v.active));
  const shownVersions = activeVersions.filter((v) => !hidden.has(v.id));
  const order = new Map(shownVersions.map((v, i) => [v.id, i]));
  const boardTasks = tasks.filter((t) => t.version_id && order.has(t.version_id));
  const multiProject = projects.length > 1;
  const colW = desktop ? undefined : Math.min(width * 0.74, 340);

  const step = (t: Task, dir: -1 | 1) => {
    const i = columnOf(t) + dir;
    if (i < 0 || i >= COLUMNS.length) return;
    run(() => updateTask(db, t.id, { status: COLUMNS[i].status, in_tests: COLUMNS[i].inTests ? 1 : 0 }));
  };

  const board = (
    <>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.legend} style={{ flexGrow: 0 }}>
        {activeVersions.map((v) => {
          const off = hidden.has(v.id);
          const proj = projects.find((p) => p.id === v.project_id);
          return (
            <Pressable
              key={v.id}
              onPress={() =>
                setHidden((cur) => {
                  const n = new Set(cur);
                  off ? n.delete(v.id) : n.add(v.id);
                  return n;
                })
              }
              style={[styles.legendPill, { backgroundColor: off ? c.surfaceAlt : versionColor(v.id) }]}
            >
              <Text style={[styles.legendText, { color: off ? c.textMuted : '#fff' }]}>
                {multiProject && proj ? `${proj.name} ` : ''}
                {v.name}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>
      <ScrollView horizontal={!desktop} contentContainerStyle={desktop ? styles.boardDesktop : styles.boardPhone} style={{ flex: 1 }}>
        {COLUMNS.map((col, ci) => {
          const list = boardTasks
            .filter((t) => columnOf(t) === ci)
            .sort((a, b) => (order.get(a.version_id!) ?? 0) - (order.get(b.version_id!) ?? 0) || a.created_at.localeCompare(b.created_at));
          return (
            <View key={col.key} style={[styles.column, desktop ? { flex: 1 } : { width: colW }]}>
              <Text style={styles.colHead}>
                {col.icon} {list.length}
              </Text>
              <Text style={styles.colHint}>{col.hint}</Text>
              <ScrollView showsVerticalScrollIndicator={false}>
                {list.map((t) => {
                  const v = shownVersions.find((x) => x.id === t.version_id)!;
                  return (
                    <View key={t.id} style={[styles.kCard, { borderLeftColor: versionColor(v.id) }]}>
                      <Text style={[styles.taskTitle, ci === 3 && styles.taskDone]}>{t.title}</Text>
                      <View style={styles.kFoot}>
                        <View style={[styles.tag, { backgroundColor: versionColor(v.id) }]}>
                          <Text style={styles.tagText}>{v.name}</Text>
                        </View>
                        <View style={{ flex: 1 }} />
                        {ci > 0 && (
                          <Pressable hitSlop={8} onPress={() => step(t, -1)} style={styles.arrow}>
                            <Text style={styles.arrowText}>◀</Text>
                          </Pressable>
                        )}
                        {ci < COLUMNS.length - 1 && (
                          <Pressable hitSlop={8} onPress={() => step(t, 1)} style={styles.arrow}>
                            <Text style={styles.arrowText}>▶</Text>
                          </Pressable>
                        )}
                      </View>
                    </View>
                  );
                })}
              </ScrollView>
            </View>
          );
        })}
      </ScrollView>
    </>
  );

  if (loading) return <ActivityIndicator style={{ marginTop: 40 }} />;
  if (!projects.length) {
    return (
      <View style={styles.empty}>
        <Text style={{ fontSize: 40 }}>🧩</Text>
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <View style={styles.toolbar}>
        <View style={styles.seg}>
          {(['versions', 'board'] as const).map((m) => (
            <Pressable key={m} onPress={() => setMode(m)} style={[styles.segBtn, mode === m && styles.segOn]}>
              <Text style={[styles.segText, mode === m && styles.segTextOn]}>{m === 'versions' ? '▦' : '▥'}</Text>
            </Pressable>
          ))}
        </View>
        {mode === 'versions' && projects.length > 1 && (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, alignItems: 'center' }}>
            {projects.map((p) => (
              <Pressable
                key={p.id}
                onPress={() => setProjectId(p.id)}
                style={[styles.projPill, { borderColor: p.color }, p.id === projectId && { backgroundColor: p.color }]}
              >
                <Text style={[styles.projText, p.id === projectId && { color: '#fff' }]}>{p.name}</Text>
              </Pressable>
            ))}
          </ScrollView>
        )}
        {mode === 'versions' && projects.length === 1 && project && <Text style={[styles.projText, { color: project.color }]}>{project.name}</Text>}
        <View style={{ flex: 1 }} />
        {mode === 'versions' && (
          <Pressable style={styles.newBtn} onPress={addVersion}>
            <Text style={styles.newBtnText}>＋ 🏷️</Text>
          </Pressable>
        )}
      </View>
      {mode === 'board' ? (
        activeVersions.length ? board : <Text style={styles.hint}>—</Text>
      ) : (
        <ScrollView contentContainerStyle={styles.grid}>
          {backlogCard}
          {projectVersions.map(versionCard)}
        </ScrollView>
      )}
    </View>
  );
}

function createStyles(c: ThemeColors) {
  return StyleSheet.create({
    container: { flex: 1, backgroundColor: c.background },
    empty: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: c.background },
    hint: { textAlign: 'center', color: c.textMuted, fontSize: 28, marginTop: 40 },
    toolbar: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 10 },
    seg: { flexDirection: 'row', backgroundColor: c.surfaceAlt, borderRadius: 10, padding: 3 },
    segBtn: { paddingHorizontal: 14, paddingVertical: 6, borderRadius: 8 },
    segOn: { backgroundColor: c.accent },
    segText: { fontSize: 18, color: c.textSecondary },
    segTextOn: { color: c.accentText },
    projPill: { borderWidth: 1.5, borderRadius: 16, paddingHorizontal: 12, paddingVertical: 5 },
    projText: { fontSize: 14, fontWeight: '700', color: c.text },
    newBtn: { backgroundColor: c.surfaceAlt, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 7 },
    newBtnText: { fontSize: 16 },
    grid: { padding: 16, gap: 14, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-start' },
    card: { width: '100%', backgroundColor: c.surface, borderRadius: 14, borderTopWidth: 5, borderTopColor: c.border, padding: 14, gap: 6 },
    backlog: { borderTopColor: c.border, borderStyle: 'dashed', borderWidth: 1, borderColor: c.border },
    backlogTitle: { fontSize: 22 },
    cardHead: { flexDirection: 'row', alignItems: 'center', gap: 10 },
    cardName: { flex: 1, fontSize: 20, fontWeight: '800', color: c.text, padding: 0 },
    activeDot: { width: 16, height: 16, borderRadius: 8 },
    dateRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
    dateChip: { backgroundColor: c.surfaceAlt, borderRadius: 14, paddingHorizontal: 12, paddingVertical: 6 },
    dateText: { fontSize: 14, fontWeight: '700', color: c.text },
    clear: { fontSize: 14, color: c.textMuted },
    count: { fontSize: 14, fontWeight: '700', color: c.textSecondary },
    bar: { height: 6, borderRadius: 3, backgroundColor: c.surfaceAlt, overflow: 'hidden', marginBottom: 4 },
    barFill: { height: 6, borderRadius: 3 },
    taskRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 7 },
    check: { width: 22, height: 22, borderRadius: 11, borderWidth: 2, borderColor: c.textMuted, alignItems: 'center', justifyContent: 'center' },
    checkDone: { backgroundColor: '#059669', borderColor: '#059669' },
    checkMark: { color: '#fff', fontSize: 13, fontWeight: '800' },
    taskTitle: { fontSize: 15, color: c.text },
    taskDone: { color: c.textMuted, textDecorationLine: 'line-through' },
    doing: { fontSize: 16, color: c.link },
    moveRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingLeft: 32, paddingBottom: 8 },
    movePill: { borderRadius: 14, paddingHorizontal: 12, paddingVertical: 6, borderWidth: 1, borderColor: 'transparent' },
    moveText: { fontSize: 14, fontWeight: '700', color: c.text },
    addBtn: { alignSelf: 'flex-start', paddingVertical: 4, paddingHorizontal: 4 },
    addPlus: { fontSize: 20, color: c.textMuted },
    addInput: { fontSize: 15, color: c.text, borderBottomWidth: 1, borderBottomColor: c.border, paddingVertical: 6 },
    legend: { gap: 8, paddingHorizontal: 16, paddingBottom: 10 },
    legendPill: { borderRadius: 16, paddingHorizontal: 12, paddingVertical: 6 },
    legendText: { fontSize: 13, fontWeight: '700' },
    boardDesktop: { flexDirection: 'row', gap: 14, paddingHorizontal: 16, paddingBottom: 16, flexGrow: 1 },
    boardPhone: { gap: 12, paddingHorizontal: 16, paddingBottom: 16 },
    column: { backgroundColor: c.surface, borderRadius: 14, padding: 10 },
    colHead: { fontSize: 18, fontWeight: '800', color: c.textSecondary, paddingHorizontal: 4 },
    colHint: { fontSize: 11, color: c.textMuted, marginBottom: 8, paddingHorizontal: 4 },
    kCard: { backgroundColor: c.background, borderRadius: 10, borderLeftWidth: 5, padding: 10, marginBottom: 8, gap: 8 },
    kFoot: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    tag: { borderRadius: 10, paddingHorizontal: 8, paddingVertical: 2 },
    tagText: { color: '#fff', fontSize: 12, fontWeight: '700' },
    arrow: { backgroundColor: c.surfaceAlt, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 5 },
    arrowText: { fontSize: 12, color: c.text },
  });
}
