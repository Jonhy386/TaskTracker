// Slipped tasks in the Friday review: tasks that were in the week's frozen
// plan but aren't done. João decides on each one (Next week / New estimate /
// Waiting on someone / Drop), and the decision is kept on the week's baseline
// (week_plan_baselines.slip_decisions) so the step remembers what's handled.
// When a slipped task is linked to one of the week's objectives, the decision
// also lights that objective yellow or red and writes its reason (Portuguese,
// for the plan email), so it isn't typed twice.
// Pure functions, apart from the two load/save helpers at the bottom.
import { isRepeatingTask, isMeeting } from './meetings';
import type { ObjectiveStatus, WeeklyObjective } from './fridayReview';
import { supabase } from './supabase';
import type { Task } from './types';

export type SlipKind = 'next_week' | 'estimate' | 'waiting' | 'drop' | 'ignore';

export interface SlipDecision {
  kind: SlipKind;
  /** New total estimate (kind 'estimate'). */
  hours?: number | null;
  /** Who it waits on (kind 'waiting'). */
  waiting_on?: string | null;
  at: string;
}

export type SlipDecisions = Record<string, SlipDecision>;

const isOpen = (t: Task) => t.status === 'not_started' || t.status === 'in_progress';

/**
 * Planned-not-done task ids that still need a decision on Friday: open, not a
 * meeting, not repeating (their next occurrence comes back on its own).
 * Already-decided ones are kept in the list (shown as done) so a decision can
 * be changed.
 */
export function slippedTasks(plannedNotDone: { task_id: string }[], tasksById: Map<string, Task>, decisions: SlipDecisions): Task[] {
  const out: Task[] = [];
  for (const r of plannedNotDone) {
    const t = tasksById.get(r.task_id);
    if (!t || isMeeting(t) || isRepeatingTask(t)) continue;
    if (!isOpen(t) && !decisions[t.id]) continue;
    out.push(t);
  }
  return out;
}

/** Objective colour a decision implies: waiting on someone = red (blocked), anything else still moving = yellow. Drop leaves it alone. */
export function slipColor(kind: SlipKind): ObjectiveStatus | null {
  if (kind === 'waiting') return 'blocked';
  if (kind === 'drop' || kind === 'ignore') return null; // ignore = still happening this week, leave it
  return 'in_progress';
}

const fmtH = (h: number) => `${Number.isInteger(h) ? h : h.toFixed(1).replace('.', ',')}h`;

/** Short Portuguese reason for the plan email. `prefix` names the task when the objective has more than one. */
export function slipPhrase(d: Pick<SlipDecision, 'kind' | 'hours' | 'waiting_on'>, nextWeekNumber: number, prefix?: string): string | null {
  let s: string | null = null;
  if (d.kind === 'next_week') s = `passa para a semana ${nextWeekNumber}`;
  if (d.kind === 'estimate') s = d.hours ? `mais trabalho do que o previsto (${fmtH(d.hours)})` : 'mais trabalho do que o previsto';
  if (d.kind === 'waiting') s = d.waiting_on?.trim() ? `à espera de ${d.waiting_on.trim()}` : 'à espera de resposta';
  if (!s) return null;
  return prefix ? `${prefix}: ${s}` : s.charAt(0).toUpperCase() + s.slice(1);
}

/** Remove one phrase from a "; "-joined reason. */
function dropPhrase(reason: string, phrase: string): string {
  return reason
    .split(';')
    .map((x) => x.trim())
    .filter((x) => x && x !== phrase)
    .join('; ');
}

/**
 * Objective updates for a decision on `task`: every objective of the week that
 * links the task and isn't green gets the colour (red wins over yellow) and the
 * phrase appended to its reason. The phrase of a previous decision on the same
 * task is taken out first, so changing your mind doesn't leave both.
 */
export function objectiveUpdatesForSlip(args: {
  task: Task;
  decision: Pick<SlipDecision, 'kind' | 'hours' | 'waiting_on'>;
  previous?: SlipDecision;
  objectives: WeeklyObjective[];
  nextWeekNumber: number;
}): { phrase: string | null; updates: { id: string; status: ObjectiveStatus | null; reason: string | null }[] } {
  const { task, decision, previous, objectives, nextWeekNumber } = args;
  const linked = objectives.filter((o) => o.task_ids.includes(task.id) && o.status !== 'achieved');
  let phrase: string | null = null;
  const updates: { id: string; status: ObjectiveStatus | null; reason: string | null }[] = [];
  for (const o of linked) {
    const p = slipPhrase(decision, nextWeekNumber, o.task_ids.length > 1 ? task.title : undefined);
    phrase = phrase ?? p;
    let reason = o.reason ?? '';
    if (previous) {
      const old = slipPhrase(previous, nextWeekNumber, o.task_ids.length > 1 ? task.title : undefined);
      if (old) reason = dropPhrase(reason, old);
    }
    if (p && !reason.split(';').map((x) => x.trim()).includes(p)) reason = reason ? `${reason}; ${p}` : p;
    const color = slipColor(decision.kind);
    let status = o.status;
    if (color === 'blocked') status = 'blocked';
    else if (color === 'in_progress' && (!status || (status === 'blocked' && previous?.kind === 'waiting'))) status = 'in_progress';
    updates.push({ id: o.id, status, reason: reason || null });
  }
  return { phrase, updates };
}

// ---------- storage (on the week's baseline row) ----------

export async function loadSlipDecisions(userId: string, weekStart: string): Promise<SlipDecisions> {
  const { data, error } = await supabase
    .from('week_plan_baselines')
    .select('slip_decisions')
    .eq('user_id', userId)
    .eq('week_start', weekStart)
    .maybeSingle();
  if (error || !data) return {};
  return ((data as { slip_decisions?: SlipDecisions }).slip_decisions ?? {}) as SlipDecisions;
}

export async function saveSlipDecisions(userId: string, weekStart: string, decisions: SlipDecisions): Promise<void> {
  const { error } = await supabase
    .from('week_plan_baselines')
    .update({ slip_decisions: decisions })
    .eq('user_id', userId)
    .eq('week_start', weekStart);
  if (error) throw error;
}
