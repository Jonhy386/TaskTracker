// Project plans: for each project where João is the project manager
// ("I'm managing a project here"), its next action and its macro plan (phases
// with target dates, linked tasks, deadline risk). Other work projects are
// listed below with the switch to turn it on. Same data as the connector's
// get_project_plan / create_phase / update_phase / set_next_action.
import DateTimePicker from '../components/DateTimePickerCompat';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { showAlert } from '../lib/alert';
import { isMeeting, isRepeatingTask } from '../lib/meetings';
import {
  NEXT_ACTION_PROBLEM_TEXT,
  createPhase,
  deletePhase,
  isManaged,
  loadPhases,
  nextActionCandidates,
  nextActionProblem,
  phaseStatuses,
  riskText,
  updatePhase,
  type PhaseStatus,
  type ProjectPhase,
} from '../lib/projectPlan';
import { listProjects, listTasks, updateProject, updateTask } from '../lib/queries';
import { RiskBadge } from '../components/RiskBadge';
import { useRemoteRefresh } from '../lib/remoteChanges';
import { useThemeColors, type ThemeColors } from '../lib/theme';
import type { Project, Task } from '../lib/types';
import { useSession } from '../lib/useSession';
import { fromDateKey, toDateKey, type WorkSettings } from '../lib/workCalendar';
import { getCachedWorkSettings, loadWorkSettings } from '../lib/workSettings';

const isOpen = (t: Task) => t.status === 'not_started' || t.status === 'in_progress';
const dmy = (k: string) => `${k.slice(8, 10)}/${k.slice(5, 7)}/${k.slice(0, 4)}`;

