// Project board: a second take on Project plans, all about the phases.
// One project at a time (same pick as Project plans). Two modes:
//  - Review: one big card per main phase (date order) to see at a glance how
//    each is going: status colour, week, client % (+ mine), hours left vs free
//    time, and its sub-phases as coloured chips. Tap a card to open its
//    sub-phases with their own status and next task.
//  - Build: the phase plan as an editable outline: name, week, weight,
//    client % and my %, add sub-phases, finish, delete; ＋ Phase at the end.
import { useFocusEffect, useRouter } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { ActivityIndicator, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View, useWindowDimensions } from 'react-native';
import { showAlert } from '../lib/alert';
import { isMeeting, isRepeatingTask } from '../lib/meetings';
import { shortDate } from '../lib/format';
import {
  createPhase,
  deletePhase,
  isManaged,
  isPmPhase,
  loadPhases,
  phaseStatuses,
  phaseWeights,
  projectProgress,
  updatePhase,
  type PhaseRiskLevel,
  type PhaseStatus,
  type ProjectPhase,
} from '../lib/projectPlan';
import { isoWeek } from '../lib/planEmail';
import { createTask, listOthersTasks, listProjects, listTasks, updateTask } from '../lib/queries';
import { PhaseTasks } from '../components/PhaseTasks';
import { useRemoteRefresh } from '../lib/remoteChanges';
import { useThemeColors, type ThemeColors } from '../lib/theme';
import type { Project, Task } from '../lib/types';
import { useSession } from '../lib/useSession';
import { fromDateKey, toDateKey, type WorkSettings } from '../lib/workCalendar';
import { getCachedWorkSettings, loadWorkSettings } from '../lib/workSettings';

const dateTag = shortDate;
const fmtH = (h: number) => `${Math.round(h)}h`;
const isOpen = (t: Task) => t.status === 'not_started' || t.status === 'in_progress';

const LEVEL: Record<PhaseRiskLevel, { label: string; color: string }> = {
  ok: { label: 'On track', color: '#059669' },
  tight: { label: 'Tight', color: '#D97706' },
  at_risk: { label: 'At risk', color: '#DC2626' },
  overdue: { label: 'Late', color: '#DC2626' },
  no_tasks: { label: 'No tasks', color: '#94A3B8' },
  done: { label: 'Done', color: '#94A3B8' },
};

function addDays(key: string, n: number) {
  const d = fromDateKey(key);
  d.setDate(d.getDate() + n);
  return toDateKey(d);
}
/** Phases are planned by week: the date kept is that week's Friday. */
function fridayOf(key: string) {
  const d = fromDateKey(key);
  const isoDay = d.getDay() === 0 ? 7 : d.getDay();
  return addDays(key, 5 - isoDay);
}
function whenText(today: string, key: string) {
  const d = Math.round((fromDateKey(key).getTime() - fromDateKey(today).getTime()) / 86_400_000);
  if (d === 0) return 'today';
  if (d > 0) return `in ${d}d`;
  return `${-d}d late`;
}

// Same remembered project as Project plans.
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

type Styles = ReturnType<typeof createStyles>;

