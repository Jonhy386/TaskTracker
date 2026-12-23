// Friday review: weekly objectives (weekly_objectives), the frozen weekly plan
// (week_plan_baselines, kept by a database trigger on week_plans) compared with
// what was really done, stale tasks, and the plan email text.
// Objectives and baselines are cloud-only like week plans, with a localStorage
// cache on web. The connector mirrors this logic in mcp/tools.mjs.
import { Platform } from 'react-native';
import type { SQLiteDatabase } from 'expo-sqlite';
import { generateId } from './id';
import { doneDates, isMeeting, isRepeatingTask } from './meetings';
import type { PlanDay, PlanItem } from './planner';
import { supabase } from './supabase';
import type { Project, Task } from './types';
import { fromDateKey, startOfWeek, toDateKey } from './workCalendar';

/** Friday review colour: green = done, yellow = in progress with a reason, red = blocked / not started. */
export type ObjectiveStatus = 'achieved' | 'in_progress' | 'blocked';

export interface WeeklyObjective {
  id: string;
  /** Monday of the week ('YYYY-MM-DD'). */
  week_start: string;
  title: string;
  project_id: string | null;
  /** Managed projects: the macro-plan phase this objective advances. */
  phase_id?: string | null;
  task_ids: string[];
  /** Written in the Friday review; null = not reviewed yet. */
  status: ObjectiveStatus | null;
  reason: string | null;
  sort: number;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export const DEFAULT_STALE_DAYS = 14;

// ---------- small date helpers ----------

export function addDaysKey(dateKey: string, n: number): string {
  const d = fromDateKey(dateKey);
  d.setDate(d.getDate() + n);
  return toDateKey(d);
}

export const weekOf = (dateKey: string) => toDateKey(startOfWeek(fromDateKey(dateKey)));

/** '21/12' */
export const shortDate = (dateKey: string) => `${dateKey.slice(8, 10)}/${dateKey.slice(5, 7)}`;

// ---------- cache ----------

function readCache<T>(key: string): T | null {
  if (Platform.OS !== 'web') return null;
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function writeCache(key: string, value: unknown) {
  if (Platform.OS !== 'web') return;
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // ignore
  }
}

// ---------- objectives ----------

const OBJ_COLUMNS = 'id, week_start, title, project_id, phase_id, task_ids, status, reason, sort, created_by, created_at, updated_at';
const objCacheKey = (from: string, to: string) => `objectives_${from}_${to}`;

export const sortObjectives = (list: WeeklyObjective[]) =>
  [...list].sort((a, b) => a.week_start.localeCompare(b.week_start) || a.sort - b.sort || a.created_at.localeCompare(b.created_at));

/** Objectives of the weeks from `fromWeek` to `toWeek` (Mondays, inclusive). */
export async function loadObjectives(userId: string, fromWeek: string, toWeek: string): Promise<WeeklyObjective[]> {
  const { data, error } = await supabase
    .from('weekly_objectives')
    .select(OBJ_COLUMNS)
    .eq('user_id', userId)
    .gte('week_start', fromWeek)
    .lte('week_start', toWeek);
  if (error || !data) return readCache<WeeklyObjective[]>(objCacheKey(fromWeek, toWeek)) ?? [];
  const list = sortObjectives((data as WeeklyObjective[]).map((o) => ({ ...o, task_ids: o.task_ids ?? [] })));
  writeCache(objCacheKey(fromWeek, toWeek), list);
  return list;
}

export async function createObjective(
  userId: string,
  fields: { week_start: string; title: string; project_id?: string | null; phase_id?: string | null; task_ids?: string[]; sort?: number }
): Promise<WeeklyObjective> {
  const now = new Date().toISOString();
  const row: WeeklyObjective = {
    id: generateId(),
    week_start: weekOf(fields.week_start),
    title: fields.title.trim(),
    project_id: fields.project_id ?? null,
    phase_id: fields.phase_id ?? null,
    task_ids: fields.task_ids ?? [],
    status: null,
    reason: null,
    sort: fields.sort ?? Date.now() % 1_000_000_000,
    created_by: null,
    created_at: now,
    updated_at: now,
  };
  const { error } = await supabase.from('weekly_objectives').insert({ user_id: userId, ...row });
  if (error) throw error;
  return row;
}

export async function updateObjective(
  userId: string,
  id: string,
  fields: Partial<Pick<WeeklyObjective, 'title' | 'project_id' | 'phase_id' | 'task_ids' | 'status' | 'reason' | 'week_start' | 'sort'>>
): Promise<void> {
  const { error } = await supabase
    .from('weekly_objectives')
    .update({ ...fields, updated_at: new Date().toISOString() })
    .eq('user_id', userId)
    .eq('id', id);
  if (error) throw error;
}

export async function deleteObjective(userId: string, id: string): Promise<void> {
  const { error } = await supabase.from('weekly_objectives').delete().eq('user_id', userId).eq('id', id);
  if (error) throw error;
}

/** Linked tasks done / total (cancelled tasks don't count). */
export function objectiveProgress(o: WeeklyObjective, tasksById: Map<string, Task>): { done: number; total: number } {
  let done = 0;
  let total = 0;
  for (const id of o.task_ids) {
    const t = tasksById.get(id);
    if (!t || t.status === 'cancelled') continue;
    total++;
    if (t.status === 'done') done++;
  }
  return { done, total };
}

// The email text lives in lib/planEmail.ts.

// ---------- frozen plan vs done ----------

export interface Baseline {
  week_start: string;
  days: PlanDay[];
  overflow: PlanItem[];
  frozen_at: string;
}

export async function loadBaseline(userId: string, weekStart: string): Promise<Baseline | null> {
  const key = `baseline_${weekStart}`;
  const { data, error } = await supabase
    .from('week_plan_baselines')
    .select('week_start, days, overflow, frozen_at')
    .eq('user_id', userId)
    .eq('week_start', weekStart)
    .maybeSingle();
  if (error) return readCache<Baseline>(key);
  writeCache(key, data);
  return (data as Baseline) ?? null;
}

/** Tasks finished in [from, to) per the cloud's completed_at, plus completed_at of `ids`. */
export async function loadCompletions(
  userId: string,
  fromIso: string,
  toIso: string,
  ids: string[]
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const inWeek = await supabase
    .from('tasks')
    .select('id, completed_at')
    .eq('user_id', userId)
    .gte('completed_at', fromIso)
    .lt('completed_at', toIso);
  for (const r of (inWeek.data ?? []) as { id: string; completed_at: string }[]) out.set(r.id, r.completed_at);
  if (ids.length) {
    const planned = await supabase.from('tasks').select('id, completed_at').eq('user_id', userId).in('id', ids);
    for (const r of (planned.data ?? []) as { id: string; completed_at: string | null }[]) {
      if (r.completed_at) out.set(r.id, r.completed_at);
    }
  }
  return out;
}

export interface CompareRow {
  task_id: string;
  title: string;
  project_id: string | null;
  planned_hours: number;
  logged_hours: number;
}

export interface PlanComparison {
  plannedDone: CompareRow[];
  plannedNotDone: CompareRow[];
  doneNotPlanned: CompareRow[];
}

const round2 = (h: number) => Math.round(h * 100) / 100;

/**
 * Baseline vs what really happened in the week. A planned task counts as done
 * when it was finished by the end of the week (repeating tasks: that
 * occurrence ticked off). "Done, not planned": work tasks finished during the
 * week that weren't in the baseline. Meetings are left out.
 */
export function comparePlan(args: {
  baseline: Baseline;
  tasksById: Map<string, Task>;
  projectsById: Map<string, Project>;
  /** task id -> completed_at (ISO) */
  completions: Map<string, string>;
  /** task id -> seconds logged in the week */
  loggedSeconds: Map<string, number>;
  weekEndIso: string;
}): PlanComparison {
  const { baseline, tasksById, projectsById, completions, loggedSeconds, weekEndIso } = args;
  const planned = new Map<string, { hours: number; occurrences: string[] }>();
  for (const item of [...baseline.days.flatMap((d) => d.items ?? []), ...(baseline.overflow ?? [])]) {
    if (item.meeting || item.excluded) continue;
    const t = tasksById.get(item.task_id);
    if (t && isMeeting(t)) continue;
    const p = planned.get(item.task_id) ?? { hours: 0, occurrences: [] };
    p.hours += item.hours;
    if (item.occurrence) p.occurrences.push(item.occurrence);
    planned.set(item.task_id, p);
  }
  const row = (id: string, hours: number): CompareRow => {
    const t = tasksById.get(id);
    return {
      task_id: id,
      title: t?.title ?? '(deleted task)',
      project_id: t?.project_id ?? null,
      planned_hours: round2(hours),
      logged_hours: round2((loggedSeconds.get(id) ?? 0) / 3600),
    };
  };
  const out: PlanComparison = { plannedDone: [], plannedNotDone: [], doneNotPlanned: [] };
  for (const [id, p] of planned) {
    const t = tasksById.get(id);
    let done: boolean;
    if (t && isRepeatingTask(t) && p.occurrences.length) {
      const ticked = doneDates(t);
      done = p.occurrences.every((d) => ticked.has(d));
    } else {
      const at = completions.get(id);
      done = at ? at < weekEndIso : t?.status === 'done' && !completions.size;
    }
    (done ? out.plannedDone : out.plannedNotDone).push(row(id, p.hours));
  }
  for (const [id, at] of completions) {
    if (planned.has(id) || at >= weekEndIso) continue;
    const t = tasksById.get(id);
    if (!t || isMeeting(t)) continue;
    if (projectsById.get(t.project_id)?.kind === 'personal') continue;
    out.doneNotPlanned.push(row(id, 0));
  }
  return out;
}

export interface DoneRow {
  task_id: string;
  title: string;
  meeting: boolean;
  /** Repeating tasks / recurring meetings: how many occurrences were ticked this week. */
  times: number;
  logged_hours: number;
}

export interface DoneGroup {
  project_id: string | null;
  rows: DoneRow[];
}

/**
 * Everything finished in the week (Mon-Sun), grouped by project. Needs no saved
 * plan: one-off tasks come from completed_at, repeating tasks and recurring
 * meetings from their ticked occurrences (done_dates). Meetings are included;
 * personal projects and other people's tasks are not.
 */
export function doneThisWeek(args: {
  week: string;
  tasks: Task[];
  projectsById: Map<string, Project>;
  /** task id -> completed_at (ISO) */
  completions: Map<string, string>;
  /** task id -> seconds logged in the week */
  loggedSeconds: Map<string, number>;
  weekEndIso: string;
}): DoneGroup[] {
  const { week, tasks, projectsById, completions, loggedSeconds, weekEndIso } = args;
  const days = new Set(Array.from({ length: 7 }, (_, i) => addDaysKey(week, i)));
  const weekStartIso = fromDateKey(week).toISOString();
  const byProject = new Map<string | null, DoneRow[]>();
  for (const t of tasks) {
    if (t.assignee?.trim()) continue;
    if (t.status === 'cancelled') continue;
    if (projectsById.get(t.project_id)?.kind === 'personal') continue;
    const ticked = [...doneDates(t)].filter((d) => days.has(d)).length;
    let times = ticked;
    if (!ticked) {
      const at = completions.get(t.id);
      if (!at || at < weekStartIso || at >= weekEndIso) continue;
      if (isRepeatingTask(t)) continue;
      times = 1;
    }
    const row: DoneRow = {
      task_id: t.id,
      title: t.title,
      meeting: isMeeting(t),
      times,
      logged_hours: round2((loggedSeconds.get(t.id) ?? 0) / 3600),
    };
    const key = t.project_id ?? null;
    byProject.set(key, [...(byProject.get(key) ?? []), row]);
  }
  const name = (id: string | null) => (id ? projectsById.get(id)?.name ?? '' : '');
  return [...byProject.entries()]
    .map(([project_id, rows]) => ({
      project_id,
      rows: rows.sort((a, b) => Number(a.meeting) - Number(b.meeting) || a.title.localeCompare(b.title)),
    }))
    .sort((a, b) => name(a.project_id).localeCompare(name(b.project_id)));
}

/** Seconds logged per task between two ISO times (local DB). */
export async function loggedSecondsByTask(db: SQLiteDatabase, fromIso: string, toIso: string): Promise<Map<string, number>> {
  const rows = await db.getAllAsync<{ task_id: string; secs: number }>(
    `SELECT task_id, SUM(COALESCE(duration_seconds, 0)) AS secs FROM time_sessions
     WHERE task_id IS NOT NULL AND start_time >= ? AND start_time < ? GROUP BY task_id`,
    fromIso,
    toIso
  );
  return new Map(rows.map((r) => [r.task_id, Number(r.secs) || 0]));
}

// ---------- stale tasks ----------

const STALE_KEY = 'stale_after_days';

export async function loadStaleDays(userId: string | undefined): Promise<number> {
  const cached = readCache<number>(STALE_KEY) ?? DEFAULT_STALE_DAYS;
  if (!userId) return cached;
  const { data, error } = await supabase.from('user_settings').select('stale_after_days').eq('user_id', userId).maybeSingle();
  if (error || data?.stale_after_days == null) return cached;
  const days = Number(data.stale_after_days);
  writeCache(STALE_KEY, days);
  return days;
}

export async function saveStaleDays(userId: string, days: number): Promise<void> {
  writeCache(STALE_KEY, days);
  const { error } = await supabase.from('user_settings').upsert({ user_id: userId, stale_after_days: days, updated_at: new Date().toISOString() });
  if (error) throw error;
}

/** Task ids in saved plans of the current week or later (those are being dealt with). */
export async function loadPlannedFromThisWeek(userId: string): Promise<Set<string>> {
  const { data } = await supabase
    .from('week_plans')
    .select('days, overflow')
    .eq('user_id', userId)
    .gte('week_start', toDateKey(startOfWeek(new Date())));
  const ids = new Set<string>();
  for (const plan of (data ?? []) as { days: PlanDay[] }[]) {
    for (const d of plan.days ?? []) for (const i of d.items ?? []) if (!i.excluded && !i.meeting) ids.add(i.task_id);
  }
  return ids;
}

export interface StaleTask {
  task: Task;
  /** Last time it was changed or had time logged (ISO). */
  lastTouched: string;
  daysUntouched: number;
}

/**
 * Stale = an open task in a work project, created more than `days` ago, not
 * changed and with no time logged since then, and with no due date or a due
 * date already passed. Left out: meetings, repeating tasks, tasks pinned to
 * this week or later, waiting on someone with a future date, locked tasks
 * (waiting for another open task), and tasks in a
 * saved plan of this week or later. Oldest-touched first.
 */
export function findStaleTasks(args: {
  tasks: Task[];
  projects: Project[];
  lastSessionByTask: Map<string, string>;
  plannedIds: Set<string>;
  days: number;
  now?: Date;
}): StaleTask[] {
  const now = args.now ?? new Date();
  const today = toDateKey(now);
  const thisWeek = toDateKey(startOfWeek(now));
  const cutoff = now.getTime() - args.days * 86_400_000;
  const work = new Set(args.projects.filter((p) => p.kind !== 'personal' && !p.is_closed).map((p) => p.id));
  const out: StaleTask[] = [];
  for (const t of args.tasks) {
    if (!work.has(t.project_id)) continue;
    if (t.status !== 'not_started' && t.status !== 'in_progress') continue;
    if (isMeeting(t) || isRepeatingTask(t) || t.repeat_days) continue;
    if (new Date(t.created_at).getTime() > cutoff) continue;
    const session = args.lastSessionByTask.get(t.id);
    const lastTouched = session && session > t.updated_at ? session : t.updated_at;
    if (new Date(lastTouched).getTime() > cutoff) continue;
    if (t.due_date && t.due_date >= today) continue;
    if (t.pinned_week && t.pinned_week >= thisWeek) continue;
    if (t.waiting_on && t.waiting_until && t.waiting_until >= today) continue;
    if (t.blocked) continue; // waits for another open task (Project plans): not stale, just locked
    if (args.plannedIds.has(t.id)) continue;
    out.push({ task: t, lastTouched, daysUntouched: Math.floor((now.getTime() - new Date(lastTouched).getTime()) / 86_400_000) });
  }
  return out.sort((a, b) => a.lastTouched.localeCompare(b.lastTouched));
}

export async function lastSessionByTask(db: SQLiteDatabase): Promise<Map<string, string>> {
  const rows = await db.getAllAsync<{ task_id: string; last: string }>(
    `SELECT task_id, MAX(COALESCE(end_time, start_time)) AS last FROM time_sessions WHERE task_id IS NOT NULL GROUP BY task_id`
  );
  return new Map(rows.map((r) => [r.task_id, r.last]));
}

/** Everything the stale list needs, from the local DB plus saved plans. */
export async function listStaleTasks(
  db: SQLiteDatabase,
  userId: string | undefined,
  deps: { tasks: Task[]; projects: Project[] }
): Promise<{ stale: StaleTask[]; days: number }> {
  const [days, sessions, plannedIds] = await Promise.all([
    loadStaleDays(userId),
    lastSessionByTask(db),
    userId ? loadPlannedFromThisWeek(userId) : Promise.resolve(new Set<string>()),
  ]);
  return { days, stale: findStaleTasks({ tasks: deps.tasks, projects: deps.projects, lastSessionByTask: sessions, plannedIds, days }) };
}

// ---------- task picker (shared by the Friday review and Plan my week) ----------

/** Rows a picker group shows before "+N more". */
const isOpen = (t: Task) => t.status === 'not_started' || t.status === 'in_progress';

/** Rows a picker group shows before "+N more". */
export const PICK_FOLD = 6;

export interface PickGroup {
  key: string;
  label: string;
  /** The week's planned tasks: always shown unfolded. */
  planned: boolean;
  tasks: Task[];
}

/**
 * Tasks the objective editor offers to link, grouped so the right one is quick
 * to find: planned in the objective's week first, then the chosen phase, then
 * by phase (project chosen) or by project (none chosen). Inside a group: late
 * or soonest due first, then most recently touched. Linked tasks stay in the
 * list (ticked) so a second tap unlinks. Others' tasks are left out.
 */
export function pickerGroups(input: {
  tasks: Task[];
  projectId: string | null;
  phaseId: string | null;
  planned: Set<string>;
  workProjectIds: Set<string>;
  projName: (id: string) => string;
  phName: (id: string | null | undefined) => string | null;
  query: string;
  weekLabel: string;
}): PickGroup[] {
  const { projectId, phaseId, planned, query } = input;
  const pool = input.tasks
    .filter((t) => isOpen(t) && !isMeeting(t) && !t.assignee)
    .filter((t) => (projectId ? t.project_id === projectId : input.workProjectIds.has(t.project_id)))
    .filter((t) => {
      if (!query) return true;
      return [t.title, input.projName(t.project_id), input.phName(t.phase_id) ?? ''].some((s) => s.toLowerCase().includes(query));
    })
    .sort((a, b) => {
      const da = a.due_date ?? '9999', dbb = b.due_date ?? '9999';
      if (da !== dbb) return da < dbb ? -1 : 1;
      return a.updated_at < b.updated_at ? 1 : a.updated_at > b.updated_at ? -1 : 0;
    });
  const groups = new Map<string, PickGroup>();
  const add = (key: string, label: string, t: Task, isPlanned = false) => {
    if (!groups.has(key)) groups.set(key, { key, label, planned: isPlanned, tasks: [] });
    groups.get(key)!.tasks.push(t);
  };
  for (const t of pool) {
    if (planned.has(t.id)) add('planned', input.weekLabel, t, true);
    else if (projectId) add(`ph:${t.phase_id ?? ''}`, input.phName(t.phase_id) ?? input.projName(t.project_id), t);
    else add(`pr:${t.project_id}`, input.projName(t.project_id), t);
  }
  const rank = (g: PickGroup) => (g.planned ? 0 : phaseId && g.key === `ph:${phaseId}` ? 1 : g.key === 'ph:' ? 3 : 2);
  return [...groups.values()].sort((a, b) => rank(a) - rank(b) || b.tasks.length - a.tasks.length);
}

// ---------- Outlook suggestion (Friday review step before "Next 2 weeks") ----------

export interface OutlookChanges {
  fresh: number;
  changed: number;
  gone: number;
  daysOff: number;
  total: number;
}

/** Counts what the Outlook proposals hold. Meetings João already skipped do not count. */
export function summarizeOutlook(p: {
  items?: { kind: string }[];
  gone?: unknown[];
  daysOff?: unknown[];
}): OutlookChanges {
  const items = p.items ?? [];
  const fresh = items.filter((i) => i.kind === 'new').length;
  const changed = items.filter((i) => i.kind === 'changed').length;
  const gone = (p.gone ?? []).length;
  const daysOff = (p.daysOff ?? []).length;
  return { fresh, changed, gone, daysOff, total: fresh + changed + gone + daysOff };
}

/**
 * Asks the Worker whether Outlook has anything new. Only reads, never imports.
 * Returns null when there is nothing, the feed fails or the calendar link is not set up,
 * so the review simply skips the step.
 */
export async function fetchOutlookChanges(token: string | undefined): Promise<OutlookChanges | null> {
  if (!token) return null;
  try {
    const base = Platform.OS === 'web' ? '' : 'https://tasktracker-pwa.joaomlopes1995.workers.dev';
    const res = await fetch(`${base}/api/outlook/proposals`, { headers: { authorization: `Bearer ${token}` } });
    if (!res.ok) return null;
    const s = summarizeOutlook(await res.json());
    return s.total > 0 ? s : null;
  } catch {
    return null;
  }
}

// ---------- recover earlier objectives ----------

const RECOVER_WEEKS = 12;

/**
 * Objectives from before `firstTarget` (a Monday) that are not achieved, not dismissed, not
 * already copied into a later week, and belong to a work project (or none). Newest first.
 * `dismissed_at` comes from its own query so the app keeps working before the migration is run.
 */
export async function loadRecoverable(userId: string, firstTarget: string, projects: Project[]): Promise<WeeklyObjective[]> {
  const from = addDaysKey(firstTarget, -7 * RECOVER_WEEKS);
  const { data, error } = await supabase
    .from('weekly_objectives')
    .select(OBJ_COLUMNS)
    .eq('user_id', userId)
    .gte('week_start', from)
    .lte('week_start', addDaysKey(firstTarget, 14));
  if (error || !data) return [];
  const all = (data as WeeklyObjective[]).map((o) => ({ ...o, task_ids: o.task_ids ?? [] }));
  const dismissed = new Set<string>();
  const d = await supabase.from('weekly_objectives').select('id').eq('user_id', userId).not('dismissed_at', 'is', null);
  if (!d.error) for (const r of (d.data ?? []) as { id: string }[]) dismissed.add(r.id);
  const personal = new Set(projects.filter((p) => p.kind === 'personal').map((p) => p.id));
  const key = (o: WeeklyObjective) => `${o.title.trim().toLowerCase()}|${o.project_id ?? ''}`;
  return all
    .filter((o) => o.week_start < firstTarget && o.status !== 'achieved' && !dismissed.has(o.id))
    .filter((o) => !o.project_id || !personal.has(o.project_id))
    // Same title + project already in a later week: it was carried (also covers copies made by hand).
    .filter((o) => !all.some((x) => x.week_start > o.week_start && key(x) === key(o)))
    .sort((a, b) => b.week_start.localeCompare(a.week_start) || a.sort - b.sort);
}

/** Never offer this objective again (carried or dropped). Its status and reason stay as they were. */
export async function dismissObjective(userId: string, id: string): Promise<void> {
  const { error } = await supabase
    .from('weekly_objectives')
    .update({ dismissed_at: new Date().toISOString() })
    .eq('user_id', userId)
    .eq('id', id);
  if (error) throw new Error('Needs the database update first');
}

/** Copy an objective into `week` (title, project, phase, still-open tasks). The original is left untouched, then marked as handled. */
export async function carryObjective(userId: string, o: WeeklyObjective, week: string, tasks: Task[]): Promise<void> {
  const open = new Set(tasks.filter((t) => t.status === 'not_started' || t.status === 'in_progress').map((t) => t.id));
  await createObjective(userId, { week_start: week, title: o.title, project_id: o.project_id, phase_id: o.phase_id ?? null, task_ids: o.task_ids.filter((id) => open.has(id)) });
  // Title + project match already hides it; this is the explicit mark (ignored before the migration).
  await dismissObjective(userId, o.id).catch(() => {});
}
