// Friday review: 1) decide on stale tasks, 2) projects you manage: missing next
// actions and phases at risk, 3) checkpoint of the week's objectives (achieved
// or not, and why) with the frozen plan vs what was done, 4) objectives for the
// next two weeks, 5) the email text to copy.
// Same data as the connector's list_objectives / get_plan_vs_done /
// list_stale_tasks / get_plan_email.
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { RiskBadge } from '../components/RiskBadge';
import { showAlert } from '../lib/alert';
import { formatDateDMY, formatHours } from '../lib/format';
import {
  addDaysKey,
  comparePlan,
  createObjective,
  deleteObjective,
  listStaleTasks,
  loadBaseline,
  loadCompletions,
  loadObjectives,
  loggedSecondsByTask,
  objectiveProgress,
  shortDate,
  updateObjective,
  weekOf,
  type Baseline,
  type CompareRow,
  type StaleTask,
  type WeeklyObjective,
} from '../lib/fridayReview';
import { isMeeting } from '../lib/meetings';
import { effectiveCategory } from '../lib/categories';
import { STATUS_LABEL_PT, planEmailHtml, planEmailText, type PlanEmailInput } from '../lib/planEmail';
import { loadWeekPlan } from '../lib/weekPlans';
import type { PlanDay } from '../lib/planner';
import {
  NEXT_ACTION_PROBLEM_TEXT,
  isManaged,
  loadPhases,
  nextActionCandidates,
  nextActionProblem,
  phaseStatuses,
  riskText,
  type ProjectPhase,
} from '../lib/projectPlan';
import { listProjects, listTasks, updateProject, updateTask } from '../lib/queries';
import { useRemoteRefresh } from '../lib/remoteChanges';
import { useThemeColors, type ThemeColors } from '../lib/theme';
import type { Project, Task } from '../lib/types';
import { useSession } from '../lib/useSession';
import { fromDateKey, startOfWeek, toDateKey, type WorkSettings } from '../lib/workCalendar';
import { getCachedWorkSettings, loadWorkSettings } from '../lib/workSettings';

const isOpen = (t: Task) => t.status === 'not_started' || t.status === 'in_progress';

