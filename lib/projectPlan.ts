// Project management for projects where João is the project manager
// (projects.managed = 1, "I'm managing a project here"):
// - macro plan: phases with a target date (project_phases, cloud-only like
//   weekly objectives, with a localStorage cache on web). Phases aren't ordered.
// - tasks and weekly objectives can link to a phase (phase_id).
// - phase deadline risk: remaining hours on the phase's open tasks vs the work
//   time left before its date (work days, minus meetings and the daily buffer).
// - next action: the one task that moves the project forward; flagged when
//   missing, finished or waiting on someone.
// The connector mirrors this logic in mcp/tools.mjs.
import { Platform } from 'react-native';
import { generateId } from './id';
import { isMeeting, isRepeatingTask, meetingHours, occursOn } from './meetings';
import { remainingHours } from './planner';
import { supabase } from './supabase';
import type { Project, Task } from './types';
import { fromDateKey, isWorkDay, toDateKey, type WorkSettings } from './workCalendar';
import { currentEstimate } from './estimate';

export interface ProjectPhase {
  id: string;
  project_id: string;
  name: string;
  /** 'YYYY-MM-DD' (required: a plan without dates is nothing). */
  target_date: string;
  /** 'YYYY-MM-DD' first week of the phase (null = guessed from the phase before it). */
  start_date: string | null;
  done: boolean;
  /** The phase this one sits inside (null = top-level phase of the project). Any depth. */
  parent_id: string | null;
  /** % of the whole project this phase is worth (null = share what's left evenly). */
  weight: number | null;
  /** % done as the client sees it (the one that gets paid). Typed in, never computed. */
  client_pct: number | null;
  /** % done in João's own view. Typed in, never computed. */
  my_pct: number | null;
  sort: number;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

// ---------- automatic "Project management" phase ----------
// Every managed project has a top-level phase with this name and weight 0 (made by
// a database trigger, see supabase/migrations/2026-12-pm-phase.sql). Meetings,
// admin and status reports go in it. It never counts toward the project %.
export const PM_PHASE_NAME = 'Project management';
/** true: its end follows the project's last phase (ongoing work, never late). false: it keeps its own date. */
export const PM_PHASE_SPANS_PROJECT = true;

export const isPmPhase = (p: Pick<ProjectPhase, 'name' | 'parent_id'>) =>
  !p.parent_id && p.name.trim().toLowerCase() === PM_PHASE_NAME.toLowerCase();

/** With PM_PHASE_SPANS_PROJECT, moves each PM phase's date to its project's last other phase. */
export function applyPmPhaseSpan(list: ProjectPhase[]): ProjectPhase[] {
  if (!PM_PHASE_SPANS_PROJECT) return list;
  return list.map((p) => {
    if (!isPmPhase(p)) return p;
    const last = list.filter((x) => x.project_id === p.project_id && x.id !== p.id).reduce((m, x) => (x.target_date > m ? x.target_date : m), '');
    return last && last > p.target_date ? { ...p, target_date: last } : p;
  });
}

export const isManaged = (p: Pick<Project, 'managed' | 'is_closed'> | null | undefined) => !!p?.managed && !p?.is_closed;

const isOpen = (t: Task) => t.status === 'not_started' || t.status === 'in_progress';
const round = (h: number) => Math.round(h * 100) / 100;

// ---------- cache ----------

const CACHE_KEY = 'project_phases';

function readCache(): ProjectPhase[] | null {
  if (Platform.OS !== 'web') return null;
  try {
    const raw = window.localStorage.getItem(CACHE_KEY);
    return raw ? (JSON.parse(raw) as ProjectPhase[]) : null;
  } catch {
    return null;
  }
}

function writeCache(list: ProjectPhase[]) {
  if (Platform.OS !== 'web') return;
  try {
    window.localStorage.setItem(CACHE_KEY, JSON.stringify(list));
  } catch {
    // ignore
  }
}

// ---------- phases ----------

const COLUMNS = 'id, project_id, parent_id, name, target_date, start_date, done, weight, client_pct, my_pct, sort, created_by, created_at, updated_at';

export const sortPhases = (list: ProjectPhase[]) =>
  [...list].sort(
    (a, b) => Number(a.done) - Number(b.done) || a.target_date.localeCompare(b.target_date) || a.sort - b.sort || a.name.localeCompare(b.name)
  );

/** All phases (every project). Few rows, so one query serves every screen. */
export async function loadPhases(userId: string): Promise<ProjectPhase[]> {
  const { data, error } = await supabase.from('project_phases').select(COLUMNS).eq('user_id', userId);
  if (error || !data) return readCache() ?? [];
  const num = (v: unknown) => (v == null ? null : Number(v));
  const list = sortPhases(
    applyPmPhaseSpan((data as ProjectPhase[]).map((p) => ({ ...p, done: !!p.done, weight: num(p.weight), client_pct: num(p.client_pct), my_pct: num(p.my_pct) })))
  );
  writeCache(list);
  return list;
}

export async function createPhase(
  userId: string,
  fields: { project_id: string; name: string; target_date: string; parent_id?: string | null }
): Promise<ProjectPhase> {
  const now = new Date().toISOString();
  const row: ProjectPhase = {
    id: generateId(),
    project_id: fields.project_id,
    name: fields.name.trim(),
    target_date: fields.target_date,
    start_date: null,
    parent_id: fields.parent_id ?? null,
    done: false,
    weight: null,
    client_pct: null,
    my_pct: null,
    sort: Date.now() % 1_000_000_000,
    created_by: null,
    created_at: now,
    updated_at: now,
  };
  const { error } = await supabase.from('project_phases').insert({ user_id: userId, ...row });
  if (error) throw error;
  return row;
}

export async function updatePhase(
  userId: string,
  id: string,
  fields: Partial<Pick<ProjectPhase, 'name' | 'target_date' | 'start_date' | 'done' | 'weight' | 'client_pct' | 'my_pct' | 'parent_id'>>
): Promise<void> {
  const { error } = await supabase
    .from('project_phases')
    .update({ ...fields, updated_at: new Date().toISOString() })
    .eq('user_id', userId)
    .eq('id', id);
  if (error) throw error;
  // The start is never after the end: moving the end earlier pulls the start back with it.
  if (fields.target_date && fields.start_date === undefined) {
    const { error: e2 } = await supabase.from('project_phases').update({ start_date: fields.target_date }).eq('user_id', userId).eq('id', id).gt('start_date', fields.target_date);
    if (e2) throw e2;
  }
}

/** Ids of a phase and every phase inside it, at any depth. */
export function phaseAndDescendants(phases: ProjectPhase[], id: string): Set<string> {
  const out = new Set([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const p of phases) if (p.parent_id && out.has(p.parent_id) && !out.has(p.id)) (out.add(p.id), (grew = true));
  }
  return out;
}

/** Deletes a phase (unlink its tasks first with updateTask). */
export async function deletePhase(userId: string, id: string): Promise<void> {
  const { error } = await supabase.from('project_phases').delete().eq('user_id', userId).eq('id', id);
  if (error) throw error;
}

// ---------- project % done (manual) ----------

/**
 * Weight of each phase in the project: its own weight when set; phases without
 * one share what's left of 100% evenly.
 */
export function phaseWeights(phases: ProjectPhase[]): Map<string, number> {
  const set = phases.filter((p) => p.weight != null);
  const unset = phases.filter((p) => p.weight == null);
  const left = Math.max(0, 100 - set.reduce((s, p) => s + (p.weight ?? 0), 0));
  const out = new Map<string, number>();
  for (const p of set) out.set(p.id, p.weight ?? 0);
  for (const p of unset) out.set(p.id, unset.length ? left / unset.length : 0);
  return out;
}

/** Project % done (0-100) by client and by João: sum of phase weight x phase %. */
export function projectProgress(all: ProjectPhase[]): { client: number; mine: number; weightTotal: number } {
  const phases = all.filter((p) => !p.parent_id);
  const w = phaseWeights(phases);
  let client = 0;
  let mine = 0;
  for (const p of phases) {
    const wt = w.get(p.id) ?? 0;
    client += (wt * (p.client_pct ?? 0)) / 100;
    mine += (wt * (p.my_pct ?? 0)) / 100;
  }
  const weightTotal = [...w.values()].reduce((s, x) => s + x, 0);
  return { client: Math.round(client * 10) / 10, mine: Math.round(mine * 10) / 10, weightTotal: Math.round(weightTotal * 10) / 10 };
}

// ---------- progress and risk ----------

export type PhaseRiskLevel = 'done' | 'ok' | 'tight' | 'at_risk' | 'overdue' | 'no_tasks';

export interface PhaseStatus {
  phase: ProjectPhase;
  /** Linked tasks (meetings left out), cancelled not counted. */
  done: number;
  total: number;
  /** Hours still left on its open tasks (estimate minus time logged). */
  remaining: number;
  /** Open linked tasks without an estimate (not in `remaining`). */
  noEstimate: number;
  /** Work hours from today to the target date (meetings and daily buffer taken off). */
  capacity: number;
  /** Hours of everything due by the target date: phases due by then plus work tasks due by then. */
  committed: number;
  level: PhaseRiskLevel;
}

export const RISK_LABELS: Record<PhaseRiskLevel, string> = {
  done: '✓ Done',
  ok: 'On track',
  tight: '⚠ Tight',
  at_risk: '🔴 At risk',
  overdue: '🔴 Date passed',
  no_tasks: 'No tasks linked',
};

/**
 * Work hours available on [fromKey, toKey]: each work day's hours, minus the
 * daily buffer and the meetings of open work projects that day.
 */
export function capacityBetween(
  settings: WorkSettings,
  tasks: Task[],
  projectsById: Map<string, Project>,
  fromKey: string,
  toKey: string
): number {
  if (toKey < fromKey) return 0;
  const buffer = Math.max(0, (settings.bufferMinutes ?? 0) / 60);
  const meetings = tasks.filter((t) => {
    const p = projectsById.get(t.project_id);
    return isMeeting(t) && p?.kind === 'work' && !p.is_closed;
  });
  let total = 0;
  const d = fromDateKey(fromKey);
  for (let i = 0; i < 800; i++) {
    const key = toDateKey(d);
    if (key > toKey) break;
    if (isWorkDay(settings, d)) {
      let hours = settings.hoursPerDay - Math.min(buffer, settings.hoursPerDay);
      for (const m of meetings) if (occursOn(m, key)) hours -= meetingHours(m);
      total += Math.max(0, hours);
    }
    d.setDate(d.getDate() + 1);
  }
  return round(total);
}

/** Open hours left on a task (0 when used up); null when it has no estimate. */
function hoursLeft(t: Task): number | null {
  if (currentEstimate(t) == null) return null;
  return Math.max(0, remainingHours(t));
}

/** Progress and deadline risk of each phase. */
export function phaseStatuses(opts: {
  phases: ProjectPhase[];
  tasks: Task[];
  projects: Project[];
  settings: WorkSettings;
  today?: string;
}): Map<string, PhaseStatus> {
  const { phases, tasks, projects, settings } = opts;
  const today = opts.today ?? toDateKey(new Date());
  const projectsById = new Map(projects.map((p) => [p.id, p]));
  const phasesById = new Map(phases.map((p) => [p.id, p]));
  // Someone else's tasks are reminders only: they don't count toward risk or progress.
  const work = tasks.filter((t) => !isMeeting(t) && !isRepeatingTask(t) && !t.assignee?.trim());
  const byPhase = new Map<string, Task[]>();
  for (const t of work) {
    if (!t.phase_id || !phasesById.has(t.phase_id)) continue;
    byPhase.set(t.phase_id, [...(byPhase.get(t.phase_id) ?? []), t]);
  }
  const out = new Map<string, PhaseStatus>();
  for (const phase of phases) {
    // A phase's work includes the tasks of the phases inside it.
    const ids = phaseAndDescendants(phases, phase.id);
    const linked = [...ids].flatMap((id) => byPhase.get(id) ?? []).filter((t) => t.status !== 'cancelled');
    const open = linked.filter(isOpen);
    const remaining = round(open.reduce((s, t) => s + (hoursLeft(t) ?? 0), 0));
    const noEstimate = open.filter((t) => currentEstimate(t) == null).length;
    const capacity = capacityBetween(settings, tasks, projectsById, today, phase.target_date);
    // Everything else that has to be done by the same date competes for that time.
    let committed = 0;
    for (const t of work) {
      if (!isOpen(t)) continue;
      const p = projectsById.get(t.project_id);
      if (p?.kind !== 'work' || p.is_closed) continue;
      const ph = t.phase_id ? phasesById.get(t.phase_id) : undefined;
      const by = ph && !ph.done && isManaged(projectsById.get(ph.project_id)) ? ph.target_date : t.due_date;
      if (by && by <= phase.target_date) committed += hoursLeft(t) ?? 0;
    }
    committed = round(committed);
    let level: PhaseRiskLevel;
    if (phase.done) level = 'done';
    else if (isPmPhase(phase) && PM_PHASE_SPANS_PROJECT) level = 'ok'; // ongoing: never late, never "no tasks"
    else if (phase.weight === 0 && (phase.target_date < today || linked.length === 0)) level = 'ok';
    else if (phase.target_date < today) level = 'overdue';
    else if (linked.length === 0) level = 'no_tasks';
    else if (remaining > capacity) level = 'at_risk';
    else if (committed > capacity) level = 'tight';
    else level = 'ok';
    out.set(phase.id, {
      phase,
      done: linked.filter((t) => t.status === 'done').length,
      total: linked.length,
      remaining,
      noEstimate,
      capacity,
      committed,
      level,
    });
  }
  return out;
}

/** One line explaining a phase's status, e.g. "12h left, 9h of work time before 30/01". */
export function riskText(s: PhaseStatus): string {
  const date = `${s.phase.target_date.slice(8, 10)}/${s.phase.target_date.slice(5, 7)}`;
  const parts: string[] = [];
  if (s.total) parts.push(`${s.done} of ${s.total} tasks done`);
  if (s.level === 'done' || s.level === 'no_tasks') return parts.join(' · ') || (s.level === 'no_tasks' ? 'Link tasks to see if it fits' : '');
  if (s.level === 'overdue') return [...parts, `target was ${date}`].join(' · ');
  parts.push(`${fmt(s.remaining)} left, ${fmt(s.capacity)} of work time until ${date}`);
  if (s.level === 'tight') parts.push(`${fmt(s.committed)} of work is due by then overall`);
  if (s.noEstimate) parts.push(`${s.noEstimate} without estimate`);
  return parts.join(' · ');
}

const fmt = (h: number) => `${Math.round(h * 10) / 10}h`;

// ---------- next action ----------

export type NextActionProblem = 'missing' | 'finished' | 'waiting' | 'locked' | null;

/** Why a managed project's next action needs attention (null = fine). */
export function nextActionProblem(project: Project, tasksById: Map<string, Task>): NextActionProblem {
  if (!isManaged(project)) return null;
  const t = project.next_action_task_id ? tasksById.get(project.next_action_task_id) : undefined;
  if (!t || t.project_id !== project.id) return 'missing';
  if (!isOpen(t)) return 'finished';
  if (t.waiting_on) return 'waiting';
  if (t.blocked) return 'locked';
  return null;
}

export const NEXT_ACTION_PROBLEM_TEXT: Record<Exclude<NextActionProblem, null>, string> = {
  missing: 'has nothing to do next',
  finished: 'its next action is finished',
  waiting: 'its next action is waiting on someone',
  locked: 'its next action waits for another task',
};

/** Open tasks a project's next action can be picked from (not meetings, not waiting first). */
export function nextActionCandidates(project: Project, tasks: Task[]): Task[] {
  return tasks
    .filter((t) => t.project_id === project.id && isOpen(t) && !isMeeting(t))
    .sort((a, b) => Number(!!a.waiting_on || !!a.blocked) - Number(!!b.waiting_on || !!b.blocked) || (a.due_date ?? '9999').localeCompare(b.due_date ?? '9999'));
}
