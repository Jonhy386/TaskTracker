// Task dependencies (tasks.waits_for, set in Project plans) and planning.
// A task that waits for others goes into a week only once everything it
// waits for is out of the way before that week: done, or (mine) planned in
// an earlier week, or (someone else's) due before that week starts.
import type { SQLiteDatabase } from 'expo-sqlite';
import { waitsForIds } from './queries';
import { supabase } from './supabase';
import type { PlanDay } from './planner';

const OPEN = new Set(['not_started', 'in_progress']);

/**
 * Ids of tasks that wait for other, still open tasks but may still be planned
 * in the week starting `weekStart` (see top of file). `currentWeekStart`:
 * Monday of this week (earlier weeks' plans don't count).
 */
export async function unlockedForWeek(
  db: SQLiteDatabase,
  userId: string,
  weekStart: string,
  currentWeekStart: string
): Promise<Set<string>> {
  const rows = await db.getAllAsync<{ id: string; status: string; due_date: string | null; assignee: string | null; waits_for: string | null }>(
    'SELECT id, status, due_date, assignee, waits_for FROM tasks'
  );
  const byId = new Map(rows.map((r) => [r.id, r]));
  const waiting = rows.filter((r) => OPEN.has(r.status) && !!r.waits_for?.trim());
  const out = new Set<string>();
  if (waiting.length === 0) return out;

  // My tasks planned in an earlier week (this week onward, before weekStart).
  const plannedEarlier = new Set<string>();
  if (weekStart > currentWeekStart) {
    const { data } = await supabase
      .from('week_plans')
      .select('days')
      .eq('user_id', userId)
      .gte('week_start', currentWeekStart)
      .lt('week_start', weekStart);
    for (const plan of (data ?? []) as { days: PlanDay[] }[])
      for (const day of plan.days ?? []) for (const item of day.items ?? []) if (!item.meeting && !item.excluded) plannedEarlier.add(item.task_id);
  }

  const readyBefore = (id: string) => {
    const d = byId.get(id);
    if (!d || !OPEN.has(d.status)) return true; // done, cancelled or gone
    if (d.assignee?.trim()) return !!d.due_date && d.due_date < weekStart; // someone else's: due before this week
    return plannedEarlier.has(id); // mine: planned in an earlier week
  };
  for (const t of waiting) if (waitsForIds(t).every(readyBefore)) out.add(t.id);
  return out;
}