export default function FridayReviewScreen() {
  const db = useSQLiteContext();
  const router = useRouter();
  const c = useThemeColors();
  const styles = useMemo(() => createStyles(c), [c]);
  const { session } = useSession();
  const userId = session?.user.id;
  const params = useLocalSearchParams<{ week?: string }>();

  const [week, setWeek] = useState(() =>
    params.week && /^\d{4}-\d{2}-\d{2}$/.test(params.week) ? weekOf(params.week) : toDateKey(startOfWeek(new Date()))
  );
  const [loading, setLoading] = useState(true);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [objectives, setObjectives] = useState<WeeklyObjective[]>([]);
  const [stale, setStale] = useState<StaleTask[]>([]);
  const [staleDays, setStaleDays] = useState(14);
  const [baseline, setBaseline] = useState<Baseline | null>(null);
  const [completions, setCompletions] = useState<Map<string, string>>(new Map());
  const [logged, setLogged] = useState<Map<string, number>>(new Map());
  const [showCompare, setShowCompare] = useState(false);
  const [editing, setEditing] = useState<string | null>(null); // objective id or 'new:<week>'
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [copied, setCopied] = useState(false);
  // Saved plans of the next two weeks (daily overview in the email).
  const [nextPlans, setNextPlans] = useState<Record<string, PlanDay[] | undefined>>({});
  const [phases, setPhases] = useState<ProjectPhase[]>([]);
  const [settings, setSettings] = useState<WorkSettings>(getCachedWorkSettings());
  const [pickingNext, setPickingNext] = useState<string | null>(null);

  const weekEndIso = fromDateKey(addDaysKey(week, 7)).toISOString();

  const reload = useCallback(async () => {
    if (!userId) return;
    const [taskRows, projectRows] = await Promise.all([listTasks(db), listProjects(db)]);
    setTasks(taskRows);
    setProjects(projectRows);
    const start = fromDateKey(week).toISOString();
    const end = fromDateKey(addDaysKey(week, 7)).toISOString();
    const [objs, staleRes, base, secs, phaseRows, ws] = await Promise.all([
      loadObjectives(userId, week, addDaysKey(week, 14)),
      listStaleTasks(db, userId, { tasks: taskRows, projects: projectRows }),
      loadBaseline(userId, week),
      loggedSecondsByTask(db, start, end),
      loadPhases(userId),
      loadWorkSettings(userId),
    ]);
    setPhases(phaseRows);
    setSettings(ws);
    setObjectives(objs);
    const nextWeeks = [addDaysKey(week, 7), addDaysKey(week, 14)];
    Promise.all(nextWeeks.map((w) => loadWeekPlan(userId, w).catch(() => null))).then((plans) =>
      setNextPlans(Object.fromEntries(nextWeeks.map((w, i) => [w, plans[i]?.days])))
    );
    setReasons(Object.fromEntries(objs.map((o) => [o.id, o.reason ?? ''])));
    setStale(staleRes.stale);
    setStaleDays(staleRes.days);
    setBaseline(base);
    setLogged(secs);
    const plannedIds = base ? [...new Set([...base.days.flatMap((d) => d.items.map((i) => i.task_id)), ...base.overflow.map((i) => i.task_id)])] : [];
    setCompletions(await loadCompletions(userId, start, end, plannedIds).catch(() => new Map()));
    setLoading(false);
  }, [db, userId, week]);

  useRemoteRefresh(reload);
  useFocusEffect(
    useCallback(() => {
      reload();
    }, [reload])
  );

  const tasksById = useMemo(() => new Map(tasks.map((t) => [t.id, t])), [tasks]);
  const projectsById = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);
  const projectName = (id: string | null) => (id ? projectsById.get(id)?.name ?? null : null);

  const comparison = useMemo(
    () => (baseline ? comparePlan({ baseline, tasksById, projectsById, completions, loggedSeconds: logged, weekEndIso }) : null),
    [baseline, tasksById, projectsById, completions, logged, weekEndIso]
  );

  const phasesById = useMemo(() => new Map(phases.map((p) => [p.id, p])), [phases]);
  const phaseName = (id: string | null | undefined) => (id ? phasesById.get(id)?.name ?? null : null);
  const emailInput = useMemo<PlanEmailInput>(
    () => ({
      weekStart: week,
      objectives,
      plans: nextPlans,
      projectName,
      phaseName,
      isWorkProject: (id) => projectsById.get(id)?.kind !== 'personal',
      task: (id) => {
        const t = tasksById.get(id);
        return t ? { project_id: t.project_id, category: effectiveCategory(t), meeting: isMeeting(t) } : undefined;
      },
    }),
    [week, objectives, nextPlans, projectsById, phasesById, tasksById] // eslint-disable-line react-hooks/exhaustive-deps
  );
  const emailText = useMemo(() => planEmailText(emailInput), [emailInput]);
  const managed = useMemo(() => projects.filter((p) => p.kind === 'work' && isManaged(p)), [projects]);
  const statuses = useMemo(() => phaseStatuses({ phases, tasks, projects, settings }), [phases, tasks, projects, settings]);

  async function run(fn: () => Promise<unknown>) {
    try {
      await fn();
    } catch (err) {
      showAlert('Could not save', err instanceof Error ? err.message : String(err));
    }
    reload();
  }

  // ---------- stale decisions ----------
  const nextMonday = addDaysKey(toDateKey(startOfWeek(new Date())), 7);
  function staleAction(t: Task, kind: 'keep' | 'next_week' | 'due' | 'drop') {
    if (kind === 'drop') {
      showAlert(`Drop "${t.title}"?`, 'It is marked as cancelled.', [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Drop', style: 'destructive', onPress: () => run(() => updateTask(db, t.id, { status: 'cancelled' })) },
      ]);
      return;
    }
    if (kind === 'keep') run(() => updateTask(db, t.id, { status: t.status })); // touches it: the clock starts again
    if (kind === 'next_week') run(() => updateTask(db, t.id, { pinned_week: nextMonday }));
    if (kind === 'due') run(() => updateTask(db, t.id, { due_date: addDaysKey(nextMonday, 4) }));
  }

  // ---------- objectives ----------
  function setStatus(o: WeeklyObjective, status: 'achieved' | 'in_progress' | 'blocked') {
    const next = o.status === status ? null : status;
    setObjectives((list) => list.map((x) => (x.id === o.id ? { ...x, status: next } : x)));
    run(() => updateObjective(userId!, o.id, { status: next, ...(next === 'achieved' ? { reason: null } : {}) }));
  }

  function saveReason(o: WeeklyObjective) {
    const text = (reasons[o.id] ?? '').trim() || null;
    if (text === (o.reason ?? null)) return;
    setObjectives((list) => list.map((x) => (x.id === o.id ? { ...x, reason: text } : x)));
    run(() => updateObjective(userId!, o.id, { reason: text }));
  }

  function carryOver(o: WeeklyObjective) {
    const target = addDaysKey(o.week_start, 7);
    if (objectives.some((x) => x.week_start === target && x.title.trim().toLowerCase() === o.title.trim().toLowerCase())) {
      showAlert('Already there', `"${o.title}" is already in the week of ${shortDate(target)}.`);
      return;
    }
    run(() => createObjective(userId!, { week_start: target, title: o.title, project_id: o.project_id, phase_id: o.phase_id ?? null, task_ids: o.task_ids.filter((id) => { const t = tasksById.get(id); return t && isOpen(t); }) }));
  }

  function confirmDelete(o: WeeklyObjective) {
    showAlert(`Delete "${o.title}"?`, undefined, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: () => { setEditing(null); run(() => deleteObjective(userId!, o.id)); } },
    ]);
  }

  async function copyEmail() {
    if (Platform.OS === 'web' && typeof navigator !== 'undefined' && navigator.clipboard) {
      try {
        const ClipboardItemCtor = (globalThis as { ClipboardItem?: new (items: Record<string, Blob>) => unknown }).ClipboardItem;
        if (ClipboardItemCtor && navigator.clipboard.write) {
          // Rich copy: objectives keep their green / yellow / red highlight in Outlook.
          await navigator.clipboard.write([
            new ClipboardItemCtor({
              'text/html': new Blob([planEmailHtml(emailInput)], { type: 'text/html' }),
              'text/plain': new Blob([emailText], { type: 'text/plain' }),
            }) as ClipboardItem,
          ]);
        } else {
          await navigator.clipboard.writeText(emailText);
        }
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
        return;
      } catch {
        // fall through
      }
    }
    showAlert('Copy by hand', 'Select the text above and copy it.');
  }

  // ---------- rendering ----------
  const thisWeek = toDateKey(startOfWeek(new Date()));
  const weekTitle = week === thisWeek ? 'This week' : week === addDaysKey(thisWeek, -7) ? 'Last week' : week === addDaysKey(thisWeek, 7) ? 'Next week' : null;

  function renderObjective(o: WeeklyObjective, review: boolean) {
    if (editing === o.id) {
      return (
        <ObjectiveEditor
          key={o.id}
          objective={o}
          projects={projects}
          tasks={tasks}
          phases={phases}
          styles={styles}
          c={c}
          onCancel={() => setEditing(null)}
          onDelete={() => confirmDelete(o)}
          onSave={(fields) => {
            setEditing(null);
            run(() => updateObjective(userId!, o.id, fields));
          }}
        />
      );
    }
    const p = o.project_id ? projectsById.get(o.project_id) : null;
    const prog = objectiveProgress(o, tasksById);
    return (
      <View key={o.id} style={styles.objective}>
        <Pressable onPress={() => setEditing(o.id)}>
          <Text style={styles.objTitle}>{o.title}</Text>
          <View style={styles.metaRow}>
            {p && <View style={[styles.dot, { backgroundColor: p.color }]} />}
            <Text style={styles.meta}>
              {[p?.name, phaseName(o.phase_id) ? `phase: ${phaseName(o.phase_id)}` : null, prog.total ? `${prog.done} of ${prog.total} linked task${prog.total === 1 ? '' : 's'} done` : 'no linked tasks'].filter(Boolean).join(' · ')}
            </Text>
          </View>
        </Pressable>
        {review && (
          <>
            <View style={styles.chips}>
              {(['achieved', 'in_progress', 'blocked'] as const).map((st) => (
                <Pressable key={st} style={[styles.chip, o.status === st && styles[st]]} onPress={() => setStatus(o, st)}>
                  <Text style={[styles.chipText, o.status === st && (st === 'in_progress' ? styles.chipOnTextDark : styles.chipOnText)]}>
                    {st === 'achieved' ? '🟢' : st === 'in_progress' ? '🟡' : '🔴'} {STATUS_LABEL_PT[st]}
                  </Text>
                </Pressable>
              ))}
            </View>
            {(o.status === 'in_progress' || o.status === 'blocked') && (
              <>
                <TextInput
                  style={[styles.input, { marginTop: 8 }]}
                  value={reasons[o.id] ?? ''}
                  onChangeText={(v) => setReasons((r) => ({ ...r, [o.id]: v }))}
                  onBlur={() => saveReason(o)}
                  onSubmitEditing={() => saveReason(o)}
                  placeholder={o.status === 'blocked' ? 'What is blocking it? (goes in the email)' : 'Why not finished? (goes in the email)'}
                  placeholderTextColor={c.textMuted}
                />
                <Pressable hitSlop={6} onPress={() => carryOver(o)} style={{ marginTop: 8 }}>
                  <Text style={styles.link}>↪ Carry to next week</Text>
                </Pressable>
              </>
            )}
          </>
        )}
      </View>
    );
  }

  function renderWeekObjectives(w: string, review: boolean) {
    const list = objectives.filter((o) => o.week_start === w);
    const adding = editing === `new:${w}`;
    return (
      <View>
        {list.length === 0 && !adding && <Text style={styles.empty}>No objectives yet.</Text>}
        {list.map((o) => renderObjective(o, review))}
        {adding ? (
          <ObjectiveEditor
            projects={projects}
            tasks={tasks}
            phases={phases}
            styles={styles}
            c={c}
            onCancel={() => setEditing(null)}
            onSave={(fields) => {
              setEditing(null);
              if (fields.title?.trim()) run(() => createObjective(userId!, { week_start: w, title: fields.title!, project_id: fields.project_id, phase_id: fields.phase_id, task_ids: fields.task_ids }));
            }}
          />
        ) : (
          <Pressable hitSlop={6} onPress={() => setEditing(`new:${w}`)} style={{ marginTop: 10 }}>
            <Text style={styles.link}>+ Add objective</Text>
          </Pressable>
        )}
      </View>
    );
  }

  function compareGroup(title: string, rows: CompareRow[], showPlanned: boolean) {
    return (
      <View style={{ marginTop: 10 }}>
        <Text style={styles.groupTitle}>
          {title} · {rows.length}
        </Text>
        {rows.length === 0 && <Text style={styles.meta}>None.</Text>}
        {rows.map((r) => {
          const p = r.project_id ? projectsById.get(r.project_id) : null;
          return (
            <Pressable key={r.task_id} style={styles.compareRow} onPress={() => router.push(`/task/${r.task_id}`)}>
              {p && <View style={[styles.dot, { backgroundColor: p.color }]} />}
              <Text style={styles.compareTitle} numberOfLines={1}>
                {r.title}
              </Text>
              <Text style={styles.meta}>
                {showPlanned ? `${formatHours(r.planned_hours)} planned · ` : ''}
                {formatHours(r.logged_hours)} logged
              </Text>
            </Pressable>
          );
        })}
      </View>
    );
  }

  if (loading) {
    return (
      <View style={[styles.container, { alignItems: 'center', justifyContent: 'center' }]}>
        <ActivityIndicator />
      </View>
    );
  }

  const next1 = addDaysKey(week, 7);
  const next2 = addDaysKey(week, 14);

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      <View style={styles.weekNav}>
        <Pressable hitSlop={12} onPress={() => setWeek(addDaysKey(week, -7))}>
          <Text style={styles.navArrow}>‹</Text>
        </Pressable>
        <Text style={styles.weekLabel}>
          {weekTitle ? `${weekTitle} · ` : ''}week of {formatDateDMY(week).slice(0, 5)}
        </Text>
        <Pressable hitSlop={12} onPress={() => setWeek(addDaysKey(week, 7))}>
          <Text style={styles.navArrow}>›</Text>
        </Pressable>
      </View>

      {/* 1. Stale tasks */}
      <Text style={styles.step}>1 · Stale tasks</Text>
      <Text style={styles.helper}>
        Work tasks untouched for {staleDays}+ days, with no due date or one already passed. Decide on each before
        planning. (Change the {staleDays} days in Settings.)
      </Text>
      {stale.length === 0 ? (
        <Text style={styles.good}>✓ Nothing stale.</Text>
      ) : (
        stale.map(({ task: t, daysUntouched }) => {
          const p = projectsById.get(t.project_id);
          return (
            <View key={t.id} style={styles.staleRow}>
              <Pressable onPress={() => router.push(`/task/${t.id}`)}>
                <Text style={styles.objTitle}>{t.title}</Text>
                <View style={styles.metaRow}>
                  {p && <View style={[styles.dot, { backgroundColor: p.color }]} />}
                  <Text style={styles.meta}>
                    {[p?.name, `untouched ${daysUntouched} days`, t.due_date ? `was due ${formatDateDMY(t.due_date)}` : null].filter(Boolean).join(' · ')}
                  </Text>
                </View>
              </Pressable>
              <View style={styles.chips}>
                <Pressable style={styles.chip} onPress={() => staleAction(t, 'keep')}>
                  <Text style={styles.chipText}>Keep</Text>
                </Pressable>
                <Pressable style={styles.chip} onPress={() => staleAction(t, 'next_week')}>
                  <Text style={styles.chipText}>📌 Next week</Text>
                </Pressable>
                <Pressable style={styles.chip} onPress={() => staleAction(t, 'due')}>
                  <Text style={styles.chipText}>Due {shortDate(addDaysKey(nextMonday, 4))}</Text>
                </Pressable>
                <Pressable style={styles.chip} onPress={() => router.push(`/task/${t.id}`)}>
                  <Text style={styles.chipText}>Break down…</Text>
                </Pressable>
                <Pressable style={styles.chip} onPress={() => staleAction(t, 'drop')}>
                  <Text style={[styles.chipText, { color: c.danger }]}>Drop</Text>
                </Pressable>
              </View>
            </View>
          );
        })
      )}

      {/* 2. Projects you manage */}
      <Text style={styles.step}>2 · Projects you manage</Text>
      {managed.length === 0 ? (
        <Pressable hitSlop={6} onPress={() => router.push('/project-plans')}>
          <Text style={styles.helper}>
            None yet. When you're the project manager for a client, turn it on in <Text style={styles.link}>Project plans →</Text>
          </Text>
        </Pressable>
      ) : (
        <>
          <Text style={styles.helper}>Each one needs a next action. Phases whose date is at risk are shown here too.</Text>
          {managed.map((p) => {
            const problem = nextActionProblem(p, tasksById);
            const next = p.next_action_task_id ? tasksById.get(p.next_action_task_id) : undefined;
            const risky = phases
              .filter((ph) => ph.project_id === p.id)
              .map((ph) => statuses.get(ph.id)!)
              .filter((st) => st && (st.level === 'at_risk' || st.level === 'tight' || st.level === 'overdue'));
            const picking = pickingNext === p.id;
            const candidates = nextActionCandidates(p, tasks).filter((t) => t.id !== p.next_action_task_id);
            return (
              <View key={p.id} style={styles.staleRow}>
                <View style={styles.metaRow}>
                  <View style={[styles.dot, { backgroundColor: p.color }]} />
                  <Text style={styles.objTitle}>{p.name}</Text>
                </View>
                {problem ? (
                  <Text style={[styles.meta, { color: c.danger, marginTop: 4, fontSize: 13 }]}>
                    ⚠ {p.name} {NEXT_ACTION_PROBLEM_TEXT[problem]}
                    {problem !== 'missing' && next ? ` ("${next.title}")` : ''}.
                  </Text>
                ) : (
                  <Text style={[styles.meta, { marginTop: 4, fontSize: 13 }]}>✓ Next: {next?.title}</Text>
                )}
                {problem &&
                  (picking ? (
                    <View style={{ marginTop: 4 }}>
                      {candidates.map((t) => (
                        <Pressable
                          key={t.id}
                          style={styles.linkedRow}
                          onPress={() => {
                            setPickingNext(null);
                            run(() => updateProject(db, p.id, { next_action_task_id: t.id }));
                          }}
                        >
                          <Text style={styles.compareTitle} numberOfLines={1}>
                            → {t.title}
                            {t.waiting_on ? ` · waiting on ${t.waiting_on}` : ''}
                          </Text>
                        </Pressable>
                      ))}
                      {candidates.length === 0 && <Text style={styles.meta}>No other open tasks.</Text>}
                    </View>
                  ) : null)}
                {problem && (
                  <View style={styles.chips}>
                    {!picking && (
                      <Pressable style={styles.chip} onPress={() => setPickingNext(p.id)}>
                        <Text style={styles.chipText}>Pick a task</Text>
                      </Pressable>
                    )}
                    <Pressable
                      style={styles.chip}
                      onPress={() => router.push({ pathname: '/new-task', params: { prefillProjectId: p.id, nextAction: '1' } })}
                    >
                      <Text style={styles.chipText}>+ New task (e.g. chase the client)</Text>
                    </Pressable>
                  </View>
                )}
                {risky.map((st) => (
                  <View key={st.phase.id} style={[styles.metaRow, { marginTop: 6 }]}>
                    <RiskBadge level={st.level} styles={styles} />
                    <Text style={[styles.meta, { flex: 1 }]}>
                      {st.phase.name}: {riskText(st)}
                    </Text>
                  </View>
                ))}
              </View>
            );
          })}
          <Pressable hitSlop={6} onPress={() => router.push('/project-plans')} style={{ marginTop: 8 }}>
            <Text style={styles.link}>🧭 Project plans →</Text>
          </Pressable>
        </>
      )}

      {/* 3. Checkpoint */}
      <Text style={styles.step}>3 · Checkpoint: week of {shortDate(week)}</Text>
      <Text style={styles.helper}>Light each objective: 🟢 done, 🟡 in progress (say why it isn't finished), 🔴 blocked or not started (say what blocks it).</Text>
      {renderWeekObjectives(week, true)}

      <Pressable style={styles.compareHeader} onPress={() => setShowCompare((v) => !v)}>
        <Text style={styles.groupTitle}>
          📋 Planned vs done
          {comparison ? `: ${comparison.plannedDone.length} of ${comparison.plannedDone.length + comparison.plannedNotDone.length} planned tasks done` : ''}
        </Text>
        <Text style={styles.link}>{showCompare ? 'Hide' : 'Show'}</Text>
      </Pressable>
      {showCompare &&
        (comparison && baseline ? (
          <View>
            <Text style={styles.meta}>
              Compared with the plan frozen on {new Date(baseline.frozen_at).toLocaleString('pt-PT', { dateStyle: 'short', timeStyle: 'short' })}.
            </Text>
            {compareGroup('Planned and done', comparison.plannedDone, true)}
            {compareGroup('Planned, not done', comparison.plannedNotDone, true)}
            {compareGroup('Done, not planned', comparison.doneNotPlanned, false)}
          </View>
        ) : (
          <Text style={styles.empty}>No plan was saved for this week, so there's nothing to compare.</Text>
        ))}

      {/* 4. Next two weeks */}
      <Text style={styles.step}>4 · Objectives for the next two weeks</Text>
      {[next1, next2].map((w) => (
        <View key={w} style={{ marginBottom: 12 }}>
          <View style={styles.weekHeader}>
            <Text style={styles.groupTitle}>Week of {shortDate(w)}</Text>
            <Pressable hitSlop={6} onPress={() => router.push({ pathname: '/plan-week', params: { week: w } })}>
              <Text style={styles.link}>Plan this week →</Text>
            </Pressable>
          </View>
          {renderWeekObjectives(w, false)}
        </View>
      ))}

      {/* 5. Email */}
      <Text style={styles.step}>5 · Email text</Text>
      <Text style={styles.helper}>In Portuguese, ready for your email. Copying keeps the green / yellow / red highlights when you paste into Outlook. The daily part comes from the saved plans of the next two weeks. The app doesn't send it.</Text>
      <View style={styles.emailBox}>
        <Text selectable style={styles.emailText}>
          {emailText}
        </Text>
      </View>
      <Pressable style={styles.primaryBtn} onPress={copyEmail}>
        <Text style={styles.primaryText}>{copied ? '✓ Copied' : 'Copy email text'}</Text>
      </Pressable>
    </ScrollView>
  );
}