export default function ProjectPlansScreen() {
  const db = useSQLiteContext();
  const router = useRouter();
  const c = useThemeColors();
  const styles = useMemo(() => createStyles(c), [c]);
  const { session } = useSession();
  const userId = session?.user.id;
  const params = useLocalSearchParams<{ project?: string }>();

  const [loading, setLoading] = useState(true);
  const [projects, setProjects] = useState<Project[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [phases, setPhases] = useState<ProjectPhase[]>([]);
  const [settings, setSettings] = useState<WorkSettings>(getCachedWorkSettings());
  const [openPhase, setOpenPhase] = useState<string | null>(null);
  const [adding, setAdding] = useState<string | null>(null); // project id
  const [pickingNext, setPickingNext] = useState<string | null>(params.project ?? null);

  const reload = useCallback(async () => {
    if (!userId) return;
    const [p, t, ph, s] = await Promise.all([listProjects(db), listTasks(db), loadPhases(userId), loadWorkSettings(userId)]);
    setProjects(p);
    setTasks(t);
    setPhases(ph);
    setSettings(s);
    setLoading(false);
  }, [db, userId]);

  useRemoteRefresh(reload);
  useFocusEffect(
    useCallback(() => {
      reload();
    }, [reload])
  );

  const tasksById = useMemo(() => new Map(tasks.map((t) => [t.id, t])), [tasks]);
  const statuses = useMemo(() => phaseStatuses({ phases, tasks, projects, settings }), [phases, tasks, projects, settings]);
  const work = projects.filter((p) => p.kind === 'work' && !p.is_closed);
  const managed = work.filter(isManaged);
  const others = work.filter((p) => !isManaged(p));

  async function run(fn: () => Promise<unknown>) {
    try {
      await fn();
    } catch (err) {
      showAlert('Could not save', err instanceof Error ? err.message : String(err));
    }
    reload();
  }

  function toggleManaged(p: Project) {
    if (isManaged(p)) {
      showAlert(
        `Stop managing ${p.name}?`,
        "Its phases and next action are kept but hidden, and it won't be flagged in the Friday review. Turn it back on any time.",
        [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Turn off', onPress: () => run(() => updateProject(db, p.id, { managed: 0 })) },
        ]
      );
      return;
    }
    run(() => updateProject(db, p.id, { managed: 1 }));
  }

  function removePhase(ph: ProjectPhase) {
    const linked = tasks.filter((t) => t.phase_id === ph.id);
    showAlert(`Delete phase "${ph.name}"?`, linked.length ? `${linked.length} task(s) keep existing, just without a phase.` : undefined, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () =>
          run(async () => {
            for (const t of linked) await updateTask(db, t.id, { phase_id: null });
            await deletePhase(userId!, ph.id);
          }),
      },
    ]);
  }

  if (loading) {
    return (
      <View style={[styles.container, { alignItems: 'center', justifyContent: 'center' }]}>
        <ActivityIndicator />
      </View>
    );
  }

  function renderPhase(ph: ProjectPhase, project: Project) {
    const s = statuses.get(ph.id) as PhaseStatus;
    const expanded = openPhase === ph.id;
    const linked = tasks.filter((t) => t.phase_id === ph.id && t.status !== 'cancelled' && !isMeeting(t));
    return (
      <View key={ph.id} style={styles.phase}>
        <Pressable onPress={() => setOpenPhase(expanded ? null : ph.id)}>
          <View style={styles.phaseHead}>
            <Text style={[styles.phaseName, ph.done && styles.doneText]} numberOfLines={2}>
              {ph.name}
            </Text>
            <Text style={styles.meta}>{dmy(ph.target_date)}</Text>
          </View>
          <View style={styles.metaRow}>
            <RiskBadge level={s.level} styles={styles} />
            <Text style={[styles.meta, { flex: 1 }]}>{riskText(s)}</Text>
          </View>
        </Pressable>
        {expanded && (
          <PhaseEditor
            phase={ph}
            project={project}
            linked={linked}
            candidates={tasks.filter((t) => t.project_id === project.id && isOpen(t) && !isMeeting(t) && !isRepeatingTask(t) && t.phase_id !== ph.id)}
            phasesById={new Map(phases.map((x) => [x.id, x]))}
            styles={styles}
            c={c}
            onOpenTask={(id) => router.push(`/task/${id}`)}
            onSave={(fields) => run(() => updatePhase(userId!, ph.id, fields))}
            onLink={(taskId, link) => run(() => updateTask(db, taskId, { phase_id: link ? ph.id : null }))}
            onDelete={() => removePhase(ph)}
          />
        )}
      </View>
    );
  }

  function renderNextAction(p: Project) {
    const problem = nextActionProblem(p, tasksById);
    const t = p.next_action_task_id ? tasksById.get(p.next_action_task_id) : undefined;
    const picking = pickingNext === p.id;
    const candidates = nextActionCandidates(p, tasks).filter((x) => x.id !== p.next_action_task_id);
    return (
      <View style={styles.nextBox}>
        <Text style={styles.fieldLabel}>Next action</Text>
        {t && problem !== 'missing' ? (
          <Pressable onPress={() => router.push(`/task/${t.id}`)}>
            <Text style={[styles.taskTitle, !isOpen(t) && styles.doneText]}>→ {t.title}</Text>
          </Pressable>
        ) : null}
        {problem && <Text style={styles.warn}>⚠ {p.name} {NEXT_ACTION_PROBLEM_TEXT[problem]}.</Text>}
        {picking ? (
          <View style={{ marginTop: 6 }}>
            {candidates.map((x) => (
              <Pressable
                key={x.id}
                style={styles.linkedRow}
                onPress={() => {
                  setPickingNext(null);
                  run(() => updateProject(db, p.id, { next_action_task_id: x.id }));
                }}
              >
                <Text style={styles.compareTitle} numberOfLines={1}>
                  {x.title}
                  {x.waiting_on ? ` · waiting on ${x.waiting_on}` : ''}
                </Text>
              </Pressable>
            ))}
            {candidates.length === 0 && <Text style={styles.meta}>No other open tasks in {p.name}.</Text>}
            <View style={styles.chips}>
              <Pressable style={styles.chip} onPress={() => router.push({ pathname: '/new-task', params: { prefillProjectId: p.id, nextAction: '1' } })}>
                <Text style={styles.chipText}>+ New task</Text>
              </Pressable>
              <Pressable style={styles.chip} onPress={() => setPickingNext(null)}>
                <Text style={styles.chipText}>Close</Text>
              </Pressable>
            </View>
          </View>
        ) : (
          <Pressable hitSlop={6} onPress={() => setPickingNext(p.id)} style={{ marginTop: 4 }}>
            <Text style={styles.link}>{t && problem !== 'missing' ? 'Change' : 'Pick the next action'}</Text>
          </Pressable>
        )}
      </View>
    );
  }

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      <Text style={styles.helper}>
        For clients where you're the project manager and there's a project to manage. Each one gets a next action and a
        macro plan: phases with target dates, in any order. A phase is at risk when the hours left on its tasks don't fit
        in your work time before its date (meetings and the daily buffer taken off).
      </Text>

      {managed.length === 0 && <Text style={styles.empty}>You're not managing any project yet. Turn one on below.</Text>}

      {managed.map((p) => {
        const list = phases.filter((ph) => ph.project_id === p.id);
        return (
          <View key={p.id} style={styles.card}>
            <View style={styles.cardHead}>
              <View style={[styles.dot, { backgroundColor: p.color }]} />
              <Text style={styles.projectName}>{p.name}</Text>
              <Pressable hitSlop={8} onPress={() => toggleManaged(p)}>
                <Text style={styles.meta}>Managing ✓</Text>
              </Pressable>
            </View>
            {renderNextAction(p)}
            <Text style={styles.fieldLabel}>Phases</Text>
            {list.length === 0 && <Text style={styles.meta}>No phases yet.</Text>}
            {list.map((ph) => renderPhase(ph, p))}
            {adding === p.id ? (
              <NewPhase
                styles={styles}
                c={c}
                onCancel={() => setAdding(null)}
                onSave={(name, date) => {
                  setAdding(null);
                  run(() => createPhase(userId!, { project_id: p.id, name, target_date: date }));
                }}
              />
            ) : (
              <Pressable hitSlop={6} onPress={() => setAdding(p.id)} style={{ marginTop: 8 }}>
                <Text style={styles.link}>+ Add phase</Text>
              </Pressable>
            )}
          </View>
        );
      })}

      {others.length > 0 && (
        <>
          <Text style={styles.step}>Other work projects</Text>
          <Text style={styles.helper}>Turn on "I'm managing a project here" when there's a project to manage, not only support and meetings.</Text>
          {others.map((p) => (
            <View key={p.id} style={styles.otherRow}>
              <View style={[styles.dot, { backgroundColor: p.color }]} />
              <Text style={[styles.compareTitle]}>{p.name}</Text>
              <Pressable style={styles.chip} onPress={() => toggleManaged(p)}>
                <Text style={styles.chipText}>I'm managing a project here</Text>
              </Pressable>
            </View>
          ))}
        </>
      )}
    </ScrollView>
  );
}

