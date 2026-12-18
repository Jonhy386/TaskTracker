// Tasks on desktop: filters on the left, a compact grouped list in the
// middle, the selected task on the right. Same data and actions as the
// phone screen, laid out for a mouse and keyboard.
import { Picker } from '@react-native-picker/picker';
import { useFocusEffect } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View, useWindowDimensions } from 'react-native';
import { TaskDetail } from '../../app/task/[id]';
import { createTask, getRunningSession, listProjects, listTasks, startTimer, stopTimer } from '../../lib/queries';
import { projectMatchesSearch } from '../../lib/projectAliases';
import { useRemoteRefresh } from '../../lib/remoteChanges';
import { DUE_GROUPS, completeTask, dueGroup, dueOf, type DueGroup } from '../../lib/taskActions';
import { useThemeColors, type ThemeColors } from '../../lib/theme';
import type { Project, Task, TaskStatus, TimeSession } from '../../lib/types';
import { getAutoZoom } from '../../lib/useDesktop';
import { SIDEBAR_WIDTH } from '../DesktopSidebar';
import { TaskRow } from './TaskRow';

type View_ = 'active' | TaskStatus;

/** Project filter value for "all personal projects" (null = all work projects). */
const PERSONAL = '__personal';
const VIEWS: { key: View_; label: string }[] = [
  { key: 'active', label: 'Active' },
  { key: 'in_progress', label: 'In progress' },
  { key: 'not_started', label: 'Not started' },
  { key: 'done', label: 'Done' },
  { key: 'cancelled', label: 'Cancelled' },
];