export default function ProjectBoardScreen() {
  const db = useSQLiteContext();
  const router = useRouter();
  const c = useThemeColors();
  const styles = useMemo(() => createStyles(c), [c]);
  const { session } = useSession();
  const userId = session?.user.id;
  const { width } = useWindowDimensions();
  const cols = width >= 1100 ? 3 : width >= 700 ? 2 : 1;

  const [loading, setLoading] = useState(true);
  const [projects, setProjects] = useState<Project[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [others, setOthers] = useState<Task[]>([]);
  const [phases, setPhases] = useState<ProjectPhase[]>([]);
  const [settings, setSettings] = useState<WorkSettings>(getCachedWorkSettings());
  const [selectedId, setSelectedId] = useState<string | null>(readSelected());
  const [mode, setMode] = useState<'review' | 'build'>('review');
  const [openId, setOpenId] = useState<string | null>(null);
  const [showDone, setShowDone] = useState(false);
  const [taskPhaseId, setTaskPhaseId] = useState<string | null>(null);

  const reload = useCallback(async () => {
    if (!userId) return;
    const [p, t, o, ph, s] = await Promise.all([listProjects(db), listTasks(db), listOthersTasks(db), loadPhases(userId), loadWorkSettings(userId)]);
    setProjects(p);
    setTasks(t);
    setOthers(o);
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
  const statuses = useMemo(() => phaseStatuses({ phases, tasks, projects, settings }), [phases, tasks, projects, settings]);
  const managed = projects.filter((p) => p.kind === 'work' && !p.is_closed && isManaged(p));
  const project = managed.find((p) => p.id === selectedId) ?? managed[0];

  async function run(fn: () => Promise<unknown>) {
    try {
      await fn();
    } catch (err) {
      showAlert('Could not save', err instanceof Error ? err.message : String(err));
    }
    reload();
  }

  if (loading) {
    return (
      <View style={[styles.container, { justifyContent: 'center' }]}>
        <ActivityIndicator />
      </View>
    );
  }
  if (!project) {
    return (
      <View style={[styles.container, { alignItems: 'center', justifyContent: 'center' }]}>
        <Pressable onPress={() => router.push('/project-plans')}>
          <Text style={styles.link}>Project plans →</Text>
        </Pressable>
      </View>
    );
  }

  const own = phases.filter((p) => p.project_id === project.id);
  const byDate = (a: ProjectPhase, b: ProjectPhase) => a.target_date.localeCompare(b.target_date) || a.name.localeCompare(b.name);
  const kids = (id: string | null) => own.filter((p) => p.parent_id === id).sort(byDate);
  const top = kids(null);
  const weights = phaseWeights(own);
  const weightTotal = top.reduce((n, p) => n + (p.weight ?? 0), 0);
  const prog = projectProgress(own);
  const st = (id: string): PhaseStatus | undefined => statuses.get(id);
  const counts = { ok: 0, tight: 0, risk: 0, done: 0 };
  for (const p of top.filter((x) => x.weight !== 0)) {
    const l = p.done ? 'done' : st(p.id)?.level ?? 'no_tasks';
    if (l === 'done') counts.done++;
    else if (l === 'tight') counts.tight++;
    else if (l === 'at_risk' || l === 'overdue') counts.risk++;
    else counts.ok++;
  }
  const work = [...tasks, ...others].filter((t) => t.project_id === project.id && !isMeeting(t) && !isRepeatingTask(t));
  const taskPhase = taskPhaseId ? own.find((p) => p.id === taskPhaseId) ?? null : null;
  const phasePath = (ph: ProjectPhase): string => {
    const parent = ph.parent_id ? own.find((p) => p.id === ph.parent_id) : undefined;
    return parent ? `${phasePath(parent)} › ${ph.name}` : ph.name;
  };
  const nextTaskOf = (phaseId: string) => {
    const ids = new Set<string>([phaseId]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const p of own)
        if (p.parent_id && ids.has(p.parent_id) && !ids.has(p.id)) {
          ids.add(p.id);
          grew = true;
        }
    }
    return work
      .filter((t) => isOpen(t) && !!t.phase_id && ids.has(t.phase_id))
      .sort((a, b) => (a.due_date ?? '9999').localeCompare(b.due_date ?? '9999'))[0];
  };

  function select(id: string) {
    setSelectedId(id);
    writeSelected(id);
    setOpenId(null);
  }
  function removePhase(ph: ProjectPhase) {
    const linked = work.filter((t) => t.phase_id === ph.id);
    const subs = own.filter((x) => x.parent_id === ph.id);
    showAlert(`Delete "${ph.name}"?`, linked.length || subs.length ? 'What was inside moves up one level.' : undefined, [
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

  // ---------- review: one card per main phase ----------
  const reviewCard = (ph: ProjectPhase) => {
    const s = st(ph.id);
    const lv = LEVEL[ph.done ? 'done' : s?.level ?? 'no_tasks'];
    const subs = kids(ph.id);
    const open = openId === ph.id;
    const next = ph.done ? undefined : nextTaskOf(ph.id);
    const client = ph.client_pct ?? 0;
    const mine = ph.my_pct ?? 0;
    return (
      <Pressable
        key={ph.id}
        onPress={() => setOpenId(open ? null : ph.id)}
        style={[styles.card, { borderTopColor: lv.color }, cols > 1 && { width: `${Math.floor(100 / cols) - 2}%` as any }]}
      >
        <View style={styles.cardHead}>
          <Text style={[styles.cardName, ph.done && styles.doneText]} numberOfLines={2}>
            {ph.name}
          </Text>
          <View style={[styles.badge, { backgroundColor: lv.color + '22' }]}>
            <Text style={[styles.badgeText, { color: lv.color }]}>{lv.label}</Text>
          </View>
        </View>
        <Text style={styles.meta}>
          W{isoWeek(ph.target_date)} · {dateTag(ph.target_date)}
          {!ph.done ? ` · ${whenText(today, ph.target_date)}` : ''} · {ph.weight === 0 ? 'ongoing · not in project %' : `${Math.round(weights.get(ph.id) ?? 0)}% of project`}
        </Text>
        {ph.weight !== 0 && <View style={styles.pctRow}>
          <Text style={[styles.bigPct, { color: ph.done ? c.textMuted : c.text }]}>{ph.client_pct == null ? '–' : `${Math.round(client)}%`}</Text>
          <View style={{ flex: 1, gap: 4 }}>
            <View style={styles.bar}>
              <View style={{ width: `${Math.min(100, client)}%`, height: '100%', backgroundColor: lv.color, borderRadius: 4 }} />
            </View>
            <View style={[styles.bar, { height: 4 }]}>
              <View style={{ width: `${Math.min(100, mine)}%`, height: '100%', backgroundColor: c.textMuted, borderRadius: 2 }} />
            </View>
            <Text style={styles.meta}>client · you {ph.my_pct == null ? '–' : `${Math.round(mine)}%`}</Text>
          </View>
        </View>}
        {s && !ph.done && s.total > 0 && (
          <Text style={[styles.meta, s.remaining > s.capacity && { color: c.danger, fontWeight: '700' }]}>
            ⏱ {fmtH(s.remaining)} left · {fmtH(s.capacity)} free · {s.done}/{s.total} tasks
          </Text>
        )}
        {subs.length > 0 && (
          <View style={styles.subChips}>
            {subs.map((x) => {
              const xl = LEVEL[x.done ? 'done' : st(x.id)?.level ?? 'no_tasks'];
              return (
                <View key={x.id} style={[styles.subChip, { borderColor: xl.color, backgroundColor: x.done ? c.surfaceAlt : xl.color + '14' }]}>
                  <Text style={[styles.subChipText, x.done && styles.doneText]} numberOfLines={1}>
                    {x.done ? '✓ ' : ''}
                    {x.name}
                  </Text>
                </View>
              );
            })}
          </View>
        )}
        {next && (
          <Text style={styles.nextLine} numberOfLines={1}>
            ▶ {next.title}
            {next.due_date ? ` · ${dateTag(next.due_date)}` : ''}
          </Text>
        )}
        {open && subs.length > 0 && (
          <View style={styles.subList}>
            {subs.map((x) => {
              const xs = st(x.id);
              const xl = LEVEL[x.done ? 'done' : xs?.level ?? 'no_tasks'];
              const xn = x.done ? undefined : nextTaskOf(x.id);
              return (
                <View key={x.id} style={styles.subRow}>
                  <View style={[styles.dot, { backgroundColor: xl.color }]} />
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.subName, x.done && styles.doneText]}>{x.name}</Text>
                    {xn && (
                      <Text style={styles.meta} numberOfLines={1}>
                        ▶ {xn.title}
                      </Text>
                    )}
                  </View>
                  {xs && xs.total > 0 && (
                    <Text style={styles.meta}>
                      {xs.done}/{xs.total}
                    </Text>
                  )}
                  {x.target_date !== ph.target_date && <Text style={styles.meta}>W{isoWeek(x.target_date)}</Text>}
                </View>
              );
            })}
          </View>
        )}
      </Pressable>
    );
  };

  // ---------- build: the plan as an editable outline ----------
  // Finished phases (and what's inside them) stay hidden unless asked for.
  const countDone = (parentId: string | null): number =>
    kids(parentId).reduce((n, ph) => n + (ph.done ? 1 : countDone(ph.id)), 0);
  const buildRows = (parentId: string | null, depth: number): ReactNode[] =>
    kids(parentId).filter((ph) => showDone || !ph.done).flatMap((ph) => [
      <BuildRow
        key={ph.id}
        ph={ph}
        depth={depth}
        level={ph.done ? 'done' : st(ph.id)?.level ?? 'no_tasks'}
        weightHint={weights.get(ph.id) ?? 0}
        styles={styles}
        c={c}
        narrow={width < 700}
        taskCount={work.filter((t) => t.phase_id === ph.id && isOpen(t)).length}
        onTasks={() => setTaskPhaseId(ph.id)}
        onSave={(f) => run(() => updatePhase(userId!, ph.id, f))}
        onAddSub={() => run(() => createPhase(userId!, { project_id: project.id, parent_id: ph.id, name: 'New sub-phase', target_date: ph.target_date }))}
        onDelete={() => removePhase(ph)}
      />,
      ...buildRows(ph.id, depth + 1),
    ]);

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      {/* project switcher */}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, paddingBottom: 4 }}>
        {managed.map((p) => {
          const on = p.id === project.id;
          return (
            <Pressable key={p.id} onPress={() => select(p.id)} style={[styles.pill, on && { backgroundColor: p.color, borderColor: p.color }]}>
              <Text style={[styles.pillText, on && { color: '#fff' }]}>{p.name}</Text>
            </Pressable>
          );
        })}
      </ScrollView>

      {/* project at a glance */}
      <View style={styles.hero}>
        <View style={{ flex: 1, minWidth: 200, gap: 6 }}>
          <Text style={styles.heroPct}>{Math.round(prog.client)}%</Text>
          <View style={[styles.bar, { height: 12, borderRadius: 6 }]}>
            <View style={{ width: `${Math.min(100, prog.client)}%`, height: '100%', backgroundColor: project.color, borderRadius: 6 }} />
          </View>
          <Text style={styles.meta}>client · you {Math.round(prog.mine)}%</Text>
          {top.length > 0 && weightTotal > 0 && Math.round(weightTotal) !== 100 && <Text style={styles.warn}>Weights add up to {Math.round(weightTotal)}%</Text>}
        </View>
        <View style={styles.countRow}>
          <Count styles={styles} n={counts.ok} color={LEVEL.ok.color} label="on track" />
          <Count styles={styles} n={counts.tight} color={LEVEL.tight.color} label="tight" />
          <Count styles={styles} n={counts.risk} color={LEVEL.at_risk.color} label="at risk" />
          <Count styles={styles} n={counts.done} color={LEVEL.done.color} label="done" />
        </View>
      </View>

      {/* mode switch */}
      <View style={styles.segment}>
        {(['review', 'build'] as const).map((m) => (
          <Pressable key={m} style={[styles.segBtn, mode === m && styles.segOn]} onPress={() => setMode(m)}>
            <Text style={[styles.segText, mode === m && styles.segOnText]}>{m === 'review' ? '🔍 Review' : '🏗 Build'}</Text>
          </Pressable>
        ))}
      </View>

      {mode === 'review' ? (
        <View style={[styles.grid, cols > 1 && { flexDirection: 'row', flexWrap: 'wrap' }]}>
          {top.map(reviewCard)}
          {top.length === 0 && (
            <Pressable onPress={() => setMode('build')}>
              <Text style={styles.link}>🏗 Build the plan →</Text>
            </Pressable>
          )}
        </View>
      ) : taskPhase ? (
        <PhaseTasks
          title={phasePath(taskPhase)}
          tasks={work.filter((t) => t.phase_id === taskPhase.id)}
          today={today}
          onBack={() => setTaskPhaseId(null)}
          onAdd={(title) =>
            run(async () => {
              const t = await createTask(db, { title, project_id: project.id });
              await updateTask(db, t.id, { phase_id: taskPhase.id });
            })
          }
          onEdit={(t, f) => run(() => updateTask(db, t.id, f))}
        />
      ) : (
        <View style={styles.outline}>
          {width >= 700 && <View style={styles.outlineHead}>
            <Text style={[styles.colHead, { flex: 1 }]}>Phase</Text>
            <Text style={[styles.colHead, { width: 118, textAlign: 'center' }]}>Start</Text>
            <Text style={[styles.colHead, { width: 118, textAlign: 'center' }]}>End</Text>
            <Text style={[styles.colHead, { width: 52, textAlign: 'center' }]}>Weight</Text>
            <Text style={[styles.colHead, { width: 52, textAlign: 'center' }]}>Client</Text>
            <Text style={[styles.colHead, { width: 52, textAlign: 'center' }]}>You</Text>
            <View style={{ width: 140 }} />
          </View>}
          {buildRows(null, 0)}
          <NewPhaseRow styles={styles} c={c} onAdd={(name) => run(() => createPhase(userId!, { project_id: project.id, name, target_date: fridayOf(addDays(today, 7)) }))} />
          {(showDone || countDone(null) > 0) && (
            <Pressable style={styles.doneToggle} onPress={() => setShowDone((v) => !v)}>
              <Text style={styles.meta}>{showDone ? '🏁 Hide finished' : `🏁 ${countDone(null)} finished · show`}</Text>
            </Pressable>
          )}
        </View>
      )}
    </ScrollView>
  );
}

