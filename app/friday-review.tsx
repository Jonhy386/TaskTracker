// Friday review, one step per screen (Back / Next at the bottom):
// 1) decide on stale tasks, 2) slipped tasks: planned this week, not done (Ignore = still coming this week), one
// card at a time (Next week / New estimate / Waiting / Drop; a choice on a task
// linked to an objective lights it and writes its reason), 3) projects you
// manage that need something (missing next action, phases at risk; hidden when
// you manage none), 4) light this week's objectives, with plan vs done folded
// away, 5) suggest pulling from Outlook (only when it has something new; manual: Review & import / Skip),
// 6) objectives for the next two weeks, 7) plan each of those weeks (opens Plan my week; skippable), 8) copy the email. Kept short on purpose: no helper paragraphs.
// Same data as the connector's list_objectives / get_plan_vs_done /
// list_stale_tasks / get_plan_email.
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import React, { useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { PhasePicker, phasePath } from '../components/PhasePicker';
import { RecoverObjectives } from '../components/RecoverObjectives';
import { RiskBadge } from '../components/RiskBadge';
import { showAlert } from '../lib/alert';
import { formatDateDMY, formatHours } from '../lib/format';
import {
  addDaysKey,
  comparePlan,
  doneThisWeek,
  fetchOutlookChanges,
  type OutlookChanges,
  createObjective,
  deleteObjective,
  listStaleTasks,
  loadBaseline,
  loadCompletions,
  loadObjectives,
  loggedSecondsByTask,
  objectiveProgress,
  PICK_FOLD,
  pickerGroups,
  shortDate,
  updateObjective,
  weekOf,
  type Baseline,
  type CompareRow,
  type StaleTask,
  type WeeklyObjective,
} from '../lib/fridayReview';
import { isMeeting } from '../lib/meetings';
import { currentEstimate, estimateFields } from '../lib/estimate';
import {
  loadSlipDecisions,
  objectiveUpdatesForSlip,
  saveSlipDecisions,
  slippedTasks,
  type SlipDecision,
  type SlipDecisions,
  type SlipKind,
} from '../lib/slipped';
import { effectiveCategory } from '../lib/categories';
import { STATUS_LABEL_PT, isoWeek, planEmailHtml, planEmailText, type PlanEmailInput } from '../lib/planEmail';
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
  const [step, setStep] = useState(0);
  const [openStale, setOpenStale] = useState<string | null>(null);
  // Saved plans of the next two weeks (daily overview in the email).
  const [nextPlans, setNextPlans] = useState<Record<string, PlanDay[] | undefined>>({});
  const [phases, setPhases] = useState<ProjectPhase[]>([]);
  const [settings, setSettings] = useState<WorkSettings>(getCachedWorkSettings());
  const [pickingNext, setPickingNext] = useState<string | null>(null);
  const [slipDecisions, setSlipDecisions] = useState<SlipDecisions>({});
  const [slipAt, setSlipAt] = useState<string | null>(null); // task id of the card on screen
  const [slipMode, setSlipMode] = useState<'estimate' | 'waiting' | null>(null);
  const [slipInput, setSlipInput] = useState('');
  // Outlook suggestion: null = nothing new, feed failed or not set up (step is skipped).
  const [outlook, setOutlook] = useState<OutlookChanges | null>(null);
  const token = session?.access_token;

  const weekEndIso = fromDateKey(addDaysKey(week, 7)).toISOString();

  const reload = useCallback(async () => {
    if (!userId) return;
    const [taskRows, projectRows] = await Promise.all([listTasks(db), listProjects(db)]);
    setTasks(taskRows);
    setProjects(projectRows);
    const start = fromDateKey(week).toISOString();
    const end = fromDateKey(addDaysKey(week, 7)).toISOString();
    const [objs, staleRes, base, secs, phaseRows, ws, slips] = await Promise.all([
      loadObjectives(userId, week, addDaysKey(week, 14)),
      listStaleTasks(db, userId, { tasks: taskRows, projects: projectRows }),
      loadBaseline(userId, week),
      loggedSecondsByTask(db, start, end),
      loadPhases(userId),
      loadWorkSettings(userId),
      loadSlipDecisions(userId, week).catch(() => ({})),
    ]);
    setSlipDecisions(slips);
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

  // Re-checked on every focus, so coming back from the import screen updates (or removes) the step.
  const checkOutlook = useCallback(() => {
    fetchOutlookChanges(token).then(setOutlook);
  }, [token]);

  useRemoteRefresh(reload);
  useFocusEffect(
    useCallback(() => {
      reload();
      checkOutlook();
    }, [reload, checkOutlook])
  );

  const tasksById = useMemo(() => new Map(tasks.map((t) => [t.id, t])), [tasks]);
  const projectsById = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);
  const projectName = (id: string | null) => (id ? projectsById.get(id)?.name ?? null : null);

  const comparison = useMemo(
    () => (baseline ? comparePlan({ baseline, tasksById, projectsById, completions, loggedSeconds: logged, weekEndIso }) : null),
    [baseline, tasksById, projectsById, completions, logged, weekEndIso]
  );

  const doneGroups = useMemo(
    () => doneThisWeek({ week, tasks, projectsById, completions, loggedSeconds: logged, weekEndIso }),
    [week, tasks, projectsById, completions, logged, weekEndIso]
  );
  const doneCount = doneGroups.reduce((n, g) => n + g.rows.length, 0);

  const phasesById = useMemo(() => new Map(phases.map((p) => [p.id, p])), [phases]);
  // Task ids planned in a week (frozen plan for the reviewed week, saved plans
  // for the next two): the task picker lists these first.
  const plannedIn = (w: string): Set<string> => {
    const days = w === week ? baseline?.days : nextPlans[w];
    const ids = (days ?? []).flatMap((d) => d.items.map((i) => i.task_id));
    if (w === week && baseline) ids.push(...baseline.overflow.map((i) => i.task_id));
    return new Set(ids);
  };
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

  // ---------- slipped tasks ----------
  const slipped = useMemo(
    () => (comparison ? slippedTasks(comparison.plannedNotDone, tasksById, slipDecisions) : []),
    [comparison, tasksById, slipDecisions]
  );
  const slipOpen = slipped.filter((t) => !slipDecisions[t.id]);
  const slipCurrent = slipped.find((t) => t.id === slipAt) ?? slipOpen[0] ?? null;
  const knownWaiting = useMemo(
    () => [...new Set(tasks.map((t) => t.waiting_on?.trim()).filter((x): x is string => !!x))].slice(0, 6),
    [tasks]
  );

  async function decideSlip(t: Task, kind: SlipKind, extra: { hours?: number | null; waiting_on?: string | null } = {}) {
    if (!userId) return;
    const nextWeek = addDaysKey(week, 7);
    const previous = slipDecisions[t.id];
    const decision: SlipDecision = { kind, ...extra, at: new Date().toISOString() };
    const reopen = t.status === 'cancelled' ? { status: 'not_started' as const } : {};
    const taskFields =
      kind === 'ignore'
        ? {}
        : kind === 'drop'
        ? { status: 'cancelled' as const }
        : kind === 'next_week'
          ? { ...reopen, pinned_week: nextWeek }
          : kind === 'estimate'
            ? { ...reopen, pinned_week: nextWeek, ...estimateFields(t, extra.hours ?? null) }
            : { ...reopen, waiting_on: extra.waiting_on?.trim() || null, waiting_until: nextWeek };
    const { updates } = objectiveUpdatesForSlip({
      task: t,
      decision,
      previous,
      objectives: objectives.filter((o) => o.week_start === week),
      nextWeekNumber: isoWeek(nextWeek),
    });
    const all = { ...slipDecisions, [t.id]: decision };
    setSlipDecisions(all);
    setObjectives((list) => list.map((o) => {
      const u = updates.find((x) => x.id === o.id);
      return u ? { ...o, status: u.status, reason: u.reason } : o;
    }));
    setSlipMode(null);
    setSlipInput('');
    setSlipAt(slipOpen.find((x) => x.id !== t.id)?.id ?? null);
    await run(async () => {
      if (Object.keys(taskFields).length) await updateTask(db, t.id, taskFields);
      await saveSlipDecisions(userId, week, all);
      for (const u of kind === 'ignore' && !previous ? [] : updates) await updateObjective(userId, u.id, { status: u.status, reason: u.reason });
    });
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
  const weekTitle = week === thisWeek ? 'this week' : week === addDaysKey(thisWeek, -7) ? 'last week' : week === addDaysKey(thisWeek, 7) ? 'next week' : null;
  const STATUS_COLOR = { achieved: '#059669', in_progress: '#FACC15', blocked: c.danger } as const;

  // Move an objective to another planned week (same objective: status, reason and tasks go with it).
  function moveObjective(o: WeeklyObjective, to: string) {
    setObjectives((list) => list.map((x) => (x.id === o.id ? { ...x, week_start: to } : x)));
    run(() => updateObjective(userId!, o.id, { week_start: to }));
  }

  function renderObjective(o: WeeklyObjective, review: boolean) {
    if (editing === o.id) {
      return (
        <ObjectiveEditor
          key={o.id}
          objective={o}
          projects={projects}
          tasks={tasks}
          phases={phases}
          week={o.week_start}
          planned={plannedIn(o.week_start)}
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
    const meta = [p?.name, prog.total ? `${prog.done}/${prog.total}` : null].filter(Boolean).join(' · ');
    return (
      <View key={o.id} style={styles.row}>
        <View style={styles.rowLine}>
          <Pressable style={{ flex: 1 }} onPress={() => setEditing(o.id)}>
            <View style={styles.titleLine}>
              {p && <View style={[styles.dot, { backgroundColor: p.color }]} />}
              <Text style={styles.objTitle} numberOfLines={2}>
                {o.title}
              </Text>
            </View>
            {!!meta && <Text style={styles.meta}>{meta}</Text>}
          </Pressable>
          {!review &&
            [next1, next2]
              .filter((w) => w !== o.week_start)
              .map((w) => (
                <Pressable key={w} hitSlop={6} style={styles.moveChip} onPress={() => moveObjective(o, w)}>
                  <Text style={styles.moveText}>→ W{isoWeek(w)}</Text>
                </Pressable>
              ))}
          {review && (
            <View style={styles.lights}>
              {(['achieved', 'in_progress', 'blocked'] as const).map((st) => (
                <Pressable
                  key={st}
                  hitSlop={4}
                  accessibilityLabel={STATUS_LABEL_PT[st]}
                  onPress={() => setStatus(o, st)}
                  style={[
                    styles.light,
                    { borderColor: STATUS_COLOR[st] },
                    o.status === st && { backgroundColor: STATUS_COLOR[st] },
                    o.status && o.status !== st && { opacity: 0.35 },
                  ]}
                />
              ))}
            </View>
          )}
        </View>
        {review && (o.status === 'in_progress' || o.status === 'blocked') && (
          <View style={styles.reasonLine}>
            <TextInput
              style={[styles.input, { flex: 1 }]}
              value={reasons[o.id] ?? ''}
              onChangeText={(v) => setReasons((r) => ({ ...r, [o.id]: v }))}
              onBlur={() => saveReason(o)}
              onSubmitEditing={() => saveReason(o)}
              placeholder={o.status === 'blocked' ? 'What blocks it?' : 'Why not finished?'}
              placeholderTextColor={c.textMuted}
            />
            <Pressable hitSlop={6} onPress={() => carryOver(o)}>
              <Text style={styles.link}>↪ Next week</Text>
            </Pressable>
          </View>
        )}
      </View>
    );
  }

  function renderWeekObjectives(w: string, review: boolean) {
    const list = objectives.filter((o) => o.week_start === w);
    const adding = editing === `new:${w}`;
    return (
      <View>
        {list.map((o) => renderObjective(o, review))}
        {adding ? (
          <ObjectiveEditor
            projects={projects}
            tasks={tasks}
            phases={phases}
            week={w}
            planned={plannedIn(w)}
            styles={styles}
            c={c}
            onCancel={() => setEditing(null)}
            onSave={(fields) => {
              setEditing(null);
              if (fields.title?.trim()) run(() => createObjective(userId!, { week_start: w, title: fields.title!, project_id: fields.project_id, phase_id: fields.phase_id, task_ids: fields.task_ids }));
            }}
          />
        ) : (
          <Pressable hitSlop={6} onPress={() => setEditing(`new:${w}`)} style={{ paddingTop: 10 }}>
            <Text style={styles.link}>+ Objective</Text>
          </Pressable>
        )}
      </View>
    );
  }

  function compareGroup(title: string, rows: CompareRow[], showPlanned: boolean) {
    if (rows.length === 0) return null;
    return (
      <View style={{ marginTop: 10 }}>
        <Text style={styles.subTitle}>
          {title} · {rows.length}
        </Text>
        {rows.map((r) => {
          const p = r.project_id ? projectsById.get(r.project_id) : null;
          return (
            <Pressable key={r.task_id} style={styles.compareRow} onPress={() => router.push(`/task/${r.task_id}`)}>
              {p && <View style={[styles.dot, { backgroundColor: p.color }]} />}
              <Text style={styles.compareTitle} numberOfLines={1}>
                {r.title}
              </Text>
              <Text style={styles.meta}>
                {showPlanned ? `${formatHours(r.planned_hours)} / ` : ''}
                {formatHours(r.logged_hours)}
              </Text>
            </Pressable>
          );
        })}
      </View>
    );
  }

  const countBadge = (n: number) =>
    n === 0 ? (
      <Text style={styles.allGood}>✓ All clear</Text>
    ) : (
      <View style={styles.countBadge}>
        <Text style={styles.countText}>{n}</Text>
      </View>
    );

  if (loading) {
    return (
      <View style={[styles.container, { alignItems: 'center', justifyContent: 'center' }]}>
        <ActivityIndicator />
      </View>
    );
  }

  const next1 = addDaysKey(week, 7);
  const next2 = addDaysKey(week, 14);
  const dueFriday = addDaysKey(nextMonday, 4);

  // Managed projects: only the ones that need something are shown in full.
  const projectRows = managed.map((p) => {
    const problem = nextActionProblem(p, tasksById);
    const risky = phases
      .filter((ph) => ph.project_id === p.id)
      .map((ph) => statuses.get(ph.id)!)
      .filter((st) => st && (st.level === 'at_risk' || st.level === 'tight' || st.level === 'overdue'));
    return { p, problem, risky };
  });
  const needsAttention = projectRows.filter((r) => r.problem || r.risky.length);
  const onTrack = projectRows.length - needsAttention.length;
  const PROBLEM_SHORT = { missing: 'Nothing next', finished: 'Next action is done', waiting: 'Next action is waiting', locked: 'Next action is locked 🔒' } as const;

  type StepKey = 'done' | 'stale' | 'slipped' | 'projects' | 'checkpoint' | 'outlook' | 'next' | 'plan1' | 'plan2' | 'email';
  const steps: { key: StepKey; label: string }[] = [
    { key: 'done', label: 'Done' },
    { key: 'stale', label: 'Stale tasks' },
    ...(baseline ? [{ key: 'slipped' as const, label: 'Slipped' }] : []),
    ...(managed.length > 0 ? [{ key: 'projects' as const, label: 'Projects' }] : []),
    { key: 'checkpoint', label: `Week ${isoWeek(week)} objectives` },
    ...(outlook ? [{ key: 'outlook' as const, label: 'Outlook' }] : []),
    { key: 'next', label: 'Next 2 weeks' },
    { key: 'plan1', label: `Plan week ${isoWeek(next1)}` },
    { key: 'plan2', label: `Plan week ${isoWeek(next2)}` },
    { key: 'email', label: 'Email' },
  ];
  const stepIndex = Math.min(step, steps.length - 1);
  const current = steps[stepIndex].key;
  const isLast = stepIndex === steps.length - 1;

  const header = (title: string, right?: React.ReactNode) => (
    <View style={styles.cardHeader}>
      <Text style={styles.cardTitle}>{title}</Text>
      {right}
    </View>
  );

  return (
    <View style={styles.container}>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <View style={styles.weekNav}>
          <Pressable hitSlop={12} onPress={() => setWeek(addDaysKey(week, -7))}>
            <Text style={styles.navArrow}>‹</Text>
          </Pressable>
          <View style={{ alignItems: 'center' }}>
            <Text style={styles.weekLabel}>Week {isoWeek(week)}</Text>
            <Text style={styles.meta}>{weekTitle ?? `from ${shortDate(week)}`}</Text>
          </View>
          <Pressable hitSlop={12} onPress={() => setWeek(addDaysKey(week, 7))}>
            <Text style={styles.navArrow}>›</Text>
          </Pressable>
        </View>

        {/* Step indicator: tap a segment to jump */}
        <View style={styles.progress}>
          {steps.map((s, i) => (
            <Pressable
              key={s.key}
              hitSlop={6}
              accessibilityLabel={s.label}
              onPress={() => setStep(i)}
              style={[styles.progressSeg, i <= stepIndex && { backgroundColor: c.accent }]}
            />
          ))}
        </View>
        <Text style={styles.stepCount}>
          Step {stepIndex + 1} of {steps.length}
        </Text>

        {current === 'done' && (
          <View>
            {header(`Done · week ${isoWeek(week)}`, <Text style={styles.meta}>{doneCount}</Text>)}
            {doneGroups.length === 0 && <Text style={styles.meta}>Nothing finished yet.</Text>}
            {doneGroups.map((g) => {
              const p = g.project_id ? projectsById.get(g.project_id) : null;
              return (
                <View key={g.project_id ?? 'none'} style={{ marginTop: 12 }}>
                  <View style={styles.titleLine}>
                    {p && <View style={[styles.dot, { backgroundColor: p.color }]} />}
                    <Text style={styles.subTitle}>
                      {p?.name ?? 'No project'} · {g.rows.length}
                    </Text>
                  </View>
                  {g.rows.map((r) => (
                    <Pressable key={r.task_id} style={styles.compareRow} onPress={() => router.push(`/task/${r.task_id}`)}>
                      <Text style={styles.compareTitle} numberOfLines={1}>
                        {r.meeting ? '👥 ' : ''}
                        {r.title}
                        {r.times > 1 ? ` ×${r.times}` : ''}
                      </Text>
                      {r.logged_hours > 0 && <Text style={styles.meta}>{formatHours(r.logged_hours)}</Text>}
                    </Pressable>
                  ))}
                </View>
              );
            })}
          </View>
        )}

        {current === 'stale' && (
          <View>
            {header('Stale tasks', countBadge(stale.length))}
            {stale.length > 0 && <Text style={styles.hint}>Tap one to decide.</Text>}
            {stale.map(({ task: t, daysUntouched }) => {
              const p = projectsById.get(t.project_id);
              const open = openStale === t.id;
              return (
                <View key={t.id} style={styles.row}>
                  <Pressable style={styles.rowLine} onPress={() => setOpenStale(open ? null : t.id)}>
                    <View style={[styles.titleLine, { flex: 1 }]}>
                      {p && <View style={[styles.dot, { backgroundColor: p.color }]} />}
                      <Text style={styles.objTitle} numberOfLines={1}>
                        {t.title}
                      </Text>
                    </View>
                    <Text style={styles.meta}>{daysUntouched}d</Text>
                  </Pressable>
                  {open && (
                    <View style={styles.chips}>
                      <Pressable style={styles.chip} onPress={() => staleAction(t, 'keep')}>
                        <Text style={styles.chipText}>Keep</Text>
                      </Pressable>
                      <Pressable style={styles.chip} onPress={() => staleAction(t, 'next_week')}>
                        <Text style={styles.chipText}>Next week</Text>
                      </Pressable>
                      <Pressable style={styles.chip} onPress={() => staleAction(t, 'due')}>
                        <Text style={styles.chipText}>Due {shortDate(dueFriday)}</Text>
                      </Pressable>
                      <Pressable style={styles.chip} onPress={() => router.push(`/task/${t.id}`)}>
                        <Text style={styles.chipText}>Open</Text>
                      </Pressable>
                      <Pressable style={styles.chip} onPress={() => staleAction(t, 'drop')}>
                        <Text style={[styles.chipText, { color: c.danger }]}>Drop</Text>
                      </Pressable>
                    </View>
                  )}
                </View>
              );
            })}
          </View>
        )}

        {current === 'slipped' && (
          <View>
            {header('Slipped', countBadge(slipOpen.length))}
            {slipped.length > 0 && (
              <View style={styles.slipDots}>
                {slipped.map((t) => {
                  const d = slipDecisions[t.id];
                  const on = slipCurrent?.id === t.id;
                  return (
                    <Pressable
                      key={t.id}
                      hitSlop={6}
                      accessibilityLabel={t.title}
                      onPress={() => {
                        setSlipAt(t.id);
                        setSlipMode(null);
                      }}
                      style={[styles.slipDot, d && { backgroundColor: c.accent, borderColor: c.accent }, on && styles.slipDotOn]}
                    />
                  );
                })}
              </View>
            )}
            {slipCurrent ? (
              (() => {
                const t = slipCurrent;
                const p = projectsById.get(t.project_id);
                const row = comparison?.plannedNotDone.find((r) => r.task_id === t.id);
                const linked = objectives.filter((o) => o.week_start === week && o.task_ids.includes(t.id));
                const chosen = slipDecisions[t.id]?.kind;
                const est = currentEstimate(t);
                const BTNS: { kind: SlipKind; icon: string; label: string }[] = [
                  { kind: 'next_week', icon: '➡️', label: `Week ${isoWeek(addDaysKey(week, 7))}` },
                  { kind: 'estimate', icon: '⏱️', label: 'New estimate' },
                  { kind: 'waiting', icon: '⏳', label: 'Waiting' },
                  { kind: 'ignore', icon: '👍', label: 'Ignore' },
                  { kind: 'drop', icon: '🗑️', label: 'Drop' },
                ];
                return (
                  <View style={styles.slipCard}>
                    <View style={styles.titleLine}>
                      {p && <View style={[styles.dot, { backgroundColor: p.color }]} />}
                      <Text style={styles.meta}>{p?.name}</Text>
                    </View>
                    <Pressable onPress={() => router.push(`/task/${t.id}`)}>
                      <Text style={styles.slipTitle}>{t.title}</Text>
                    </Pressable>
                    <View style={styles.slipStats}>
                      <Text style={styles.slipStat}>📅 {formatHours(row?.planned_hours ?? 0)}</Text>
                      <Text style={styles.slipStat}>⏱️ {formatHours(row?.logged_hours ?? 0)}</Text>
                      {est != null && <Text style={styles.slipStat}>🎯 {formatHours(est)}</Text>}
                    </View>
                    {linked.map((o) => (
                      <View key={o.id} style={styles.slipObjective}>
                        <Text style={styles.slipObjectiveText} numberOfLines={1}>
                          🏁 {o.title}
                        </Text>
                      </View>
                    ))}
                    <View style={styles.slipGrid}>
                      {BTNS.map((b) => {
                        const on = chosen === b.kind || slipMode === b.kind;
                        return (
                          <Pressable
                            key={b.kind}
                            style={[styles.slipBtn, on && { borderColor: c.accent, backgroundColor: c.surfaceAlt }]}
                            onPress={() => {
                              if (b.kind === 'estimate') {
                                setSlipMode('estimate');
                                setSlipInput(est != null ? String(est) : '');
                              } else if (b.kind === 'waiting') {
                                setSlipMode('waiting');
                                setSlipInput(t.waiting_on ?? '');
                              } else decideSlip(t, b.kind);
                            }}
                          >
                            <Text style={styles.slipIcon}>{b.icon}</Text>
                            <Text style={[styles.slipBtnText, b.kind === 'drop' && { color: c.danger }]}>{b.label}</Text>
                          </Pressable>
                        );
                      })}
                    </View>
                    {slipMode === 'estimate' && (
                      <View style={{ marginTop: 12 }}>
                        <View style={styles.chips}>
                          {[1, 2, 4, 8].map((h) => (
                            <Pressable key={h} style={styles.chip} onPress={() => setSlipInput(String((Number(slipInput.replace(',', '.')) || 0) + h))}>
                              <Text style={styles.chipText}>+{h}h</Text>
                            </Pressable>
                          ))}
                        </View>
                        <View style={styles.reasonLine}>
                          <TextInput
                            style={[styles.input, { flex: 1 }]}
                            value={slipInput}
                            onChangeText={setSlipInput}
                            keyboardType="decimal-pad"
                            placeholder="h"
                            placeholderTextColor={c.textMuted}
                            autoFocus
                          />
                          <Pressable
                            style={styles.primaryBtnSmall}
                            onPress={() => {
                              const h = Number(slipInput.replace(',', '.'));
                              decideSlip(t, 'estimate', { hours: Number.isFinite(h) && h > 0 ? h : null });
                            }}
                          >
                            <Text style={styles.primaryText}>✓</Text>
                          </Pressable>
                        </View>
                      </View>
                    )}
                    {slipMode === 'waiting' && (
                      <View style={{ marginTop: 12 }}>
                        {knownWaiting.length > 0 && (
                          <View style={styles.chips}>
                            {knownWaiting.map((w) => (
                              <Pressable key={w} style={[styles.chip, slipInput === w && styles.chipOn]} onPress={() => setSlipInput(w)}>
                                <Text style={[styles.chipText, slipInput === w && styles.chipOnText]}>{w}</Text>
                              </Pressable>
                            ))}
                          </View>
                        )}
                        <View style={styles.reasonLine}>
                          <TextInput
                            style={[styles.input, { flex: 1 }]}
                            value={slipInput}
                            onChangeText={setSlipInput}
                            placeholder="Who?"
                            placeholderTextColor={c.textMuted}
                            onSubmitEditing={() => decideSlip(t, 'waiting', { waiting_on: slipInput })}
                          />
                          <Pressable style={styles.primaryBtnSmall} onPress={() => decideSlip(t, 'waiting', { waiting_on: slipInput })}>
                            <Text style={styles.primaryText}>✓</Text>
                          </Pressable>
                        </View>
                      </View>
                    )}
                  </View>
                );
              })()
            ) : slipped.length > 0 ? (
              <View>
                {slipped.map((t) => {
                  const d = slipDecisions[t.id];
                  const p = projectsById.get(t.project_id);
                  const ICON: Record<SlipKind, string> = { next_week: '➡️', estimate: '⏱️', waiting: '⏳', drop: '🗑️', ignore: '👍' };
                  return (
                    <Pressable key={t.id} style={[styles.row, styles.rowLine]} onPress={() => setSlipAt(t.id)}>
                      {p && <View style={[styles.dot, { backgroundColor: p.color }]} />}
                      <Text style={[styles.objTitle, { flex: 1 }]} numberOfLines={1}>
                        {t.title}
                      </Text>
                      <Text>{d ? ICON[d.kind] : ''}</Text>
                    </Pressable>
                  );
                })}
              </View>
            ) : null}
          </View>
        )}

        {current === 'projects' && (
          <View>
            {header(
              'Projects',
              needsAttention.length ? countBadge(needsAttention.length) : countBadge(0)
            )}
            {needsAttention.map(({ p, problem, risky }) => {
              const picking = pickingNext === p.id;
              const candidates = nextActionCandidates(p, tasks).filter((t) => t.id !== p.next_action_task_id);
              return (
                <View key={p.id} style={styles.row}>
                  <View style={styles.titleLine}>
                    <View style={[styles.dot, { backgroundColor: p.color }]} />
                    <Text style={[styles.objTitle, { flex: 1 }]}>{p.name}</Text>
                    {problem && <Text style={styles.warn}>⚠ {PROBLEM_SHORT[problem]}</Text>}
                  </View>
                  {risky.map((st) => (
                    <View key={st.phase.id} style={[styles.titleLine, { marginTop: 6 }]}>
                      <RiskBadge level={st.level} styles={styles} />
                      <Text style={styles.meta}>{st.phase.name}</Text>
                    </View>
                  ))}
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
                            </Text>
                          </Pressable>
                        ))}
                        {candidates.length === 0 && <Text style={styles.meta}>No other open tasks.</Text>}
                      </View>
                    ) : (
                      <View style={styles.chips}>
                        <Pressable style={styles.chip} onPress={() => setPickingNext(p.id)}>
                          <Text style={styles.chipText}>Pick next</Text>
                        </Pressable>
                        <Pressable
                          style={styles.chip}
                          onPress={() => router.push({ pathname: '/new-task', params: { prefillProjectId: p.id, nextAction: '1' } })}
                        >
                          <Text style={styles.chipText}>+ New task</Text>
                        </Pressable>
                      </View>
                    ))}
                </View>
              );
            })}
            {onTrack > 0 && <Text style={[styles.meta, { paddingTop: 10 }]}>✓ {onTrack} on track</Text>}
            <Pressable hitSlop={6} onPress={() => router.push('/project-plans')} style={{ paddingTop: 12 }}>
              <Text style={styles.link}>Project plans →</Text>
            </Pressable>
          </View>
        )}

        {current === 'checkpoint' && (
          <View>
            {header(
              `Week ${isoWeek(week)} objectives`,
              <View style={styles.legend}>
                {(['achieved', 'in_progress', 'blocked'] as const).map((st) => (
                  <View key={st} style={[styles.legendDot, { backgroundColor: STATUS_COLOR[st] }]} />
                ))}
              </View>
            )}
            {renderWeekObjectives(week, true)}
            <Pressable style={styles.foldRow} onPress={() => setShowCompare((v) => !v)}>
              <Text style={styles.subTitle}>
                Plan vs done{comparison ? ` · ${comparison.plannedDone.length}/${comparison.plannedDone.length + comparison.plannedNotDone.length}` : ''}
              </Text>
              <Text style={styles.meta}>{showCompare ? '▴' : '▾'}</Text>
            </Pressable>
            {showCompare &&
              (comparison && baseline ? (
                <View>
                  {compareGroup('Done', comparison.plannedDone, true)}
                  {compareGroup('Not done', comparison.plannedNotDone, true)}
                  {compareGroup('Unplanned', comparison.doneNotPlanned, false)}
                </View>
              ) : (
                <Text style={styles.meta}>No saved plan this week.</Text>
              ))}
          </View>
        )}

        {current === 'outlook' && outlook && (
          <View>
            {header('Outlook')}
            <View style={styles.outlookCard}>
              <Text style={styles.outlookBig}>📥 {outlook.total}</Text>
              <Text style={styles.outlookLine}>
                {[
                  outlook.fresh && `${outlook.fresh} new`,
                  outlook.changed && `${outlook.changed} changed`,
                  outlook.gone && `${outlook.gone} removed`,
                  outlook.daysOff && `${outlook.daysOff} ${outlook.daysOff === 1 ? 'day' : 'days'} off`,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </Text>
            </View>
            <Pressable style={styles.outlookPrimary} onPress={() => router.push('/outlook-import')}>
              <Text style={styles.primaryText}>Review & import</Text>
            </Pressable>
            <Pressable style={styles.outlookSkip} onPress={() => setStep(stepIndex + 1)}>
              <Text style={styles.navBtnText}>Skip</Text>
            </Pressable>
          </View>
        )}

        {current === 'next' && <RecoverObjectives userId={userId} targets={[next1, next2]} projects={projects} tasks={tasks} onChanged={reload} />}

        {current === 'next' &&
          [next1, next2].map((w) => (
            <View key={w} style={{ marginBottom: 20 }}>
              {header(
                `Week ${isoWeek(w)}`,
                <Pressable hitSlop={6} onPress={() => router.push({ pathname: '/plan-week', params: { week: w } })}>
                  <Text style={styles.link}>Plan →</Text>
                </Pressable>
              )}
              {renderWeekObjectives(w, false)}
            </View>
          ))}

        {(current === 'plan1' || current === 'plan2') &&
          (() => {
            const w = current === 'plan1' ? next1 : next2;
            const planned = !!nextPlans[w];
            const count = objectives.filter((o) => o.week_start === w).length;
            return (
              <View>
                {header(`Week ${isoWeek(w)}`)}
                <View style={styles.planCard}>
                  <Text style={styles.planBig}>🎯 {count}</Text>
                  <Text style={[styles.planLine, planned && { color: '#059669' }]}>{planned ? '✓ Planned' : 'Not planned'}</Text>
                </View>
                <Pressable style={styles.planPrimary} onPress={() => router.push({ pathname: '/plan-week', params: { week: w } })}>
                  <Text style={styles.primaryText}>{planned ? 'Open plan' : 'Plan week'} {isoWeek(w)}</Text>
                </Pressable>
                <Pressable style={styles.planSkip} onPress={() => setStep(stepIndex + 1)}>
                  <Text style={styles.navBtnText}>Skip</Text>
                </Pressable>
              </View>
            );
          })()}

        {current === 'email' && (
          <View>
            {header('Email')}
            <Pressable style={styles.primaryBtn} onPress={copyEmail}>
              <Text style={styles.primaryText}>{copied ? '✓ Copied' : 'Copy email'}</Text>
            </Pressable>
            <View style={styles.emailBox}>
              <Text selectable style={styles.emailText}>
                {emailText}
              </Text>
            </View>
          </View>
        )}
      </ScrollView>

      {/* Back / Next */}
      <View style={styles.footer}>
        <Pressable style={[styles.navBtn, stepIndex === 0 && { opacity: 0 }]} disabled={stepIndex === 0} onPress={() => setStep(stepIndex - 1)}>
          <Text style={styles.navBtnText}>‹ Back</Text>
        </Pressable>
        {isLast ? (
          <Pressable style={styles.navBtnPrimary} onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))}>
            <Text style={styles.primaryText}>Finish</Text>
          </Pressable>
        ) : (
          <Pressable style={styles.navBtnPrimary} onPress={() => setStep(stepIndex + 1)}>
            <Text style={styles.primaryText}>{steps[stepIndex + 1].label} ›</Text>
          </Pressable>
        )}
      </View>
    </View>
  );
}