// ---------- objective editor ----------

type Styles = ReturnType<typeof createStyles>;

function ObjectiveEditor(props: {
  objective?: WeeklyObjective;
  projects: Project[];
  tasks: Task[];
  phases: ProjectPhase[];
  styles: Styles;
  c: ThemeColors;
  onSave: (fields: { title?: string; project_id: string | null; phase_id: string | null; task_ids: string[] }) => void;
  onCancel: () => void;
  onDelete?: () => void;
}) {
  const { objective, projects, tasks, styles, c } = props;
  const [title, setTitle] = useState(objective?.title ?? '');
  const [projectId, setProjectId] = useState<string | null>(objective?.project_id ?? null);
  const [taskIds, setTaskIds] = useState<string[]>(objective?.task_ids ?? []);
  const [phaseId, setPhaseId] = useState<string | null>(objective?.phase_id ?? null);
  const project = projects.find((p) => p.id === projectId);
  const projectPhases = isManaged(project) ? props.phases.filter((ph) => ph.project_id === projectId && (!ph.done || ph.id === phaseId)) : [];
  const validPhase = projectPhases.some((ph) => ph.id === phaseId) ? phaseId : null;
  const [picking, setPicking] = useState(false);
  const [search, setSearch] = useState('');

  const workProjects = projects.filter((p) => !p.is_closed && p.kind !== 'personal');
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const q = search.trim().toLowerCase();
  const candidates = tasks
    .filter((t) => isOpen(t) && !isMeeting(t) && !taskIds.includes(t.id))
    .filter((t) => (projectId ? t.project_id === projectId : workProjects.some((p) => p.id === t.project_id)))
    .filter((t) => !q || t.title.toLowerCase().includes(q))
    .slice(0, 30);

  return (
    <View style={styles.editor}>
      <TextInput
        style={styles.input}
        value={title}
        onChangeText={setTitle}
        placeholder="Objective, e.g. Close the traceability issue"
        placeholderTextColor={c.textMuted}
        autoFocus={!objective}
      />
      <Text style={styles.fieldLabel}>Project (optional)</Text>
      <View style={styles.chips}>
        <Pressable style={[styles.chip, !projectId && styles.chipOn]} onPress={() => setProjectId(null)}>
          <Text style={[styles.chipText, !projectId && styles.chipOnText]}>None</Text>
        </Pressable>
        {workProjects.map((p) => (
          <Pressable key={p.id} style={[styles.chip, projectId === p.id && styles.chipOn]} onPress={() => setProjectId(p.id)}>
            <Text style={[styles.chipText, projectId === p.id && styles.chipOnText]}>{p.name}</Text>
          </Pressable>
        ))}
      </View>
      {projectPhases.length > 0 && (
        <>
          <Text style={styles.fieldLabel}>Phase it advances (optional)</Text>
          <View style={styles.chips}>
            <Pressable style={[styles.chip, !validPhase && styles.chipOn]} onPress={() => setPhaseId(null)}>
              <Text style={[styles.chipText, !validPhase && styles.chipOnText]}>None</Text>
            </Pressable>
            {projectPhases.map((ph) => (
              <Pressable key={ph.id} style={[styles.chip, validPhase === ph.id && styles.chipOn]} onPress={() => setPhaseId(ph.id)}>
                <Text style={[styles.chipText, validPhase === ph.id && styles.chipOnText]}>{ph.name}</Text>
              </Pressable>
            ))}
          </View>
        </>
      )}
      <Text style={styles.fieldLabel}>Linked tasks</Text>
      {taskIds.length === 0 && <Text style={styles.meta}>None.</Text>}
      {taskIds.map((id) => (
        <View key={id} style={styles.linkedRow}>
          <Text style={styles.compareTitle} numberOfLines={1}>
            {byId.get(id)?.status === 'done' ? '✓ ' : ''}
            {byId.get(id)?.title ?? '(deleted task)'}
          </Text>
          <Pressable hitSlop={8} onPress={() => setTaskIds(taskIds.filter((x) => x !== id))}>
            <Text style={[styles.link, { color: c.danger }]}>✕</Text>
          </Pressable>
        </View>
      ))}
      {picking ? (
        <View style={{ marginTop: 6 }}>
          <TextInput
            style={styles.input}
            value={search}
            onChangeText={setSearch}
            placeholder="Search open tasks"
            placeholderTextColor={c.textMuted}
          />
          {candidates.map((t) => (
            <Pressable key={t.id} style={styles.linkedRow} onPress={() => setTaskIds([...taskIds, t.id])}>
              <Text style={styles.compareTitle} numberOfLines={1}>
                + {t.title}
              </Text>
            </Pressable>
          ))}
          {candidates.length === 0 && <Text style={styles.meta}>No open tasks match.</Text>}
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
        <Pressable
          style={styles.primaryBtnSmall}
          disabled={!title.trim()}
          onPress={() => props.onSave({ title: title.trim(), project_id: projectId, phase_id: validPhase, task_ids: taskIds })}
        >
          <Text style={styles.primaryText}>Save</Text>
        </Pressable>
        <Pressable style={styles.chip} onPress={props.onCancel}>
          <Text style={styles.chipText}>Cancel</Text>
        </Pressable>
        {props.onDelete && (
          <Pressable style={styles.chip} onPress={props.onDelete}>
            <Text style={[styles.chipText, { color: c.danger }]}>Delete</Text>
          </Pressable>
        )}
      </View>
    </View>
  );
}

function createStyles(c: ThemeColors) {
  return StyleSheet.create({
    container: { flex: 1, backgroundColor: c.background },
    content: { padding: 16, paddingBottom: 64, width: '100%', maxWidth: 720, alignSelf: 'center' },
    weekNav: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 },
    navArrow: { fontSize: 26, color: c.text, paddingHorizontal: 8 },
    weekLabel: { fontSize: 15, fontWeight: '600', color: c.text },
    step: { fontSize: 17, fontWeight: '700', color: c.text, marginTop: 24, marginBottom: 4 },
    helper: { fontSize: 13, color: c.textSecondary, marginBottom: 8, lineHeight: 18 },
    good: { fontSize: 14, color: c.textSecondary },
    empty: { fontSize: 14, color: c.textMuted, marginVertical: 4 },
    objective: { paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: c.border },
    staleRow: { paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: c.border },
    objTitle: { fontSize: 15, fontWeight: '500', color: c.text },
    metaRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 2 },
    dot: { width: 8, height: 8, borderRadius: 4 },
    meta: { fontSize: 12, color: c.textMuted },
    chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 },
    chip: { borderWidth: 1, borderColor: c.border, borderRadius: 14, paddingHorizontal: 10, paddingVertical: 5 },
    chipOn: { backgroundColor: c.accent, borderColor: c.accent },
    achieved: { backgroundColor: '#059669', borderColor: '#059669' },
    in_progress: { backgroundColor: '#FACC15', borderColor: '#FACC15' },
    blocked: { backgroundColor: c.danger, borderColor: c.danger },
    chipOnTextDark: { color: '#111111', fontWeight: '600' },
    chipText: { fontSize: 13, color: c.text },
    chipOnText: { color: '#ffffff', fontWeight: '600' },
    link: { fontSize: 13, color: c.link, fontWeight: '500' },
    input: {
      fontSize: 15,
      paddingHorizontal: 10,
      paddingVertical: 7,
      borderRadius: 8,
      borderWidth: 1,
      borderColor: c.border,
      color: c.text,
    },
    fieldLabel: { fontSize: 12, fontWeight: '600', color: c.textSecondary, marginTop: 10 },
    editor: { padding: 12, marginVertical: 8, borderRadius: 10, backgroundColor: c.surface, borderWidth: 1, borderColor: c.border },
    linkedRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 5 },
    compareHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 16 },
    groupTitle: { fontSize: 14, fontWeight: '600', color: c.text },
    compareRow: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 4 },
    compareTitle: { flex: 1, fontSize: 14, color: c.text },
    weekHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 6 },
    emailBox: { padding: 12, borderRadius: 10, backgroundColor: c.surface, borderWidth: 1, borderColor: c.border },
    emailText: { fontSize: 14, color: c.text, lineHeight: 20 },
    primaryBtn: { backgroundColor: c.accent, borderRadius: 10, paddingVertical: 12, alignItems: 'center', marginTop: 12 },
    primaryBtnSmall: { backgroundColor: c.accent, borderRadius: 14, paddingHorizontal: 14, paddingVertical: 6 },
    primaryText: { color: c.accentText, fontWeight: '700', fontSize: 14 },
    badge: { borderRadius: 8, paddingHorizontal: 6, paddingVertical: 2 },
    badgeText: { fontSize: 11, fontWeight: '600', color: c.text },
  });
}
