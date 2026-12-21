// Project plans: one managed project at a time ("I'm managing a project here").
// Pick the project in the pills at the top, then see only that project: its
// status at a glance, next action, a timeline of its phases (target dates) and
// one card per phase with progress, deadline risk and its tasks. Same data as
// the connector's get_project_plan / create_phase / update_phase / set_next_action.
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { ActivityIndicator, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { showAlert } from '../lib/alert';
import { isMeeting, isRepeatingTask } from '../lib/meetings';
import {
  createPhase,
  deletePhase,
  isManaged,
  isPmPhase,
  loadPhases,
  nextActionCandidates,
  nextActionProblem,
  phaseStatuses,
  phaseWeights,
  projectProgress,
  updatePhase,
  type PhaseRiskLevel,
  type PhaseStatus,
  type ProjectPhase,
} from '../lib/projectPlan';
import { isoWeek } from '../lib/planEmail';
import { PhasePicker, phasePath } from '../components/PhasePicker';
import { createTask, listOthersTasks, listProjects, listTasks, updateProject, updateTask, waitsForIds } from '../lib/queries';
import { AssigneeChip, OthersSection } from '../components/OthersTasks';
import { useRemoteRefresh } from '../lib/remoteChanges';
import { useThemeColors, type ThemeColors } from '../lib/theme';
import type { Project, Task } from '../lib/types';
import { useSession } from '../lib/useSession';
import { fromDateKey, toDateKey, type WorkSettings } from '../lib/workCalendar';
import { getCachedWorkSettings, loadWorkSettings } from '../lib/workSettings';
import { currentEstimate } from '../lib/estimate';

const isOpen = (t: Task) => t.status === 'not_started' || t.status === 'in_progress';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** Task due date, small: '23 Dec' (same style as everywhere). */
const dueLabel = (k: string) => `${Number(k.slice(8, 10))} ${MONTHS[Number(k.slice(5, 7)) - 1]}`;
const shortDate = (k: string) => `${Number(k.slice(8, 10))} ${MONTHS[Number(k.slice(5, 7)) - 1]}`;
const fmtH = (h: number) => `${Math.round(h * 10) / 10}h`;

// Phases are planned by week, not by day: the target date stored is the
// Friday of the chosen week (end of the work week).
function addDaysKey(key: string, n: number) {
  const d = fromDateKey(key);
  d.setDate(d.getDate() + n);
  return toDateKey(d);
}
function fridayOf(key: string) {
  const d = fromDateKey(key);
  const isoDay = d.getDay() === 0 ? 7 : d.getDay();
  return addDaysKey(key, 5 - isoDay);
}
const weekName = (key: string) => `Week ${isoWeek(key)}`;
function weekRange(key: string) {
  const mon = addDaysKey(fridayOf(key), -4);
  const fri = fridayOf(key);
  return mon.slice(5, 7) === fri.slice(5, 7) ? `${Number(mon.slice(8, 10))}–${shortDate(fri)}` : `${shortDate(mon)} – ${shortDate(fri)}`;
}

function daysBetween(fromKey: string, toKey: string) {
  return Math.round((fromDateKey(toKey).getTime() - fromDateKey(fromKey).getTime()) / 86_400_000);
}
function whenText(today: string, key: string) {
  const d = daysBetween(today, key);
  if (d === 0) return 'today';
  if (d === 1) return 'tomorrow';
  if (d === -1) return '1 day late';
  return d > 0 ? `in ${d} days` : `${-d} days late`;
}

// Status colours and short labels (the long explanation lives in lib/projectPlan riskText).
const LEVEL: Record<PhaseRiskLevel, { label: string; color: string }> = {
  ok: { label: 'On track', color: '#059669' },
  tight: { label: 'Tight', color: '#D97706' },
  at_risk: { label: 'At risk', color: '#DC2626' },
  overdue: { label: 'Late', color: '#DC2626' },
  no_tasks: { label: 'No tasks', color: '#64748B' },
  done: { label: 'Done', color: '#059669' },
};
const SEVERITY: PhaseRiskLevel[] = ['overdue', 'at_risk', 'tight', 'ok', 'no_tasks', 'done'];

// The selected project is remembered between visits (web: localStorage).
const SELECTED_KEY = 'project_plans_selected';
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
  const [selectedId, setSelectedId] = useState<string | null>(params.project ?? readSelected());
  const [choosingProject, setChoosingProject] = useState(false);
  const [openIds, setOpenIds] = useState<Set<string>>(new Set());
  const toggleOpen = (id: string) =>
    setOpenIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const [addingPhase, setAddingPhase] = useState(false);
  const [pickingNext, setPickingNext] = useState(!!params.project);

  // Someone else's tasks (reminders only): kept out of phases and risk, own section at the bottom.
  const [othersTasks, setOthersTasks] = useState<Task[]>([]);
  const reload = useCallback(async () => {
    if (!userId) return;
    const [p, t, ph, s, o] = await Promise.all([
      listProjects(db),
      listTasks(db),
      loadPhases(userId),
      loadWorkSettings(userId),
      listOthersTasks(db),
    ]);
    setProjects(p);
    setTasks(t);
    setOthersTasks(o);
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

  const today = toDateKey(new Date());
  const tasksById = useMemo(() => new Map(tasks.map((t) => [t.id, t])), [tasks]);
  const statuses = useMemo(() => phaseStatuses({ phases, tasks, projects, settings }), [phases, tasks, projects, settings]);
  const work = projects.filter((p) => p.kind === 'work' && !p.is_closed);
  const managed = work.filter(isManaged);
  const others = work.filter((p) => !isManaged(p));
  const project = managed.find((p) => p.id === selectedId) ?? managed[0];

  useEffect(() => {
    if (project && project.id !== selectedId) setSelectedId(project.id);
  }, [project, selectedId]);

  function select(id: string) {
    setSelectedId(id);
    writeSelected(id);
    setOpenIds(new Set());
    setAddingPhase(false);
    setPickingNext(false);
    setChoosingProject(false);
  }

  async function run(fn: () => Promise<unknown>) {
    try {
      await fn();
    } catch (err) {
      showAlert('Could not save', err instanceof Error ? err.message : String(err));
    }
    reload();
  }

  function startManaging(p: Project) {
    select(p.id);
    run(() => updateProject(db, p.id, { managed: 1 }));
  }

  function stopManaging(p: Project) {
    showAlert(`Stop managing ${p.name}?`, 'Its plan is kept. Turn it back on any time.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Stop', onPress: () => run(() => updateProject(db, p.id, { managed: 0 })) },
    ]);
  }

  function removePhase(ph: ProjectPhase) {
    const linked = tasks.filter((t) => t.phase_id === ph.id);
    const subs = phases.filter((x) => x.parent_id === ph.id);
    const moveUp = linked.length || subs.length ? (ph.parent_id ? 'What was inside moves up one level.' : 'Its tasks stay, just without a phase.') : undefined;
    showAlert(`Delete "${ph.name}"?`, moveUp, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () =>
          run(async () => {
            for (const t of linked) await updateTask(db, t.id, { phase_id: ph.parent_id ?? null });
            for (const x of subs) await updatePhase(userId!, x.id, { parent_id: ph.parent_id ?? null });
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

  // ---------- nothing managed yet: just pick a project ----------
  if (!project) {
    return (
      <ScrollView style={styles.container} contentContainerStyle={styles.content}>
        <Text style={styles.bigTitle}>Pick a project to plan</Text>
        <View style={{ marginTop: 12, gap: 8 }}>
          {others.map((p) => (
            <Pressable key={p.id} style={styles.pickRow} onPress={() => startManaging(p)}>
              <View style={[styles.dot, { backgroundColor: p.color }]} />
              <Text style={styles.pickName}>{p.name}</Text>
              <Text style={styles.chevron}>›</Text>
            </Pressable>
          ))}
          {others.length === 0 && <Text style={styles.meta}>No open work projects.</Text>}
        </View>
      </ScrollView>
    );
  }

  // ---------- one project ----------
  const allProjectPhases = phases.filter((ph) => ph.project_id === project.id);
  // Top-level phases drive the summary, timeline and %; sub-phases show inside their parent.
  const projectPhases = allProjectPhases.filter((ph) => !ph.parent_id || !allProjectPhases.some((x) => x.id === ph.parent_id));
  const projectStatuses = projectPhases.map((ph) => statuses.get(ph.id)).filter(Boolean) as PhaseStatus[];
  const childrenOf = (id: string) => allProjectPhases.filter((x) => x.parent_id === id).map((x) => statuses.get(x.id)).filter(Boolean) as PhaseStatus[];
  const openStatuses = projectStatuses.filter((s) => !s.phase.done);
  const worst = SEVERITY.find((lv) => projectStatuses.some((s) => s.level === lv));
  const nextPhase = [...openStatuses].sort((a, b) => a.phase.target_date.localeCompare(b.phase.target_date))[0];
  const doneTasks = projectStatuses.reduce((n, s) => n + s.done, 0);
  const totalTasks = projectStatuses.reduce((n, s) => n + s.total, 0);
  const hoursLeft = openStatuses.reduce((n, s) => n + s.remaining, 0);
  const progress = projectProgress(projectPhases);
  const weights = phaseWeights(projectPhases);

  // One phase card, with its sub-phases nested inside (any depth).
  // Mine and someone else's, for "waits for" labels and lock state.
  const allById = new Map([...tasks, ...othersTasks].map((t) => [t.id, t]));
  function renderPhase(s: PhaseStatus, depth: number): ReactNode {
    const id = s.phase.id;
    const subs = childrenOf(id);
    return (
      <PhaseCard
        key={id}
        s={s}
        depth={depth}
        parentDate={s.phase.parent_id ? phases.find((x) => x.id === s.phase.parent_id)?.target_date : undefined}
        subs={subs}
        weight={weights.get(id) ?? 0}
        today={today}
        expanded={openIds.has(id)}
        onToggle={() => toggleOpen(id)}
        linked={tasks
          .filter((t) => t.phase_id === id && t.status !== 'cancelled' && !isMeeting(t))
          .sort((a, b) => Number(!isOpen(a)) - Number(!isOpen(b)))}
        candidates={tasks.filter((t) => t.project_id === project!.id && isOpen(t) && !isMeeting(t) && !isRepeatingTask(t) && t.phase_id !== id)}
        others={othersTasks.filter((t) => t.phase_id === id)}
        taskById={allById}
        onSetWaits={(taskId, ids) => run(() => updateTask(db, taskId, { waits_for: ids.length ? ids.join(',') : null }))}
        styles={styles}
        c={c}
        onOpenTask={(tid) => router.push(`/task/${tid}`)}
        onNewTask={() => router.push({ pathname: '/new-task', params: { prefillProjectId: project!.id, phaseId: id } })}
        onSave={(fields) => run(() => updatePhase(userId!, id, fields))}
        onLink={(taskId, link) => run(() => updateTask(db, taskId, { phase_id: link ? id : null }))}
        onToggleTask={(t) => run(() => updateTask(db, t.id, { status: isOpen(t) ? 'done' : 'not_started' }))}
        onDelete={() => removePhase(s.phase)}
        onAddSub={(name, date) => {
          setOpenIds((prev) => new Set(prev).add(id));
          run(() => createPhase(userId!, { project_id: project!.id, parent_id: id, name, target_date: date }));
        }}
      >
        {subs.map((x) => renderPhase(x, depth + 1))}
      </PhaseCard>
    );
  }

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      {/* project switcher */}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.pills}>
        {managed.map((p) => {
          const on = p.id === project.id;
          return (
            <Pressable key={p.id} onPress={() => select(p.id)} style={[styles.pill, on && { backgroundColor: p.color, borderColor: p.color }]}>
              {!on && <View style={[styles.dot, { backgroundColor: p.color }]} />}
              <Text style={[styles.pillText, on && styles.pillTextOn]}>{p.name}</Text>
            </Pressable>
          );
        })}
        {others.length > 0 && (
          <Pressable onPress={() => setChoosingProject(!choosingProject)} style={styles.pill} accessibilityLabel="Plan another project">
            <Text style={styles.pillText}>{choosingProject ? '✕' : '＋'}</Text>
          </Pressable>
        )}
      </ScrollView>
      {choosingProject && (
        <View style={styles.dropdown}>
          {others.map((p) => (
            <Pressable key={p.id} style={styles.pickRow} onPress={() => startManaging(p)}>
              <View style={[styles.dot, { backgroundColor: p.color }]} />
              <Text style={styles.pickName}>{p.name}</Text>
              <Text style={styles.chevron}>＋</Text>
            </Pressable>
          ))}
        </View>
      )}

      {/* project % done: typed in per phase, client's view is the one that counts */}
      {projectPhases.length > 0 && (
        <View style={styles.hero}>
          <View style={styles.heroTop}>
            <Text style={styles.heroPct}>{pctText(progress.client)}</Text>
            <Text style={styles.heroLabel}>done · client</Text>
            <View style={{ flex: 1 }} />
            <Text style={styles.heroMine}>You {pctText(progress.mine)}</Text>
          </View>
          <DualBar styles={styles} client={progress.client} mine={progress.mine} color={project.color} big />
          {Math.abs(progress.weightTotal - 100) > 0.5 && <Text style={styles.warnSmall}>Phase weights add up to {pctText(progress.weightTotal)}</Text>}
        </View>
      )}

      {/* at a glance */}
      <View style={styles.tiles}>
        <Tile styles={styles} label="Status" value={worst ? LEVEL[worst].label : '—'} color={worst ? LEVEL[worst].color : c.textMuted} />
        <Tile
          styles={styles}
          label="Next due"
          value={nextPhase ? weekName(nextPhase.phase.target_date) : '—'}
          sub={nextPhase ? whenText(today, nextPhase.phase.target_date) : undefined}
        />
        <Tile styles={styles} label="Tasks" value={totalTasks ? `${doneTasks}/${totalTasks}` : '—'} sub={hoursLeft ? `${fmtH(hoursLeft)} left` : undefined}>
          {totalTasks > 0 && <Bar styles={styles} pct={doneTasks / totalTasks} color={c.text} />}
        </Tile>
      </View>

      {/* next action */}
      <NextAction
        project={project}
        tasks={tasks}
        tasksById={tasksById}
        picking={pickingNext}
        setPicking={setPickingNext}
        styles={styles}
        onOpen={(id) => router.push(`/task/${id}`)}
        onPick={(id) => {
          setPickingNext(false);
          run(() => updateProject(db, project.id, { next_action_task_id: id }));
        }}
        onNew={() => router.push({ pathname: '/new-task', params: { prefillProjectId: project.id, nextAction: '1' } })}
      />

      {/* day-to-day: add a task straight into a phase › site, and sort tasks without a phase */}
      {allProjectPhases.length > 0 && (
        <QuickAdd
          phases={allProjectPhases}
          styles={styles}
          c={c}
          onAdd={(title, phaseId) =>
            run(async () => {
              const t = await createTask(db, { title, project_id: project!.id });
              if (phaseId) await updateTask(db, t.id, { phase_id: phaseId });
            })
          }
        />
      )}
      {allProjectPhases.length > 0 && (
        <ToSort
          tasks={tasks.filter(
            (t) =>
              t.project_id === project!.id &&
              isOpen(t) &&
              !isMeeting(t) &&
              !isRepeatingTask(t) &&
              (!t.phase_id || !allProjectPhases.some((ph) => ph.id === t.phase_id))
          )}
          phases={allProjectPhases}
          styles={styles}
          onOpen={(id) => router.push(`/task/${id}`)}
          onPick={(taskId, phaseId) => run(() => updateTask(db, taskId, { phase_id: phaseId }))}
        />
      )}

      {/* timeline */}
      {projectPhases.length > 0 && <Timeline statuses={projectStatuses} today={today} styles={styles} c={c} />}

      {/* phases */}
      <View style={styles.sectionHead}>
        <Text style={styles.section}>Phases</Text>
        {!addingPhase && (
          <Pressable hitSlop={8} onPress={() => setAddingPhase(true)}>
            <Text style={styles.link}>＋ Phase</Text>
          </Pressable>
        )}
      </View>
      {addingPhase && (
        <NewPhase
          styles={styles}
          c={c}
          onCancel={() => setAddingPhase(false)}
          onSave={(name, date) => {
            setAddingPhase(false);
            run(() => createPhase(userId!, { project_id: project.id, name, target_date: date }));
          }}
        />
      )}
      {projectPhases.length === 0 && !addingPhase && (
        <Pressable style={styles.emptyCard} onPress={() => setAddingPhase(true)}>
          <Text style={styles.emptyIcon}>🗓️</Text>
          <Text style={styles.emptyText}>Add the first phase</Text>
        </Pressable>
      )}
      {projectStatuses.map((s) => renderPhase(s, 0))}

      <OthersSection
        tasks={othersTasks.filter((t) => t.project_id === project.id)}
        projects={new Map(projects.map((p) => [p.id, p]))}
        showProject={false}
        onChange={reload}
        style={{ marginTop: 16 }}
      />

      <Pressable hitSlop={8} onPress={() => stopManaging(project)} style={{ marginTop: 32, alignSelf: 'center' }}>
        <Text style={styles.meta}>Stop managing {project.name}</Text>
      </Pressable>
    </ScrollView>
  );
}

type Styles = ReturnType<typeof createStyles>;

function Tile(props: { styles: Styles; label: string; value: string; sub?: string; color?: string; children?: ReactNode }) {
  const { styles } = props;
  return (
    <View style={styles.tile}>
      <Text style={styles.tileLabel}>{props.label}</Text>
      <Text style={[styles.tileValue, props.color ? { color: props.color } : null]} numberOfLines={1}>
        {props.value}
      </Text>
      {props.children}
      {props.sub ? <Text style={styles.tileSub}>{props.sub}</Text> : null}
    </View>
  );
}

function Bar({ styles, pct, color }: { styles: Styles; pct: number; color: string }) {
  return (
    <View style={styles.barTrack}>
      <View style={[styles.barFill, { width: `${Math.round(Math.max(0, Math.min(1, pct)) * 100)}%`, backgroundColor: color }]} />
    </View>
  );
}

function NextAction(props: {
  project: Project;
  tasks: Task[];
  tasksById: Map<string, Task>;
  picking: boolean;
  setPicking: (v: boolean) => void;
  styles: Styles;
  onOpen: (id: string) => void;
  onPick: (id: string) => void;
  onNew: () => void;
}) {
  const { project, styles } = props;
  const problem = nextActionProblem(project, props.tasksById);
  const t = project.next_action_task_id ? props.tasksById.get(project.next_action_task_id) : undefined;
  const has = !!t && problem !== 'missing';
  const warn =
    problem === 'missing'
      ? 'Nothing to do next'
      : problem === 'finished'
        ? 'Finished: pick the next one'
        : problem === 'waiting'
          ? `Waiting on ${t?.waiting_on}`
          : problem === 'locked'
            ? '🔒 Waits for another task'
            : null;
  const candidates = nextActionCandidates(project, props.tasks).filter((x) => x.id !== project.next_action_task_id);

  return (
    <View style={[styles.nextCard, warn ? styles.nextCardWarn : null]}>
      <View style={styles.nextHead}>
        <Text style={styles.nextLabel}>NEXT ACTION</Text>
        <Pressable hitSlop={8} onPress={() => props.setPicking(!props.picking)}>
          <Text style={styles.link}>{props.picking ? 'Close' : has ? 'Change' : 'Pick'}</Text>
        </Pressable>
      </View>
      {has ? (
        <Pressable onPress={() => props.onOpen(t!.id)}>
          <Text style={[styles.nextTitle, !isOpen(t!) && styles.doneText]} numberOfLines={2}>
            {t!.title}
          </Text>
        </Pressable>
      ) : null}
      {warn && <Text style={styles.warn}>⚠ {warn}</Text>}
      {props.picking && (
        <View style={{ marginTop: 8 }}>
          {candidates.slice(0, 12).map((x) => (
            <Pressable key={x.id} style={styles.taskRow} onPress={() => props.onPick(x.id)}>
              <Text style={styles.taskTitle} numberOfLines={1}>
                {x.title}
              </Text>
              {x.waiting_on ? <Text style={styles.meta}>⏳</Text> : null}
            </Pressable>
          ))}
          <Pressable style={styles.taskRow} onPress={props.onNew}>
            <Text style={[styles.taskTitle, styles.linkColor]}>＋ New task</Text>
          </Pressable>
        </View>
      )}
    </View>
  );
}

function Timeline({ statuses, today, styles, c }: { statuses: PhaseStatus[]; today: string; styles: Styles; c: ThemeColors }) {
  const all = [today, ...statuses.map((s) => s.phase.target_date)].sort();
  const start = all[0];
  const span = Math.max(1, daysBetween(start, all[all.length - 1]));
  const pos = (k: string) => `${14 + (daysBetween(start, k) / span) * 72}%` as `${number}%`;
  // One marker per week: phases due the same day share a dot, coloured by the worst status.
  const byDate = new Map<string, PhaseStatus>();
  const countByDate = new Map<string, number>();
  for (const s of statuses) countByDate.set(s.phase.target_date, (countByDate.get(s.phase.target_date) ?? 0) + 1);
  for (const s of statuses) {
    const cur = byDate.get(s.phase.target_date);
    const rank = (x: PhaseStatus) => (x.phase.done ? 99 : SEVERITY.indexOf(x.level));
    if (!cur || rank(s) < rank(cur)) byDate.set(s.phase.target_date, s);
  }
  const sorted = [...byDate.values()].sort((a, b) => a.phase.target_date.localeCompare(b.phase.target_date));
  return (
    <View style={styles.timeline}>
      <View style={styles.track} />
      <View style={[styles.todayLine, { left: pos(today) }]} />
      <Text style={[styles.todayText, { left: pos(today) }]}>Today</Text>
      {sorted.map((s, i) => (
        <View key={s.phase.id} style={[styles.marker, { left: pos(s.phase.target_date) }]}>
          <View style={[styles.markerDot, { backgroundColor: s.phase.done ? c.textMuted : LEVEL[s.level].color }]}>
            {s.phase.done && <Text style={styles.markerCheck}>✓</Text>}
          </View>
          <Text style={[styles.markerText, i % 2 ? { top: 36 } : null]} numberOfLines={1}>
            {s.phase.name}
            {(countByDate.get(s.phase.target_date) ?? 1) > 1 ? ` +${(countByDate.get(s.phase.target_date) ?? 1) - 1}` : ''}
          </Text>
        </View>
      ))}
    </View>
  );
}

const pctText = (n: number) => `${Math.round(n)}%`;

/** Client % (solid) over the user's own % (light) on one bar. */
function DualBar({ styles, client, mine, color, big }: { styles: Styles; client: number; mine: number; color: string; big?: boolean }) {
  const w = (n: number) => `${Math.max(0, Math.min(100, n))}%` as `${number}%`;
  return (
    <View style={[styles.barTrack, big && styles.barBig]}>
      <View style={[styles.barLayer, { width: w(mine), backgroundColor: color, opacity: 0.3 }]} />
      <View style={[styles.barLayer, { width: w(client), backgroundColor: color }]} />
    </View>
  );
}

/** Small "%" box, saved when leaving the field; empty = not set. */
function PctField(props: { label: string; value: number | null; placeholder?: string; styles: Styles; c: ThemeColors; onSave: (v: number | null) => void }) {
  const { styles } = props;
  const [text, setText] = useState(props.value == null ? '' : String(props.value));
  useEffect(() => setText(props.value == null ? '' : String(props.value)), [props.value]);
  const save = () => {
    const raw = text.trim().replace(',', '.').replace('%', '');
    const v = raw === '' ? null : Math.max(0, Math.min(100, Number(raw)));
    if (v !== null && Number.isNaN(v)) return setText(props.value == null ? '' : String(props.value));
    if (v !== props.value) props.onSave(v);
  };
  return (
    <View style={styles.pctField}>
      <Text style={styles.pctLabel}>{props.label}</Text>
      <View style={styles.pctBox}>
        <TextInput
          style={styles.pctInput}
          value={text}
          onChangeText={setText}
          onBlur={save}
          onSubmitEditing={save}
          keyboardType="numeric"
          placeholder={props.placeholder ?? '–'}
          placeholderTextColor={props.c.textMuted}
          selectTextOnFocus
        />
        <Text style={styles.pctSuffix}>%</Text>
      </View>
    </View>
  );
}

/** "＋ Task" bar: type a title, tap phase › site, and it's created there. */
function QuickAdd(props: { phases: ProjectPhase[]; styles: Styles; c: ThemeColors; onAdd: (title: string, phaseId: string | null) => void }) {
  const { styles, c } = props;
  const [title, setTitle] = useState('');
  const ready = title.trim().length > 0;
  return (
    <View style={styles.quickAdd}>
      <TextInput
        style={styles.quickInput}
        value={title}
        onChangeText={setTitle}
        placeholder="＋ New task…"
        placeholderTextColor={c.textMuted}
      />
      {ready && (
        <View style={{ marginTop: 10 }}>
          <Text style={styles.quickHint}>Where does it go?</Text>
          <PhasePicker
            phases={props.phases}
            value={undefined}
            allowNone
            onPick={(id) => {
              props.onAdd(title.trim(), id);
              setTitle('');
            }}
          />
        </View>
      )}
    </View>
  );
}

/** Open tasks of the project without a phase, each sorted with the same two-tap picker. */
function ToSort(props: { tasks: Task[]; phases: ProjectPhase[]; styles: Styles; onOpen: (id: string) => void; onPick: (taskId: string, phaseId: string) => void }) {
  const { styles } = props;
  const [openId, setOpenId] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  if (props.tasks.length === 0) return null;
  const shown = showAll ? props.tasks : props.tasks.slice(0, 5);
  return (
    <View style={styles.toSort}>
      <Text style={styles.toSortTitle}>To sort · {props.tasks.length}</Text>
      {shown.map((t) => (
        <View key={t.id}>
          <View style={styles.taskRow}>
            <Pressable style={{ flex: 1 }} onPress={() => props.onOpen(t.id)}>
              <Text style={styles.taskTitle} numberOfLines={1}>
                {t.title}
              </Text>
            </Pressable>
            <Pressable style={styles.chip} onPress={() => setOpenId(openId === t.id ? null : t.id)}>
              <Text style={styles.chipText}>{openId === t.id ? 'Close' : 'Sort ›'}</Text>
            </Pressable>
          </View>
          {openId === t.id && (
            <View style={{ paddingBottom: 10 }}>
              <PhasePicker
                phases={props.phases}
                value={undefined}
                onPick={(id) => {
                  setOpenId(null);
                  if (id) props.onPick(t.id, id);
                }}
              />
            </View>
          )}
        </View>
      ))}
      {props.tasks.length > 5 && (
        <Pressable hitSlop={6} onPress={() => setShowAll(!showAll)}>
          <Text style={styles.link}>{showAll ? 'Show less' : `Show all ${props.tasks.length}`}</Text>
        </Pressable>
      )}
    </View>
  );
}

function WeekField({ value, onChange, styles }: { value: string; onChange: (key: string) => void; styles: Styles }) {
  const fri = fridayOf(value);
  return (
    <View style={styles.weekField}>
      <Pressable hitSlop={8} onPress={() => onChange(addDaysKey(fri, -7))} style={styles.weekArrow} accessibilityLabel="Week before">
        <Text style={styles.weekArrowText}>‹</Text>
      </Pressable>
      <View style={{ alignItems: 'center', minWidth: 96 }}>
        <Text style={styles.weekName}>{weekName(fri)}</Text>
        <Text style={styles.meta}>{weekRange(fri)}</Text>
      </View>
      <Pressable hitSlop={8} onPress={() => onChange(addDaysKey(fri, 7))} style={styles.weekArrow} accessibilityLabel="Week after">
        <Text style={styles.weekArrowText}>›</Text>
      </Pressable>
    </View>
  );
}

function NewPhase(props: {
  styles: Styles;
  c: ThemeColors;
  defaultDate?: string;
  placeholder?: string;
  onSave: (name: string, date: string) => void;
  onCancel: () => void;
}) {
  const { styles, c } = props;
  const [name, setName] = useState('');
  const [date, setDate] = useState(() => fridayOf(props.defaultDate ?? addDaysKey(toDateKey(new Date()), 28)));
  return (
    <View style={styles.editor}>
      <TextInput style={styles.input} value={name} onChangeText={setName} placeholder={props.placeholder ?? 'Phase name'} placeholderTextColor={c.textMuted} autoFocus />
      <View style={styles.actions}>
        <WeekField value={date} onChange={setDate} styles={styles} />
        <View style={{ flex: 1 }} />
        <Pressable style={styles.chip} onPress={props.onCancel}>
          <Text style={styles.chipText}>Cancel</Text>
        </Pressable>
        <Pressable style={[styles.primaryBtn, !name.trim() && { opacity: 0.4 }]} disabled={!name.trim()} onPress={() => props.onSave(name.trim(), date)}>
          <Text style={styles.primaryText}>Add</Text>
        </Pressable>
      </View>
    </View>
  );
}

function PhaseCard(props: {
  s: PhaseStatus;
  /** 0 = top-level phase; deeper = sub-phase (no weight or %s). */
  depth: number;
  parentDate?: string;
  subs: PhaseStatus[];
  children?: ReactNode;
  onAddSub: (name: string, date: string) => void;
  weight: number;
  today: string;
  expanded: boolean;
  onToggle: () => void;
  linked: Task[];
  candidates: Task[];
  /** Someone else's open tasks in this phase: shown with their name chip, never counted; can be waited for. */
  others: Task[];
  taskById: Map<string, Task>;
  onSetWaits: (taskId: string, ids: string[]) => void;
  styles: Styles;
  c: ThemeColors;
  onOpenTask: (id: string) => void;
  onNewTask: () => void;
  onSave: (fields: Partial<Pick<ProjectPhase, 'name' | 'target_date' | 'start_date' | 'done' | 'weight' | 'client_pct' | 'my_pct' | 'parent_id'>>) => void;
  onLink: (taskId: string, link: boolean) => void;
  onToggleTask: (t: Task) => void;
  onDelete: () => void;
}) {
  const { s, styles, c } = props;
  const phase = s.phase;
  const lv = LEVEL[s.level];
  const [name, setName] = useState(phase.name);
  const [linking, setLinking] = useState(false);
  const [pickingFor, setPickingFor] = useState<string | null>(null);
  const [addingSub, setAddingSub] = useState(false);
  // Setup (sub-phases, %, name, week, finish, delete) sits behind ✎ Edit; daily view = tasks.
  const [editing, setEditing] = useState(false);
  const top = props.depth === 0;
  const [search, setSearch] = useState('');
  const q = search.trim().toLowerCase();
  const shown = props.candidates.filter((t) => !q || t.title.toLowerCase().includes(q)).slice(0, 20);
  const saveName = () => {
    if (name.trim() && name.trim() !== phase.name) props.onSave({ name: name.trim() });
  };
  // Finishing a phase is a real decision (it drops out of the risk check), so
  // confirm it while tasks are still open, and label it so it can't be read as
  // "done editing".
  const openCount = props.linked.filter(isOpen).length;
  const finishOrReopen = () => {
    if (phase.done || openCount === 0) return props.onSave({ done: !phase.done });
    showAlert(`Finish "${phase.name}"?`, `${openCount} task${openCount === 1 ? ' is' : 's are'} still open.`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Finish', onPress: () => props.onSave({ done: true }) },
    ]);
  };
  // A suggestion only: share of the phase's estimated hours already done.
  const est = props.linked.reduce((n, t) => n + (currentEstimate(t) ?? 0), 0);
  const estDone = props.linked.filter((t) => !isOpen(t)).reduce((n, t) => n + (currentEstimate(t) ?? 0), 0);
  const taskPct = est > 0 ? Math.round((estDone / est) * 100) : s.total ? Math.round((s.done / s.total) * 100) : null;
  const fitLine =
    !phase.done && s.level !== 'overdue' && s.level !== 'no_tasks'
      ? `${fmtH(s.remaining)} of work · ${fmtH(s.capacity)} free until then${s.noEstimate ? ` · ${s.noEstimate} without estimate` : ''}`
      : null;

  return (
    <View style={[top ? styles.phaseCard : styles.subCard, { borderLeftColor: phase.done ? c.border : lv.color }]}>
      <Pressable onPress={props.onToggle}>
        <View style={styles.phaseTop}>
          <Text style={[top ? styles.phaseName : styles.subName, phase.done && styles.doneText]} numberOfLines={2}>
            {phase.name}
          </Text>
          {top ? (
            <View style={[styles.badge, { backgroundColor: lv.color + '22' }]}>
              <Text style={[styles.badgeText, { color: lv.color }]}>{lv.label}</Text>
            </View>
          ) : (
            <>
              {s.total > 0 && (
                <Text style={styles.meta}>
                  {s.done}/{s.total}
                </Text>
              )}
              <View style={[styles.subDot, { width: 10, height: 10, borderRadius: 5, backgroundColor: phase.done ? c.textMuted : lv.color }]} />
            </>
          )}
        </View>
        {/* sub-phases only show their week when it differs from the parent's */}
        {(top || phase.target_date !== props.parentDate) && (
        <View style={styles.phaseMeta}>
          <Text style={styles.metaStrong}>{weekName(phase.target_date)}</Text>
          <Text style={styles.meta}>{weekRange(phase.target_date)}</Text>
          {!phase.done && <Text style={styles.meta}>{whenText(props.today, phase.target_date)}</Text>}
          <View style={{ flex: 1 }} />
          {top ? (
            <View style={styles.weightPill}>
              <Text style={styles.weightPillText}>{phase.weight === 0 ? 'ongoing · not in %' : `${pctText(props.weight)} of project`}</Text>
            </View>
          ) : null}
        </View>
        )}
        {top && phase.weight === 0 ? null : top ? (
          <View style={styles.pctRow}>
            <View style={{ flex: 1 }}>
              <DualBar styles={styles} client={phase.client_pct ?? 0} mine={phase.my_pct ?? 0} color={phase.done ? c.textMuted : lv.color} />
            </View>
            <Text style={styles.pctText}>{phase.client_pct == null ? '–' : pctText(phase.client_pct)}</Text>
          </View>
        ) : (
          s.total > 0 && s.done > 0 && <Bar styles={styles} pct={s.done / s.total} color={phase.done ? c.textMuted : lv.color} />
        )}
        {/* sub-phases at a glance (collapsed): one coloured chip each */}
        {!props.expanded && props.subs.length > 0 && (
          <View style={styles.subChips}>
            {props.subs.map((x) => (
              <View key={x.phase.id} style={styles.subChip}>
                <View style={[styles.subDot, { backgroundColor: x.phase.done ? c.textMuted : LEVEL[x.level].color }]} />
                <Text style={[styles.subChipText, x.phase.done && styles.doneText]} numberOfLines={1}>
                  {x.phase.name}
                </Text>
              </View>
            ))}
          </View>
        )}
      </Pressable>

      {props.expanded && (
        <View style={{ marginTop: 10 }}>
          {fitLine && <Text style={styles.fit}>{fitLine}</Text>}
          {props.children}
          {[...props.linked, ...props.others.filter(isOpen)].map((t) => {
            const theirs = !!t.assignee?.trim();
            const waits = waitsForIds(t)
              .map((x) => props.taskById.get(x))
              .filter((x): x is Task => !!x);
            const openWaits = waits.filter(isOpen);
            const locked = isOpen(t) && openWaits.length > 0;
            const picking = pickingFor === t.id;
            // What it can wait for: the other tasks in this phase (mine or someone else's).
            const choices = [...props.linked, ...props.others].filter((x) => x.id !== t.id && (isOpen(x) || waits.some((w) => w.id === x.id)));
            return (
              <View key={t.id}>
                <View style={styles.taskRow}>
                  <Pressable hitSlop={8} onPress={() => props.onToggleTask(t)} style={[styles.check, !isOpen(t) && styles.checkOn]}>
                    {!isOpen(t) && <Text style={styles.checkMark}>✓</Text>}
                  </Pressable>
                  <Pressable style={{ flex: 1 }} onPress={() => props.onOpenTask(t.id)}>
                    <Text style={[styles.taskTitle, !isOpen(t) && styles.doneText, theirs && { color: c.textSecondary }, locked && { color: c.textMuted }]} numberOfLines={1}>
                      {locked ? '🔒 ' : ''}
                      {t.title}
                    </Text>
                    {locked && (
                      <Text style={styles.waitLine} numberOfLines={1}>
                        ⛓ {openWaits.map((w) => w.title).join(' · ')}
                      </Text>
                    )}
                  </Pressable>
                  {!!t.due_date && isOpen(t) && (
                    <Text style={[styles.dueTag, t.due_date < props.today && styles.dueLate]}>{dueLabel(t.due_date)}</Text>
                  )}
                  {theirs ? (
                    <AssigneeChip name={t.assignee ?? ''} />
                  ) : (
                    <>
                      {isOpen(t) && !locked && currentEstimate(t) != null && <Text style={styles.meta}>{fmtH(currentEstimate(t)!)}</Text>}
                      {isOpen(t) && choices.length > 0 && (
                        <Pressable
                          hitSlop={8}
                          onPress={() => setPickingFor(picking ? null : t.id)}
                          style={[styles.chainBtn, (picking || waits.length > 0) && styles.chainBtnOn]}
                          accessibilityLabel="Waits for"
                        >
                          <Text style={[styles.chainText, (picking || waits.length > 0) && styles.chipOnText]}>⛓</Text>
                        </Pressable>
                      )}
                      <Pressable hitSlop={8} onPress={() => props.onLink(t.id, false)} accessibilityLabel="Take out of this phase">
                        <Text style={styles.remove}>✕</Text>
                      </Pressable>
                    </>
                  )}
                </View>
                {picking && (
                  <View style={styles.waitPicker}>
                    <Text style={styles.waitPickerLabel}>⛓ waits for</Text>
                    <View style={styles.waitChips}>
                      {choices.map((x) => {
                        const on = waits.some((w) => w.id === x.id);
                        return (
                          <Pressable
                            key={x.id}
                            style={[styles.chip, on && styles.chipOn]}
                            onPress={() => {
                              const ids = waitsForIds(t).filter((id) => props.taskById.has(id));
                              props.onSetWaits(t.id, on ? ids.filter((id) => id !== x.id) : [...ids, x.id]);
                            }}
                          >
                            <Text style={[styles.chipText, on && styles.chipOnText]} numberOfLines={1}>
                              {x.assignee?.trim() ? '👤 ' : ''}
                              {x.title}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </View>
                  </View>
                )}
              </View>
            );
          })}

          {linking ? (
            <View style={{ marginTop: 6 }}>
              <TextInput style={styles.input} value={search} onChangeText={setSearch} placeholder="Search" placeholderTextColor={c.textMuted} autoFocus />
              {shown.map((t) => (
                <Pressable key={t.id} style={styles.taskRow} onPress={() => props.onLink(t.id, true)}>
                  <Text style={[styles.taskTitle, styles.linkColor]} numberOfLines={1}>
                    ＋ {t.title}
                  </Text>
                </Pressable>
              ))}
              {shown.length === 0 && <Text style={[styles.meta, { paddingVertical: 6 }]}>No open tasks.</Text>}
              <Pressable hitSlop={6} onPress={() => setLinking(false)} style={{ marginTop: 4 }}>
                <Text style={styles.link}>Close</Text>
              </Pressable>
            </View>
          ) : (
            <View style={styles.actions}>
              <Pressable style={styles.chip} onPress={props.onNewTask}>
                <Text style={styles.chipText}>＋ Task</Text>
              </Pressable>
              <Pressable style={styles.chip} onPress={() => setLinking(true)}>
                <Text style={styles.chipText}>🔗 Add existing</Text>
              </Pressable>
              <View style={{ flex: 1 }} />
              <Pressable style={[styles.chip, editing && styles.chipOn]} onPress={() => setEditing(!editing)} accessibilityLabel="Edit phase">
                <Text style={[styles.chipText, editing && styles.chipOnText]}>✎ Edit</Text>
              </Pressable>
            </View>
          )}
          {addingSub && (
            <NewPhase
              styles={styles}
              c={c}
              defaultDate={phase.target_date}
              placeholder="Sub-phase name, e.g. Design"
              onCancel={() => setAddingSub(false)}
              onSave={(n, d) => {
                setAddingSub(false);
                props.onAddSub(n, d);
              }}
            />
          )}

          {editing && (
          <>
          <View style={styles.divider} />
          <Pressable style={[styles.chip, { alignSelf: 'flex-start', marginBottom: 10 }]} onPress={() => setAddingSub(true)}>
            <Text style={styles.chipText}>＋ Sub-phase</Text>
          </Pressable>
          {top && (
          <View style={styles.pctFields}>
            <PctField label="Weight" value={phase.weight} placeholder={pctText(props.weight)} styles={styles} c={c} onSave={(v) => props.onSave({ weight: v })} />
            <PctField label="Client" value={phase.client_pct} styles={styles} c={c} onSave={(v) => props.onSave({ client_pct: v })} />
            <PctField label="You" value={phase.my_pct} styles={styles} c={c} onSave={(v) => props.onSave({ my_pct: v })} />
          </View>
          )}
          {top && taskPct != null && (
            <Pressable hitSlop={6} onPress={() => props.onSave({ my_pct: taskPct })} style={{ marginTop: 6 }}>
              <Text style={styles.meta}>
                Tasks say {taskPct}% · <Text style={styles.linkColor}>use for "You"</Text>
              </Text>
            </Pressable>
          )}
          <TextInput style={[styles.input, { marginTop: top ? 12 : 0 }]} value={name} onChangeText={setName} onBlur={saveName} onSubmitEditing={saveName} placeholderTextColor={c.textMuted} />
          <View style={styles.actions}>
            <Text style={styles.meta}>Starts</Text>
            <WeekField value={phase.start_date ?? phase.target_date} onChange={(d) => d !== phase.start_date && props.onSave({ start_date: d > phase.target_date ? phase.target_date : d })} styles={styles} />
          </View>
          <View style={styles.actions}>
            <Text style={styles.meta}>Ends</Text>
            <WeekField value={phase.target_date} onChange={(d) => d !== phase.target_date && props.onSave({ target_date: d })} styles={styles} />
          </View>
          <View style={styles.actions}>
            <Pressable style={styles.chip} onPress={finishOrReopen}>
              <Text style={styles.chipText}>{phase.done ? '↩ Reopen phase' : '🏁 Finish phase'}</Text>
            </Pressable>
            {!isPmPhase(phase) && (
              <Pressable style={styles.chip} onPress={props.onDelete} accessibilityLabel="Delete phase">
                <Text style={[styles.chipText, { color: c.danger }]}>🗑</Text>
              </Pressable>
            )}
          </View>
          </>
          )}
        </View>
      )}
    </View>
  );
}

function createStyles(c: ThemeColors) {
  return StyleSheet.create({
    container: { flex: 1, backgroundColor: c.background },
    content: { padding: 16, paddingBottom: 64, width: '100%', maxWidth: 720, alignSelf: 'center' },
    bigTitle: { fontSize: 22, fontWeight: '700', color: c.text },
    meta: { fontSize: 12, color: c.textMuted },
    metaStrong: { fontSize: 13, fontWeight: '600', color: c.text },
    link: { fontSize: 14, color: c.link, fontWeight: '600' },
    linkColor: { color: c.link },
    dot: { width: 10, height: 10, borderRadius: 5 },
    chevron: { fontSize: 20, color: c.textMuted },
    doneText: { color: c.textMuted, textDecorationLine: 'line-through' },
    warn: { fontSize: 13, color: c.danger, marginTop: 4, fontWeight: '600' },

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
    dropdown: { marginTop: 8, padding: 6, borderRadius: 12, borderWidth: 1, borderColor: c.border, backgroundColor: c.surface, gap: 4 },
    pickRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 12, paddingHorizontal: 12, borderRadius: 10, backgroundColor: c.surface },
    pickName: { flex: 1, fontSize: 16, fontWeight: '600', color: c.text },

    tiles: { flexDirection: 'row', gap: 8, marginTop: 14 },
    tile: { flex: 1, padding: 12, borderRadius: 12, backgroundColor: c.surface, borderWidth: 1, borderColor: c.border, minHeight: 84 },
    tileLabel: { fontSize: 11, fontWeight: '600', color: c.textMuted, textTransform: 'uppercase', letterSpacing: 0.5 },
    tileValue: { fontSize: 20, fontWeight: '700', color: c.text, marginTop: 4 },
    tileSub: { fontSize: 12, color: c.textSecondary, marginTop: 4 },
    barTrack: { height: 6, borderRadius: 3, backgroundColor: c.surfaceAlt, overflow: 'hidden', marginTop: 6 },
    barFill: { height: 6, borderRadius: 3 },
    barBig: { height: 12, borderRadius: 6, marginTop: 10 },
    barLayer: { position: 'absolute', left: 0, top: 0, bottom: 0, borderRadius: 6 },
    hero: { marginTop: 14, padding: 16, borderRadius: 14, backgroundColor: c.surface, borderWidth: 1, borderColor: c.border },
    heroTop: { flexDirection: 'row', alignItems: 'baseline', gap: 8 },
    heroPct: { fontSize: 40, fontWeight: '800', color: c.text },
    heroLabel: { fontSize: 13, fontWeight: '600', color: c.textSecondary },
    heroMine: { fontSize: 15, fontWeight: '600', color: c.textSecondary },
    warnSmall: { fontSize: 12, color: c.warning, marginTop: 8, fontWeight: '600' },
    weightPill: { borderRadius: 8, paddingHorizontal: 7, paddingVertical: 2, backgroundColor: c.surfaceAlt },
    weightPillText: { fontSize: 11, fontWeight: '600', color: c.textSecondary },
    pctRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
    pctText: { fontSize: 15, fontWeight: '700', color: c.text, minWidth: 40, textAlign: 'right', marginTop: 6 },
    pctFields: { flexDirection: 'row', gap: 10 },
    pctField: { flex: 1 },
    pctLabel: { fontSize: 11, fontWeight: '600', color: c.textMuted, textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 4 },
    pctBox: { flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderColor: c.border, borderRadius: 8, backgroundColor: c.background, paddingHorizontal: 10 },
    pctInput: { flex: 1, fontSize: 16, fontWeight: '600', paddingVertical: 8, color: c.text, minWidth: 0 },
    pctSuffix: { fontSize: 14, color: c.textMuted },

    nextCard: { marginTop: 12, padding: 14, borderRadius: 12, backgroundColor: c.surface, borderWidth: 1, borderColor: c.border },
    nextCardWarn: { borderColor: c.danger },
    nextHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
    nextLabel: { fontSize: 11, fontWeight: '700', color: c.textMuted, letterSpacing: 0.5 },
    nextTitle: { fontSize: 17, fontWeight: '600', color: c.text, marginTop: 6 },

    timeline: { height: 60, marginTop: 18, marginBottom: 4 },
    track: { position: 'absolute', left: 0, right: 0, top: 20, height: 4, borderRadius: 2, backgroundColor: c.surfaceAlt },
    todayLine: { position: 'absolute', top: 10, width: 2, height: 24, marginLeft: -1, backgroundColor: c.link },
    todayText: { position: 'absolute', top: -8, width: 50, marginLeft: -25, textAlign: 'center', fontSize: 11, fontWeight: '700', color: c.link },
    marker: { position: 'absolute', top: 13, width: 110, marginLeft: -55, alignItems: 'center' },
    markerDot: { width: 18, height: 18, borderRadius: 9, borderWidth: 3, borderColor: c.background, alignItems: 'center', justifyContent: 'center' },
    markerCheck: { fontSize: 8, color: '#ffffff', fontWeight: '700' },
    markerText: { position: 'absolute', top: 20, width: 110, textAlign: 'center', fontSize: 11, color: c.textSecondary, fontWeight: '600' },

    sectionHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 18, marginBottom: 8 },
    section: { fontSize: 17, fontWeight: '700', color: c.text },
    emptyCard: { alignItems: 'center', padding: 24, borderRadius: 12, borderWidth: 1, borderStyle: 'dashed', borderColor: c.border },
    emptyIcon: { fontSize: 28 },
    emptyText: { fontSize: 15, fontWeight: '600', color: c.link, marginTop: 6 },

    phaseCard: { padding: 14, marginBottom: 10, borderRadius: 12, backgroundColor: c.surface, borderWidth: 1, borderColor: c.border, borderLeftWidth: 5 },
    phaseTop: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    quickAdd: { marginTop: 12, padding: 12, borderRadius: 12, backgroundColor: c.surface, borderWidth: 1, borderColor: c.border },
    quickInput: { fontSize: 16, paddingVertical: 6, color: c.text },
    quickHint: { fontSize: 11, fontWeight: '700', color: c.textMuted, letterSpacing: 0.5, textTransform: 'uppercase', marginBottom: 6 },
    toSort: { marginTop: 12, padding: 12, borderRadius: 12, backgroundColor: c.warningBg, borderWidth: 1, borderColor: c.border },
    toSortTitle: { fontSize: 13, fontWeight: '700', color: c.warning, marginBottom: 2 },
    subCard: { paddingHorizontal: 10, paddingVertical: 9, marginBottom: 6, borderRadius: 10, backgroundColor: c.background, borderWidth: 1, borderColor: c.border, borderLeftWidth: 4 },
    subName: { flex: 1, fontSize: 15, fontWeight: '600', color: c.text },
    subChips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 10 },
    subChip: { flexDirection: 'row', alignItems: 'center', gap: 5, borderRadius: 10, paddingHorizontal: 8, paddingVertical: 3, backgroundColor: c.surfaceAlt, maxWidth: 160 },
    subDot: { width: 7, height: 7, borderRadius: 4 },
    subChipText: { fontSize: 12, fontWeight: '600', color: c.textSecondary },
    phaseName: { flex: 1, fontSize: 16, fontWeight: '700', color: c.text },
    phaseMeta: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 6 },
    badge: { borderRadius: 10, paddingHorizontal: 8, paddingVertical: 3 },
    badgeText: { fontSize: 12, fontWeight: '700' },
    fit: { fontSize: 12, color: c.textSecondary, marginBottom: 6 },

    taskRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 8 },
    taskTitle: { flex: 1, fontSize: 15, color: c.text },
    check: { width: 22, height: 22, borderRadius: 11, borderWidth: 2, borderColor: c.border, alignItems: 'center', justifyContent: 'center' },
    checkOn: { backgroundColor: '#059669', borderColor: '#059669' },
    checkMark: { color: '#ffffff', fontSize: 12, fontWeight: '700' },
    remove: { fontSize: 14, color: c.textMuted, paddingHorizontal: 2 },
    dueTag: { fontSize: 11, color: c.textMuted },
    dueLate: { color: c.danger, fontWeight: '600' },
    waitLine: { fontSize: 12, color: c.warning, marginTop: 2 },
    chainBtn: { width: 28, height: 28, borderRadius: 14, borderWidth: 1, borderColor: c.border, alignItems: 'center', justifyContent: 'center' },
    chainBtnOn: { backgroundColor: '#059669', borderColor: '#059669' },
    chainText: { fontSize: 13, color: c.text },
    waitPicker: { marginLeft: 32, marginBottom: 8, padding: 10, borderRadius: 10, backgroundColor: c.surfaceAlt },
    waitPickerLabel: { fontSize: 12, fontWeight: '600', color: c.textMuted, marginBottom: 6 },
    waitChips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },

    divider: { height: StyleSheet.hairlineWidth, backgroundColor: c.border, marginVertical: 12 },
    actions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, marginTop: 8 },
    chip: { borderWidth: 1, borderColor: c.border, borderRadius: 16, paddingHorizontal: 12, paddingVertical: 6, backgroundColor: c.background },
    chipOn: { backgroundColor: '#059669', borderColor: '#059669' },
    chipText: { fontSize: 13, fontWeight: '500', color: c.text },
    chipOnText: { color: '#ffffff', fontWeight: '600' },
    weekField: { flexDirection: 'row', alignItems: 'center', gap: 6, borderWidth: 1, borderColor: c.border, borderRadius: 10, paddingHorizontal: 4, paddingVertical: 4, backgroundColor: c.background },
    weekArrow: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center', backgroundColor: c.surfaceAlt },
    weekArrowText: { fontSize: 20, fontWeight: '600', color: c.text, marginTop: -2 },
    weekName: { fontSize: 15, fontWeight: '700', color: c.text },
    input: { fontSize: 15, paddingHorizontal: 10, paddingVertical: 8, borderRadius: 8, borderWidth: 1, borderColor: c.border, color: c.text, backgroundColor: c.background },
    editor: { padding: 12, marginBottom: 10, borderRadius: 12, backgroundColor: c.surface, borderWidth: 1, borderColor: c.border },
    primaryBtn: { backgroundColor: c.accent, borderRadius: 16, paddingHorizontal: 16, paddingVertical: 7 },
    primaryText: { color: c.accentText, fontWeight: '700', fontSize: 14 },
  });
}