// ---------- objective editor ----------

type Styles = ReturnType<typeof createStyles>;

function ObjectiveEditor(props: {
  objective?: WeeklyObjective;
  projects: Project[];
  tasks: Task[];
  phases: ProjectPhase[];
  /** Monday of the objective's week, and the task ids planned in it. */
  week: string;
  planned: Set<string>;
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
  const [openGroups, setOpenGroups] = useState<string[]>([]);

  const workProjects = projects.filter((p) => !p.is_closed && p.kind !== 'personal');
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const q = search.trim().toLowerCase();
  const projName = (id: string) => projects.find((p) => p.id === id)?.name ?? '';
  const phName = (id: string | null | undefined) => (id ? props.phases.find((ph) => ph.id === id)?.name ?? null : null);
  const pickGroups = useMemo(
    () =>
      pickerGroups({
        tasks,
        projectId,
        phaseId: validPhase,
        planned: props.planned,
        workProjectIds: new Set(workProjects.map((p) => p.id)),
        projName,
        phName,
        query: q,
        weekLabel: `📅 Week ${isoWeek(props.week)}`,
      }),
    [tasks, projectId, validPhase, props.planned, props.phases, projects, q, props.week] // eslint-disable-line react-hooks/exhaustive-deps
  );
  const toggle = (id: string) => setTaskIds(taskIds.includes(id) ? taskIds.filter((x) => x !== id) : [...taskIds, id]);
  const today = toDateKey(new Date());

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
          {validPhase && <Text style={styles.phasePath}>✓ {phasePath(projectPhases, validPhase)}</Text>}
          <PhasePicker key={projectId} phases={projectPhases} value={validPhase} onPick={setPhaseId} allowNone />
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
            placeholder="🔍 Task, project or phase"
            placeholderTextColor={c.textMuted}
            autoFocus
          />
          {pickGroups.map((g) => {
            const open = !!q || g.planned || openGroups.includes(g.key);
            const shown = open ? g.tasks : g.tasks.slice(0, PICK_FOLD);
            return (
              <View key={g.key} style={{ marginTop: 10 }}>
                <Text style={styles.pickGroup}>
                  {g.label} <Text style={styles.meta}>{g.tasks.length}</Text>
                </Text>
                {shown.map((t) => {
                  const on = taskIds.includes(t.id);
                  const late = !!t.due_date && t.due_date < today;
                  const sub = [projectId ? null : projName(t.project_id), phName(t.phase_id)].filter((x) => x && x !== g.label).join(' · ');
                  return (
                    <Pressable key={t.id} style={[styles.pickRow, on && styles.pickRowOn]} onPress={() => toggle(t.id)}>
                      <Text style={[styles.pickMark, on && { color: c.accent }]}>{on ? '✓' : '+'}</Text>
                      <View style={{ flex: 1 }}>
                        <Text style={styles.compareTitle} numberOfLines={2}>
                          {t.title}
                        </Text>
                        {(!!sub || !!t.due_date) && (
                          <Text style={styles.meta} numberOfLines={1}>
                            {sub}
                            {sub && t.due_date ? ' · ' : ''}
                            {t.due_date ? <Text style={late ? { color: c.danger } : undefined}>{formatDateDMY(t.due_date)}</Text> : null}
                          </Text>
                        )}
                      </View>
                    </Pressable>
                  );
                })}
                {shown.length < g.tasks.length && (
                  <Pressable hitSlop={6} onPress={() => setOpenGroups([...openGroups, g.key])} style={{ paddingVertical: 6 }}>
                    <Text style={styles.link}>+{g.tasks.length - shown.length} more</Text>
                  </Pressable>
                )}
              </View>
            );
          })}
          {pickGroups.length === 0 && <Text style={[styles.meta, { marginTop: 8 }]}>No open tasks match.</Text>}
          <Pressable style={[styles.primaryBtnSmall, { alignSelf: 'flex-start', marginTop: 10 }]} onPress={() => setPicking(false)}>
            <Text style={styles.primaryText}>✓ Done</Text>
          </Pressable>
        </View>
      ) : (
        <Pressable hitSlop={6} onPress={() => setPicking(true)} style={{ marginTop: 6 }}>
          <Text style={styles.link}>🔗 Link tasks</Text>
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
    cardHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
    cardTitle: { fontSize: 16, fontWeight: '700', color: c.text },
    allGood: { fontSize: 15, color: '#059669', fontWeight: '700' },
    countBadge: { minWidth: 22, height: 22, borderRadius: 11, paddingHorizontal: 6, backgroundColor: c.danger, alignItems: 'center', justifyContent: 'center' },
    countText: { color: '#ffffff', fontSize: 12, fontWeight: '700' },
    row: { paddingVertical: 10, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: c.border, marginTop: 8 },
    rowLine: { flexDirection: 'row', alignItems: 'center', gap: 10 },
    titleLine: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    reasonLine: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 8 },
    lights: { flexDirection: 'row', gap: 8 },
    light: { width: 22, height: 22, borderRadius: 11, borderWidth: 2 },
    legend: { flexDirection: 'row', gap: 4 },
    legendDot: { width: 8, height: 8, borderRadius: 4 },
    warn: { fontSize: 12, color: c.danger, fontWeight: '600' },
    subTitle: { fontSize: 13, fontWeight: '600', color: c.textSecondary },
    progress: { flexDirection: 'row', gap: 6, marginTop: 12 },
    progressSeg: { flex: 1, height: 4, borderRadius: 2, backgroundColor: c.border },
    stepCount: { fontSize: 12, color: c.textMuted, marginTop: 6, marginBottom: 16 },
    hint: { fontSize: 13, color: c.textMuted, marginTop: 4 },
    footer: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingTop: 10, paddingBottom: 16, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: c.border, backgroundColor: c.background, width: '100%', maxWidth: 720, alignSelf: 'center' },
    navBtn: { paddingVertical: 10, paddingHorizontal: 12 },
    navBtnText: { fontSize: 15, color: c.text, fontWeight: '500' },
    navBtnPrimary: { backgroundColor: c.accent, borderRadius: 10, paddingVertical: 11, paddingHorizontal: 18 },
    foldRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 12, paddingTop: 10, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: c.border },
    navArrow: { fontSize: 26, color: c.text, paddingHorizontal: 8 },
    weekLabel: { fontSize: 15, fontWeight: '600', color: c.text },
    step: { fontSize: 17, fontWeight: '700', color: c.text, marginTop: 24, marginBottom: 4 },
    helper: { fontSize: 13, color: c.textSecondary, marginBottom: 8, lineHeight: 18 },
    good: { fontSize: 14, color: c.textSecondary },
    empty: { fontSize: 14, color: c.textMuted, marginVertical: 4 },
    objective: { paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: c.border },
    staleRow: { paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: c.border },
    objTitle: { fontSize: 15, fontWeight: '500', color: c.text, flexShrink: 1 },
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
    // On the accent background: white in light mode, black in dark mode (was always white, invisible in dark mode).
    chipOnText: { color: c.accentText, fontWeight: '600' },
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
    pickGroup: { fontSize: 13, fontWeight: '700', color: c.textSecondary, marginBottom: 2 },
    pickRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 8, paddingHorizontal: 8, borderRadius: 8 },
    pickRowOn: { backgroundColor: c.surfaceAlt },
    pickMark: { width: 18, fontSize: 18, fontWeight: '700', color: c.textMuted, textAlign: 'center' },
    compareHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 16 },
    groupTitle: { fontSize: 14, fontWeight: '600', color: c.text },
    compareRow: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 4 },
    compareTitle: { flex: 1, fontSize: 14, color: c.text },
    weekHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 6 },
    emailBox: { marginTop: 10, padding: 12, borderRadius: 10, backgroundColor: c.surface, borderWidth: 1, borderColor: c.border },
    emailText: { fontSize: 14, color: c.text, lineHeight: 20 },
    primaryBtn: { backgroundColor: c.accent, borderRadius: 10, paddingVertical: 12, alignItems: 'center', marginTop: 12 },
    outlookCard: { marginTop: 4, padding: 20, borderRadius: 14, backgroundColor: c.surface, borderWidth: 1, borderColor: c.border, alignItems: 'center' },
    outlookBig: { fontSize: 36, fontWeight: '800', color: c.text },
    outlookLine: { fontSize: 14, color: c.textMuted, marginTop: 6 },
    outlookPrimary: { backgroundColor: c.accent, borderRadius: 14, paddingVertical: 18, alignItems: 'center', marginTop: 14 },
    outlookSkip: { borderRadius: 14, paddingVertical: 18, alignItems: 'center', marginTop: 10, borderWidth: 1, borderColor: c.border },
    moveChip: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 12, borderWidth: 1, borderColor: c.border, backgroundColor: c.surface },
    moveText: { fontSize: 13, fontWeight: '600', color: c.text },
    phasePath: { fontSize: 14, fontWeight: '700', color: c.text, marginBottom: 6 },
    planCard: { marginTop: 4, padding: 20, borderRadius: 14, backgroundColor: c.surface, borderWidth: 1, borderColor: c.border, alignItems: 'center' },
    planBig: { fontSize: 36, fontWeight: '800', color: c.text },
    planLine: { fontSize: 14, color: c.textMuted, marginTop: 6 },
    planPrimary: { backgroundColor: c.accent, borderRadius: 14, paddingVertical: 18, alignItems: 'center', marginTop: 14 },
    planSkip: { borderRadius: 14, paddingVertical: 18, alignItems: 'center', marginTop: 10, borderWidth: 1, borderColor: c.border },
    primaryBtnSmall: { backgroundColor: c.accent, borderRadius: 14, paddingHorizontal: 14, paddingVertical: 6 },
    primaryText: { color: c.accentText, fontWeight: '700', fontSize: 14 },
    badge: { borderRadius: 8, paddingHorizontal: 6, paddingVertical: 2 },
    slipDots: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 12 },
    slipDot: { width: 12, height: 12, borderRadius: 6, borderWidth: 2, borderColor: c.border },
    slipDotOn: { transform: [{ scale: 1.35 }], borderColor: c.accent },
    slipCard: { marginTop: 16, padding: 16, borderRadius: 14, backgroundColor: c.surface, borderWidth: 1, borderColor: c.border },
    slipTitle: { fontSize: 20, fontWeight: '700', color: c.text, marginTop: 6 },
    slipStats: { flexDirection: 'row', gap: 16, marginTop: 10 },
    slipStat: { fontSize: 14, color: c.textSecondary },
    slipObjective: { marginTop: 10, alignSelf: 'flex-start', borderRadius: 12, paddingHorizontal: 10, paddingVertical: 4, backgroundColor: c.surfaceAlt },
    slipObjectiveText: { fontSize: 13, color: c.text },
    slipGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 16 },
    slipBtn: { flexBasis: '47%', flexGrow: 1, alignItems: 'center', paddingVertical: 16, borderRadius: 12, borderWidth: 2, borderColor: c.border, backgroundColor: c.background },
    slipIcon: { fontSize: 26 },
    slipBtnText: { fontSize: 14, fontWeight: '600', color: c.text, marginTop: 4 },
    badgeText: { fontSize: 11, fontWeight: '600', color: c.text },
  });
}