export function TasksDesktop() {
  const db = useSQLiteContext();
  const c = useThemeColors();
  const s = useMemo(() => createStyles(c), [c]);
  const { width } = useWindowDimensions();
  // Room left next to the app sidebar, in layout pixels (after auto-zoom).
  const room = width / getAutoZoom() - SIDEBAR_WIDTH;
  const showRail = room >= 1050;
  const compact = room < 1300;

  const [tasks, setTasks] = useState<Task[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [running, setRunning] = useState<TimeSession | null>(null);
  const [view, setView] = useState<View_>('active');
  const [projectFilter, setProjectFilter] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [showMeetings, setShowMeetings] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newProject, setNewProject] = useState<string>('');
  const searchRef = useRef<TextInput>(null);
  const addRef = useRef<TextInput>(null);

  const reload = useCallback(async () => {
    const [t, p, r] = await Promise.all([listTasks(db), listProjects(db), getRunningSession(db)]);
    setTasks(t);
    setProjects(p);
    setRunning(r);
  }, [db]);

  useRemoteRefresh(reload);
  useFocusEffect(
    useCallback(() => {
      reload();
    }, [reload])
  );

  const projectById = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);
  const openProjects = projects.filter((p) => !p.is_closed);
  const workProjects = openProjects.filter((p) => p.kind !== 'personal');
  const personalProjects = openProjects.filter((p) => p.kind === 'personal');
  const isPersonal = (t: Task) => projectById.get(t.project_id)?.kind === 'personal';
  // Personal tasks are hidden unless looked up on purpose: "Personal", a personal project, or a search.
  const personalPicked = projectFilter === PERSONAL || projectById.get(projectFilter ?? '')?.kind === 'personal';
  const inScope = (t: Task, filter: string | null, searching: boolean) =>
    filter === PERSONAL ? isPersonal(t) : filter ? t.project_id === filter : searching || !isPersonal(t);
  const isOpen = (t: Task) => t.status !== 'done' && t.status !== 'cancelled';

  // Default project for quick add: the filtered project, else the first work one.
  useEffect(() => {
    if (projectFilter && projectFilter !== PERSONAL) setNewProject(projectFilter);
    else if (!newProject && (workProjects[0] ?? openProjects[0])) setNewProject((workProjects[0] ?? openProjects[0]).id);
  }, [projectFilter, openProjects.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return tasks.filter(
      (t) =>
        (view === 'active' ? isOpen(t) : t.status === view) &&
        inScope(t, projectFilter, !!q) &&
        (!q ||
          t.title.toLowerCase().includes(q) ||
          (t.description ?? '').toLowerCase().includes(q) ||
          (!!projectById.get(t.project_id) && projectMatchesSearch(projectById.get(t.project_id)!, q)))
    );
  }, [tasks, view, projectFilter, search, projectById]); // eslint-disable-line react-hooks/exhaustive-deps

  // Open views: grouped by when they're due, meetings in their own group.
  const grouped = useMemo(() => {
    if (view === 'done' || view === 'cancelled') return null;
    const groups = new Map<DueGroup | 'Meetings', { task: Task; due: string | null }[]>();
    for (const t of visible) {
      const due = dueOf(t);
      const key = t.task_type === 'meeting' ? 'Meetings' : dueGroup(due);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push({ task: t, due });
    }
    for (const list of groups.values()) list.sort((a, b) => (a.due ?? '9999').localeCompare(b.due ?? '9999'));
    return [...DUE_GROUPS, 'Meetings' as const]
      .filter((g) => groups.has(g))
      .map((g) => ({ name: g, items: groups.get(g)! }));
  }, [visible, view]);

  const flat = useMemo(() => {
    if (grouped) return grouped.flatMap((g) => (g.name === 'Meetings' && !showMeetings ? [] : g.items.map((i) => i.task)));
    return [...visible].sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  }, [grouped, visible, showMeetings]);

  // Keyboard: ↑/↓ move the selection, / jumps to search.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === '/') {
        e.preventDefault();
        searchRef.current?.focus();
        return;
      }
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      if (flat.length === 0) return;
      e.preventDefault();
      const i = flat.findIndex((t) => t.id === selectedId);
      const next = i === -1 ? 0 : Math.min(flat.length - 1, Math.max(0, i + (e.key === 'ArrowDown' ? 1 : -1)));
      setSelectedId(flat[next].id);
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [flat, selectedId]);

  async function toggleTimer(task: Task) {
    if (running?.task_id === task.id) await stopTimer(db, running.id);
    else await startTimer(db, task.id);
    reload();
  }

  async function complete(task: Task) {
    await completeTask(db, task);
    reload();
  }

  async function addTask() {
    const title = newTitle.trim();
    if (!title || !newProject) return;
    setNewTitle(''); // clear first so fast typing isn't lost
    const created = await createTask(db, { title, project_id: newProject });
    await reload();
    setSelectedId(created.id);
    addRef.current?.focus();
  }

  const countFor = (projectId: string | null) =>
    tasks.filter((t) => isOpen(t) && t.task_type !== 'meeting' && inScope(t, projectId, false)).length;

  const renderRow = (task: Task, due: string | null) => (
    <TaskRow
      key={task.id}
      task={task}
      due={due}
      project={projectById.get(task.project_id)}
      running={running}
      selected={task.id === selectedId}
      showProject={!projectFilter}
      compact={compact}
      onSelect={() => setSelectedId(task.id)}
      onToggleTimer={() => toggleTimer(task)}
      onComplete={() => complete(task)}
    />
  );

  return (
    <View style={s.root}>
      {showRail && (
        <ScrollView style={s.rail} contentContainerStyle={s.railContent}>
          <Text style={s.railLabel}>View</Text>
          {VIEWS.map((v) => (
            <RailItem key={v.key} label={v.label} active={view === v.key} onPress={() => setView(v.key)} s={s} />
          ))}
          <Text style={[s.railLabel, { marginTop: 18 }]}>Projects</Text>
          <RailItem label="All work" count={countFor(null)} active={!projectFilter} onPress={() => setProjectFilter(null)} s={s} />
          {workProjects.map((p) => (
            <RailItem
              key={p.id}
              label={p.name}
              color={p.color}
              count={countFor(p.id)}
              active={projectFilter === p.id}
              onPress={() => setProjectFilter(p.id)}
              s={s}
            />
          ))}
          {personalProjects.length > 0 && (
            <RailItem
              label="Personal"
              active={projectFilter === PERSONAL}
              onPress={() => setProjectFilter(PERSONAL)}
              s={s}
            />
          )}
          {/* Personal projects one by one, once personal is picked. */}
          {personalPicked &&
            personalProjects.map((p) => (
              <RailItem
                key={p.id}
                label={p.name}
                color={p.color}
                count={countFor(p.id)}
                active={projectFilter === p.id}
                onPress={() => setProjectFilter(p.id)}
                s={s}
              />
            ))}
        </ScrollView>
      )}

      <View style={s.listPane}>
        <View style={s.toolbar}>
          <TextInput
            ref={searchRef}
            style={s.search}
            value={search}
            onChangeText={setSearch}
            placeholder="Search tasks   /"
            placeholderTextColor={c.textMuted}
          />
          {!showRail && (
            <View style={s.compactFilters}>
              <Picker style={s.select} selectedValue={view} onValueChange={(v) => setView(v as View_)}>
                {VIEWS.map((v) => (
                  <Picker.Item key={v.key} label={v.label} value={v.key} />
                ))}
              </Picker>
              <Picker style={s.select} selectedValue={projectFilter ?? ''} onValueChange={(v) => setProjectFilter(v || null)}>
                <Picker.Item label="All work" value="" />
                {workProjects.map((p) => (
                  <Picker.Item key={p.id} label={p.name} value={p.id} />
                ))}
                {personalProjects.length > 0 && <Picker.Item label="Personal" value={PERSONAL} />}
                {personalProjects.map((p) => (
                  <Picker.Item key={p.id} label={`Personal · ${p.name}`} value={p.id} />
                ))}
              </Picker>
            </View>
          )}
        </View>

        <View style={s.addRow}>
          <Text style={s.addPlus}>＋</Text>
          <TextInput
            ref={addRef}
            style={s.addInput}
            value={newTitle}
            onChangeText={setNewTitle}
            onSubmitEditing={addTask}
            placeholder="Add a task and press Enter"
            placeholderTextColor={c.textMuted}
          />
          <Picker style={[s.select, { maxWidth: 160 }]} selectedValue={newProject} onValueChange={(v) => setNewProject(v)}>
            {openProjects.map((p) => (
              <Picker.Item key={p.id} label={p.name} value={p.id} />
            ))}
          </Picker>
        </View>

        <ScrollView style={{ flex: 1 }} contentContainerStyle={s.listContent}>
          {flat.length === 0 && !grouped?.some((g) => g.name === 'Meetings') && (
            <Text style={s.empty}>{search ? 'No tasks match.' : 'Nothing here.'}</Text>
          )}
          {grouped
            ? grouped.map((g) => (
                <View key={g.name} style={s.group}>
                  <Pressable
                    disabled={g.name !== 'Meetings'}
                    onPress={() => setShowMeetings((v) => !v)}
                    style={s.groupHeader}
                  >
                    <Text style={[s.groupTitle, g.name === 'Overdue' && { color: c.danger }]}>
                      {g.name === 'Meetings' ? (showMeetings ? '▾ ' : '▸ ') : ''}
                      {g.name}
                    </Text>
                    <Text style={s.groupCount}>{g.items.length}</Text>
                  </Pressable>
                  {(g.name !== 'Meetings' || showMeetings) && g.items.map(({ task, due }) => renderRow(task, due))}
                </View>
              ))
            : flat.map((t) => renderRow(t, dueOf(t)))}
        </ScrollView>
      </View>

      <View style={s.detailPane}>
        {selectedId ? (
          <TaskDetail key={selectedId} id={selectedId} embedded onChanged={reload} onDeleted={() => setSelectedId(null)} />
        ) : (
          <View style={s.detailEmpty}>
            <Text style={s.emptyTitle}>Select a task</Text>
            <Text style={s.hint}>↑ ↓ move · / search · N new task · Q quick add</Text>
            <Text style={s.hint}>✓ on a row marks it done · ▶ starts its timer</Text>
          </View>
        )}
      </View>
    </View>
  );
}