function Count({ styles, n, color, label }: { styles: Styles; n: number; color: string; label: string }) {
  return (
    <View style={styles.count}>
      <Text style={[styles.countN, { color }]}>{n}</Text>
      <Text style={styles.meta}>{label}</Text>
    </View>
  );
}

/** One line of the Build outline: everything about a phase, edited in place. */
function BuildRow(props: {
  ph: ProjectPhase;
  depth: number;
  level: PhaseRiskLevel;
  weightHint: number;
  styles: Styles;
  c: ThemeColors;
  narrow: boolean;
  taskCount: number;
  onTasks: () => void;
  onSave: (f: Partial<Pick<ProjectPhase, 'name' | 'target_date' | 'start_date' | 'done' | 'weight' | 'client_pct' | 'my_pct'>>) => void;
  onAddSub: () => void;
  onDelete: () => void;
}) {
  const { ph, styles, c } = props;
  const top = props.depth === 0;
  const [name, setName] = useState(ph.name);
  useEffect(() => setName(ph.name), [ph.name]);
  const saveName = () => {
    if (name.trim() && name.trim() !== ph.name) props.onSave({ name: name.trim() });
  };
  const shift = (weeks: number) => props.onSave({ target_date: fridayOf(addDays(ph.target_date, weeks * 7)) });
  const shiftStart = (weeks: number) => {
    const cur = ph.start_date ?? ph.target_date;
    const next = fridayOf(addDays(cur, weeks * 7));
    props.onSave({ start_date: next > ph.target_date ? ph.target_date : next });
  };
  const nameCell = (
      <View style={{ flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', paddingLeft: props.depth * (props.narrow ? 12 : 18), gap: 6 }}>
        <View style={[styles.dot, { backgroundColor: LEVEL[props.level].color }]} />
        <TextInput
          style={[styles.nameInput, top && { fontWeight: '700' }, ph.done && styles.doneText]}
          value={name}
          onChangeText={setName}
          onBlur={saveName}
          onSubmitEditing={saveName}
          selectTextOnFocus
        />
      </View>
  );
  const weekCell = (
      <View style={styles.weekBox}>
        <Pressable hitSlop={6} onPress={() => shift(-1)}>
          <Text style={styles.arrow}>‹</Text>
        </Pressable>
        <Text style={styles.weekText}>
          W{isoWeek(ph.target_date)} <Text style={styles.meta}>{dateTag(ph.target_date)}</Text>
        </Text>
        <Pressable hitSlop={6} onPress={() => shift(1)}>
          <Text style={styles.arrow}>›</Text>
        </Pressable>
      </View>
  );
  const startShown = ph.start_date ?? ph.target_date;
  const startCell = (
      <View style={styles.weekBox}>
        <Pressable hitSlop={6} onPress={() => shiftStart(-1)}>
          <Text style={styles.arrow}>‹</Text>
        </Pressable>
        <Text style={styles.weekText}>
          <Text style={styles.meta}>from </Text>W{isoWeek(startShown)}{ph.start_date ? '' : <Text style={styles.meta}> ?</Text>}
        </Text>
        <Pressable hitSlop={6} onPress={() => shiftStart(1)}>
          <Text style={styles.arrow}>›</Text>
        </Pressable>
      </View>
  );
  const actions = (
      <View style={styles.rowActions}>
        <Pressable hitSlop={6} onPress={props.onTasks} accessibilityLabel="Tasks" style={styles.taskBtn}>
          <Text style={styles.taskBtnText}>📝{props.taskCount ? ` ${props.taskCount}` : ''}</Text>
        </Pressable>
        <Pressable hitSlop={6} onPress={props.onAddSub} accessibilityLabel="Add sub-phase">
          <Text style={styles.act}>＋</Text>
        </Pressable>
        <Pressable hitSlop={6} onPress={() => props.onSave({ done: !ph.done })} accessibilityLabel={ph.done ? 'Reopen phase' : 'Finish phase'}>
          <Text style={styles.act}>{ph.done ? '↩' : '🏁'}</Text>
        </Pressable>
        {!isPmPhase(ph) && (
          <Pressable hitSlop={6} onPress={props.onDelete} accessibilityLabel="Delete phase">
            <Text style={[styles.act, { color: c.danger }]}>🗑</Text>
          </Pressable>
        )}
      </View>
  );
  const weight = <Pct styles={styles} c={c} value={ph.weight} placeholder={String(Math.round(props.weightHint))} onSave={(v) => props.onSave({ weight: v })} />;
  const client = <Pct styles={styles} c={c} value={ph.client_pct} onSave={(v) => props.onSave({ client_pct: v })} />;
  const mine = <Pct styles={styles} c={c} value={ph.my_pct} onSave={(v) => props.onSave({ my_pct: v })} />;

  if (props.narrow) {
    // Phone: name + actions on top, week (and the %s on main phases) below.
    return (
      <View style={[styles.buildRowNarrow, top && styles.buildRowTop]}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          {nameCell}
          {actions}
        </View>
        <View style={[styles.narrowLine, { paddingLeft: props.depth * 12 + 14 }]}>
          {startCell}
          {weekCell}
          {top && (
            <View style={styles.narrowPcts}>
              <Labeled styles={styles} label="weight">{weight}</Labeled>
              <Labeled styles={styles} label="client">{client}</Labeled>
              <Labeled styles={styles} label="you">{mine}</Labeled>
            </View>
          )}
        </View>
      </View>
    );
  }

  return (
    <View style={[styles.buildRow, top && styles.buildRowTop]}>
      {nameCell}
      {startCell}
      {weekCell}
      {top ? (
        <>
          {weight}
          {client}
          {mine}
        </>
      ) : (
        <View style={{ width: 168 }} />
      )}
      {actions}
    </View>
  );
}

function Labeled({ styles, label, children }: { styles: Styles; label: string; children: ReactNode }) {
  return (
    <View style={{ alignItems: 'center', gap: 2 }}>
      <Text style={styles.pctLabel}>{label}</Text>
      {children}
    </View>
  );
}

function Pct(props: { styles: Styles; c: ThemeColors; value: number | null; placeholder?: string; onSave: (v: number | null) => void }) {
  const [text, setText] = useState(props.value == null ? '' : String(props.value));
  useEffect(() => setText(props.value == null ? '' : String(props.value)), [props.value]);
  const save = () => {
    const raw = text.trim().replace(',', '.').replace('%', '');
    const v = raw === '' ? null : Math.max(0, Math.min(100, Number(raw)));
    if (v !== null && Number.isNaN(v)) return setText(props.value == null ? '' : String(props.value));
    if (v !== props.value) props.onSave(v);
  };
  return (
    <TextInput
      style={props.styles.pctInput}
      value={text}
      onChangeText={setText}
      onBlur={save}
      onSubmitEditing={save}
      keyboardType="numeric"
      placeholder={props.placeholder ?? '–'}
      placeholderTextColor={props.c.textMuted}
      selectTextOnFocus
    />
  );
}

function NewPhaseRow(props: { styles: Styles; c: ThemeColors; onAdd: (name: string) => void }) {
  const [name, setName] = useState('');
  const add = () => {
    if (!name.trim()) return;
    props.onAdd(name.trim());
    setName('');
  };
  return (
    <View style={[props.styles.buildRow, { borderBottomWidth: 0 }]}>
      <TextInput
        style={[props.styles.nameInput, { flex: 1 }]}
        value={name}
        onChangeText={setName}
        onSubmitEditing={add}
        placeholder="＋ Phase"
        placeholderTextColor={props.c.link}
      />
    </View>
  );
}

function createStyles(c: ThemeColors) {
  return StyleSheet.create({
    container: { flex: 1, backgroundColor: c.background },
    content: { padding: 16, paddingBottom: 80, width: '100%', maxWidth: 1200, alignSelf: 'center', gap: 14 },
    link: { fontSize: 15, color: c.link, fontWeight: '600' },
    meta: { fontSize: 12, color: c.textMuted },
    warn: { fontSize: 12, color: c.danger, fontWeight: '600' },
    doneText: { color: c.textMuted, textDecorationLine: 'line-through' },
    dot: { width: 10, height: 10, borderRadius: 5 },

    pill: { borderWidth: 1, borderColor: c.border, borderRadius: 18, paddingHorizontal: 14, paddingVertical: 7 },
    pillText: { fontSize: 14, fontWeight: '600', color: c.text },

    hero: { flexDirection: 'row', flexWrap: 'wrap', gap: 14, backgroundColor: c.surface, borderRadius: 14, padding: 16, borderWidth: 1, borderColor: c.border, alignItems: 'center' },
    heroPct: { fontSize: 40, fontWeight: '800', color: c.text },
    countRow: { flexDirection: 'row', gap: 8 },
    count: { alignItems: 'center', minWidth: 62, paddingVertical: 6, borderRadius: 10, backgroundColor: c.background, borderWidth: 1, borderColor: c.border },
    countN: { fontSize: 24, fontWeight: '800' },

    segment: { flexDirection: 'row', alignSelf: 'flex-start', backgroundColor: c.surfaceAlt, borderRadius: 12, padding: 3 },
    segBtn: { paddingHorizontal: 18, paddingVertical: 8, borderRadius: 10 },
    segOn: { backgroundColor: c.background },
    segText: { fontSize: 14, fontWeight: '600', color: c.textMuted },
    segOnText: { color: c.text },

    grid: { gap: 12 },
    card: { backgroundColor: c.surface, borderRadius: 14, padding: 14, borderWidth: 1, borderColor: c.border, borderTopWidth: 5, gap: 8 },
    cardHead: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
    cardName: { flex: 1, fontSize: 17, fontWeight: '700', color: c.text },
    badge: { borderRadius: 10, paddingHorizontal: 8, paddingVertical: 3 },
    badgeText: { fontSize: 12, fontWeight: '700' },
    pctRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
    bigPct: { fontSize: 30, fontWeight: '800', minWidth: 72 },
    bar: { height: 8, borderRadius: 4, backgroundColor: c.surfaceAlt, overflow: 'hidden' },
    subChips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
    subChip: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 8, paddingVertical: 3, maxWidth: 160 },
    subChipText: { fontSize: 12, color: c.text, fontWeight: '600' },
    nextLine: { fontSize: 13, color: c.link },
    subList: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: c.border, paddingTop: 8, gap: 8 },
    subRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    subName: { fontSize: 14, fontWeight: '600', color: c.text },

    outline: { backgroundColor: c.surface, borderRadius: 14, borderWidth: 1, borderColor: c.border, overflow: 'hidden' },
    outlineHead: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, paddingVertical: 8, backgroundColor: c.surfaceAlt },
    colHead: { fontSize: 11, fontWeight: '700', color: c.textMuted, textTransform: 'uppercase' },
    buildRow: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, paddingVertical: 6, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: c.border },
    buildRowTop: { backgroundColor: c.background },
    doneToggle: { paddingHorizontal: 12, paddingVertical: 10, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: c.border },
    buildRowNarrow: { gap: 4, paddingHorizontal: 10, paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: c.border },
    narrowLine: { flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between', gap: 8 },
    narrowPcts: { flexDirection: 'row', gap: 6 },
    pctLabel: { fontSize: 10, fontWeight: '700', color: c.textMuted, textTransform: 'uppercase' },
    nameInput: { flex: 1, minWidth: 0, fontSize: 14, color: c.text, paddingVertical: 6, paddingHorizontal: 6, borderRadius: 6 },
    weekBox: { width: 118, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
    arrow: { fontSize: 20, color: c.link, paddingHorizontal: 4 },
    weekText: { fontSize: 13, fontWeight: '600', color: c.text },
    pctInput: { width: 52, textAlign: 'center', fontSize: 14, color: c.text, borderWidth: 1, borderColor: c.border, borderRadius: 6, paddingVertical: 5, backgroundColor: c.background },
    taskBtn: { paddingHorizontal: 6, paddingVertical: 2, borderRadius: 8, backgroundColor: c.surfaceAlt },
    taskBtnText: { fontSize: 13, color: c.text, fontWeight: '600' },
    rowActions: { width: 140, alignItems: 'center', flexDirection: 'row', justifyContent: 'flex-end', gap: 12 },
    act: { fontSize: 16, color: c.text },
  });
}