type Styles = ReturnType<typeof createStyles>;

function DateField({ value, onChange }: { value: string; onChange: (key: string) => void }) {
  return (
    <DateTimePicker
      value={fromDateKey(value)}
      mode="date"
      display={Platform.OS === 'ios' ? 'compact' : 'default'}
      onChange={(_e, selected) => {
        if (selected) onChange(toDateKey(selected));
      }}
    />
  );
}

function NewPhase(props: { styles: Styles; c: ThemeColors; onSave: (name: string, date: string) => void; onCancel: () => void }) {
  const { styles, c } = props;
  const [name, setName] = useState('');
  const [date, setDate] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() + 28);
    return toDateKey(d);
  });
  return (
    <View style={styles.editor}>
      <TextInput
        style={styles.input}
        value={name}
        onChangeText={setName}
        placeholder="Phase, e.g. Go-live"
        placeholderTextColor={c.textMuted}
        autoFocus
      />
      <Text style={styles.fieldLabel}>Target date</Text>
      <DateField value={date} onChange={setDate} />
      <View style={[styles.chips, { marginTop: 12 }]}>
        <Pressable style={styles.primaryBtnSmall} disabled={!name.trim()} onPress={() => props.onSave(name.trim(), date)}>
          <Text style={styles.primaryText}>Add</Text>
        </Pressable>
        <Pressable style={styles.chip} onPress={props.onCancel}>
          <Text style={styles.chipText}>Cancel</Text>
        </Pressable>
      </View>
    </View>
  );
}

function PhaseEditor(props: {
  phase: ProjectPhase;
  project: Project;
  linked: Task[];
  candidates: Task[];
  phasesById: Map<string, ProjectPhase>;
  styles: Styles;
  c: ThemeColors;
  onOpenTask: (id: string) => void;
  onSave: (fields: Partial<Pick<ProjectPhase, 'name' | 'target_date' | 'done'>>) => void;
  onLink: (taskId: string, link: boolean) => void;
  onDelete: () => void;
}) {
  const { phase, linked, candidates, styles, c } = props;
  const [name, setName] = useState(phase.name);
  const [picking, setPicking] = useState(false);
  const [search, setSearch] = useState('');
  const q = search.trim().toLowerCase();
  const shown = candidates.filter((t) => !q || t.title.toLowerCase().includes(q)).slice(0, 30);

  return (
    <View style={styles.editor}>
      <TextInput
        style={styles.input}
        value={name}
        onChangeText={setName}
        onBlur={() => name.trim() && name.trim() !== phase.name && props.onSave({ name: name.trim() })}
        onSubmitEditing={() => name.trim() && name.trim() !== phase.name && props.onSave({ name: name.trim() })}
        placeholderTextColor={c.textMuted}
      />
      <Text style={styles.fieldLabel}>Target date</Text>
      <DateField value={phase.target_date} onChange={(d) => d !== phase.target_date && props.onSave({ target_date: d })} />

      <Text style={styles.fieldLabel}>Tasks in this phase</Text>
      {linked.length === 0 && <Text style={styles.meta}>None yet.</Text>}
      {linked.map((t) => (
        <View key={t.id} style={styles.linkedRow}>
          <Pressable style={{ flex: 1 }} onPress={() => props.onOpenTask(t.id)}>
            <Text style={[styles.compareTitle, t.status === 'done' && styles.doneText]} numberOfLines={1}>
              {t.status === 'done' ? '✓ ' : ''}
              {t.title}
              {t.estimate_hours == null && isOpen(t) ? ' · no estimate' : ''}
            </Text>
          </Pressable>
          <Pressable hitSlop={8} onPress={() => props.onLink(t.id, false)}>
            <Text style={[styles.link, { color: c.danger }]}>✕</Text>
          </Pressable>
        </View>
      ))}
      {picking ? (
        <View style={{ marginTop: 6 }}>
          <TextInput style={styles.input} value={search} onChangeText={setSearch} placeholder="Search open tasks" placeholderTextColor={c.textMuted} />
          {shown.map((t) => (
            <Pressable key={t.id} style={styles.linkedRow} onPress={() => props.onLink(t.id, true)}>
              <Text style={styles.compareTitle} numberOfLines={1}>
                + {t.title}
                {t.phase_id && props.phasesById.get(t.phase_id) ? ` (now in ${props.phasesById.get(t.phase_id)!.name})` : ''}
              </Text>
            </Pressable>
          ))}
          {shown.length === 0 && <Text style={styles.meta}>No open tasks match.</Text>}
          <Pressable hitSlop={6} onPress={() => setPicking(false)} style={{ marginTop: 6 }}>
            <Text style={styles.link}>Done linking</Text>
          </Pressable>
        </View>
      ) : (
        <Pressable hitSlop={6} onPress={() => setPicking(true)} style={{ marginTop: 6 }}>
          <Text style={styles.link}>+ Link tasks</Text>
        </Pressable>
      )}

      <View style={[styles.chips, { marginTop: 12 }]}>
        <Pressable style={[styles.chip, phase.done && styles.chipOn]} onPress={() => props.onSave({ done: !phase.done })}>
          <Text style={[styles.chipText, phase.done && styles.chipOnText]}>{phase.done ? '✓ Phase done' : 'Mark phase done'}</Text>
        </Pressable>
        <Pressable style={styles.chip} onPress={props.onDelete}>
          <Text style={[styles.chipText, { color: c.danger }]}>Delete</Text>
        </Pressable>
      </View>
    </View>
  );
}