function RailItem(props: {
  label: string;
  active: boolean;
  onPress: () => void;
  color?: string;
  count?: number;
  s: ReturnType<typeof createStyles>;
}) {
  const { s } = props;
  return (
    <Pressable
      onPress={props.onPress}
      style={(st) => [s.railItem, (st as { hovered?: boolean }).hovered && s.railHover, props.active && s.railActive]}
    >
      {props.color ? <View style={[s.railDot, { backgroundColor: props.color }]} /> : null}
      <Text style={[s.railText, props.active && s.railTextActive]} numberOfLines={1}>
        {props.label}
      </Text>
      {props.count != null && props.count > 0 && <Text style={s.railCount}>{props.count}</Text>}
    </Pressable>
  );
}

function createStyles(c: ThemeColors) {
  return StyleSheet.create({
    root: { flex: 1, flexDirection: 'row', backgroundColor: c.background },
    rail: { flexGrow: 0, flexShrink: 0, width: 210, borderRightWidth: 1, borderRightColor: c.border },
    railContent: { padding: 12 },
    railLabel: {
      fontSize: 11,
      fontWeight: '600',
      color: c.textMuted,
      textTransform: 'uppercase',
      letterSpacing: 0.5,
      paddingHorizontal: 8,
      marginBottom: 4,
    },
    railItem: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 8, paddingVertical: 6, borderRadius: 6 },
    railHover: { backgroundColor: c.surface },
    railActive: { backgroundColor: c.surfaceAlt },
    railDot: { width: 8, height: 8, borderRadius: 4 },
    railText: { flex: 1, fontSize: 13, color: c.textSecondary },
    railTextActive: { color: c.text, fontWeight: '600' },
    railCount: { fontSize: 11, color: c.textMuted },
    listPane: {
      flexShrink: 1,
      flexBasis: 560,
      flexGrow: 1.4,
      minWidth: 420,
      maxWidth: 820,
      borderRightWidth: 1,
      borderRightColor: c.border,
    },
    toolbar: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 14, paddingTop: 12 },
    search: {
      flex: 1,
      borderWidth: 1,
      borderColor: c.border,
      borderRadius: 8,
      paddingHorizontal: 12,
      paddingVertical: 7,
      fontSize: 13,
      color: c.text,
    },
    compactFilters: { flexDirection: 'row', gap: 6 },
    select: {
      backgroundColor: c.background,
      color: c.text,
      borderWidth: 1,
      borderColor: c.border,
      borderRadius: 8,
      paddingHorizontal: 6,
      paddingVertical: 6,
      fontSize: 13,
    },
    addRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      marginHorizontal: 14,
      marginTop: 10,
      paddingHorizontal: 10,
      paddingVertical: 4,
      borderRadius: 8,
      backgroundColor: c.surface,
    },
    addPlus: { fontSize: 16, color: c.textMuted },
    addInput: { flex: 1, fontSize: 14, color: c.text, paddingVertical: 6 },
    listContent: { paddingHorizontal: 8, paddingTop: 6, paddingBottom: 40 },
    group: { marginTop: 10 },
    groupHeader: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, paddingVertical: 4 },
    groupTitle: { fontSize: 12, fontWeight: '700', color: c.textSecondary, textTransform: 'uppercase', letterSpacing: 0.4 },
    groupCount: { fontSize: 12, color: c.textMuted },
    empty: { textAlign: 'center', color: c.textMuted, marginTop: 40 },
    detailPane: { flexGrow: 1, flexShrink: 1, flexBasis: 480, minWidth: 380, backgroundColor: c.background },
    detailEmpty: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 8 },
    emptyTitle: { fontSize: 15, fontWeight: '600', color: c.textSecondary },
    hint: { fontSize: 12, color: c.textMuted },
  });
}
