// A task has one estimate on screen, but two values underneath:
// - estimate_hours: the first estimate, fixed once time is logged on the task
//   (it feeds "Estimates vs actual").
// - revised_estimate_hours: the user's updated total once the task is ongoing
//   (more work found, scope changed). Planning, risk and the widget use it.
// The Estimate box edits the first one until time is logged, then the second.
import type { Task } from './types';

type EstimateFields = Pick<Task, 'estimate_hours' | 'total_time_seconds' | 'task_type' | 'repeat_days'> & {
  revised_estimate_hours?: number | null;
};

/** Repeating tasks keep one per-occurrence estimate, so they never switch. */
export function estimateLocked(t: EstimateFields): boolean {
  return (t.total_time_seconds ?? 0) > 0 && !(t.task_type !== 'meeting' && t.repeat_days);
}

/** The estimate to plan with: the updated one if set, else the first one. */
export function currentEstimate(t: Pick<Task, 'estimate_hours'> & { revised_estimate_hours?: number | null }): number | null {
  return t.revised_estimate_hours ?? t.estimate_hours ?? null;
}

/**
 * Fields to save for a value typed in the Estimate box.
 * Before any time is logged it sets the first estimate; after, the updated one
 * (cleared again when it matches the first estimate).
 */
export function estimateFields(
  t: EstimateFields,
  hours: number | null
): { estimate_hours?: number | null; revised_estimate_hours?: number | null } {
  if (!estimateLocked(t)) return { estimate_hours: hours, revised_estimate_hours: null };
  if (t.estimate_hours == null) return { estimate_hours: hours, revised_estimate_hours: null };
  if (hours === t.estimate_hours) return { revised_estimate_hours: null };
  return { revised_estimate_hours: hours };
}