function createStyles(c: ThemeColors) {
  return StyleSheet.create({
    container: { flex: 1, backgroundColor: c.background },
    content: { padding: 16, paddingBottom: 64, width: '100%', maxWidth: 720, alignSelf: 'center' },
    helper: { fontSize: 13, color: c.textSecondary, marginBottom: 10, lineHeight: 18 },
    empty: { fontSize: 14, color: c.textMuted, marginVertical: 8 },
    step: { fontSize: 17, fontWeight: '700', color: c.text, marginTop: 24, marginBottom: 4 },
    card: { padding: 12, marginBottom: 14, borderRadius: 12, backgroundColor: c.surface, borderWidth: 1, borderColor: c.border },
    cardHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    projectName: { flex: 1, fontSize: 17, fontWeight: '700', color: c.text },
    nextBox: { marginTop: 4 },
    warn: { fontSize: 13, color: c.danger, marginTop: 4, fontWeight: '500' },
    taskTitle: { fontSize: 15, color: c.text, marginTop: 2 },
    phase: { paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: c.border },
    phaseHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
    phaseName: { flex: 1, fontSize: 15, fontWeight: '600', color: c.text },
    doneText: { color: c.textMuted, textDecorationLine: 'line-through' },
    metaRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 3 },
    dot: { width: 10, height: 10, borderRadius: 5 },
    meta: { fontSize: 12, color: c.textMuted },
    badge: { borderRadius: 8, paddingHorizontal: 6, paddingVertical: 2 },
    badgeText: { fontSize: 11, fontWeight: '600', color: c.text },
    chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 },
    chip: { borderWidth: 1, borderColor: c.border, borderRadius: 14, paddingHorizontal: 10, paddingVertical: 5 },
    chipOn: { backgroundColor: c.accent, borderColor: c.accent },
    chipText: { fontSize: 13, color: c.text },
    chipOnText: { color: '#ffffff', fontWeight: '600' },
    link: { fontSize: 13, color: c.link, fontWeight: '500' },
    input: { fontSize: 15, paddingHorizontal: 10, paddingVertical: 7, borderRadius: 8, borderWidth: 1, borderColor: c.border, color: c.text },
    fieldLabel: { fontSize: 12, fontWeight: '600', color: c.textSecondary, marginTop: 12, marginBottom: 2 },
    editor: { padding: 12, marginVertical: 8, borderRadius: 10, backgroundColor: c.background, borderWidth: 1, borderColor: c.border },
    linkedRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 5 },
    compareTitle: { flex: 1, fontSize: 14, color: c.text },
    otherRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: c.border },
    primaryBtnSmall: { backgroundColor: c.accent, borderRadius: 14, paddingHorizontal: 14, paddingVertical: 6 },
    primaryText: { color: c.accentText, fontWeight: '700', fontSize: 14 },
  });
}
