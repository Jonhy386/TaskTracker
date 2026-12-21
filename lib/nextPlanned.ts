// Today tops its list up to 5 tasks with the next ones planned in Plan my week
// (João, 21 Dec: "always try and show 5", e.g. 3 from today + 2 from tomorrow).
import type { SavedWeekPlan } from './weekPlans';

export const TODAY_TARGET = 5;

export interface NextPlanned {
  task_id: string;
  /** First planned day for this task after today (or an earlier, slipped day). */
  date: string;
  /** Planned on a day of this week that's already over and not done. */
  slipped: boolean;
}

/**
 * Planned tasks other than today's, in the order to show them: slipped ones
 * from earlier days first, then tomorrow onward, then next week's plan.
 * Meetings and repeating-task occurrences are left out (Today lists those itself).
 */
export function nextPlannedTasks(plans: (SavedWeekPlan | null)[], todayKey: string): NextPlanned[] {
  const days = plans
    .flatMap((p) => p?.days ?? [])
    .filter((d) => d.date !== todayKey)
    .sort((a, b) => a.date.localeCompare(b.date));
  const seen = new Set<string>();
  const out: NextPlanned[] = [];
  for (const d of days) {
    for (const i of d.items) {
      if (i.meeting || i.occurrence || seen.has(i.task_id)) continue;
      seen.add(i.task_id);
      out.push({ task_id: i.task_id, date: d.date, slipped: d.date < todayKey });
    }
  }
  return out;
}

/** Short tag for a row: "Tue 22", or "from Mon 21" when it slipped. */
export function nextPlannedTag(n: NextPlanned): string {
  const [y, m, d] = n.date.split('-').map(Number);
  const day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(y, m - 1, d).getDay()];
  return n.slipped ? `from ${day} ${d}` : `${day} ${d}`;
}
