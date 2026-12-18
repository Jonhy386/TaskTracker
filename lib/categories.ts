// Task categories (Dec 2026): an optional type of work on each task, such as
// "Configuration" or "Specification", used to see how far estimates are from
// the time actually logged. A category is free text on tasks.category; the
// picker offers the defaults below plus every category already in use.
import type { SQLiteDatabase } from 'expo-sqlite';
import type { Task } from './types';

export const DEFAULT_CATEGORIES = ['Configuration', 'Specification', 'Development', 'Testing', 'Support', 'Meeting prep', 'Minutes'];

/** Category a task counts under: its own, or the obvious one for meetings and meeting follow-ups. */
export function effectiveCategory(t: Pick<Task, 'category' | 'task_type' | 'link_kind'>): string | null {
  if (t.category?.trim()) return t.category.trim();
  if (t.link_kind === 'minutes') return 'Minutes';
  if (t.link_kind === 'prep') return 'Meeting prep';
  if (t.task_type === 'meeting') return 'Meeting';
  return null;
}

/** Tidies a typed category ("  configuration " -> "Configuration"); empty = none. */
export function cleanCategory(text: string | null | undefined): string | null {
  const t = (text ?? '').trim().replace(/\s+/g, ' ');
  if (!t) return null;
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/** Defaults first, then the other categories already used, alphabetically. */
export async function listCategories(db: SQLiteDatabase): Promise<string[]> {
  const rows = await db.getAllAsync<{ category: string }>(
    "SELECT DISTINCT category FROM tasks WHERE category IS NOT NULL AND TRIM(category) != ''"
  );
  const seen = new Set(DEFAULT_CATEGORIES.map((c) => c.toLowerCase()));
  const extra = rows
    .map((r) => r.category.trim())
    .filter((c) => {
      const k = c.toLowerCase();
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    })
    .sort((a, b) => a.localeCompare(b));
  return [...DEFAULT_CATEGORIES, ...extra];
}

/** Open and finished tasks with no category yet (meetings and follow-ups count as classified). */
export async function listUnclassifiedTasks(db: SQLiteDatabase): Promise<Task[]> {
  const rows = await db.getAllAsync<Task>(
    `SELECT * FROM tasks
     WHERE (category IS NULL OR TRIM(category) = '')
       AND task_type != 'meeting' AND link_kind IS NULL AND status != 'cancelled'
     ORDER BY status = 'done', updated_at DESC`
  );
  return rows;
}

export async function countUnclassifiedTasks(db: SQLiteDatabase): Promise<number> {
  const row = await db.getFirstAsync<{ n: number }>(
    `SELECT COUNT(*) AS n FROM tasks
     WHERE (category IS NULL OR TRIM(category) = '')
       AND task_type != 'meeting' AND link_kind IS NULL AND status != 'cancelled'`
  );
  return row?.n ?? 0;
}

// --- Estimate vs actual ---

export interface AccuracyRow {
  key: string;
  label: string;
  color?: string;
  tasks: number;
  estimateHours: number;
  actualHours: number;
  /** actual / estimate, e.g. 1.4 = takes 40% longer than estimated. */
  ratio: number;
}

export interface AccuracyTask {
  id: string;
  title: string;
  project_id: string;
  category: string | null;
  estimate_hours: number;
  total_time_seconds: number;
  finished: string;
}

/**
 * Finished one-off tasks with an estimate and logged time, finished on or after `since`
 * ('YYYY-MM-DD', or null for all). "Finished" = last time logged on it, else last update.
 */
export async function listAccuracyTasks(db: SQLiteDatabase, since: string | null): Promise<AccuracyTask[]> {
  const rows = await db.getAllAsync<Task & { last_session: string | null }>(
    `SELECT t.*, (SELECT MAX(COALESCE(s.end_time, s.start_time)) FROM time_sessions s WHERE s.task_id = t.id) AS last_session
     FROM tasks t
     WHERE t.status = 'done' AND t.estimate_hours > 0 AND t.total_time_seconds > 0
       AND t.task_type != 'meeting' AND (t.repeat_days IS NULL OR t.repeat_days = '')`
  );
  return rows
    .map((t) => ({
      id: t.id,
      title: t.title,
      project_id: t.project_id,
      category: effectiveCategory(t),
      estimate_hours: Number(t.estimate_hours),
      total_time_seconds: t.total_time_seconds,
      finished: (t.last_session ?? t.updated_at).slice(0, 10),
    }))
    .filter((t) => !since || t.finished >= since);
}

/** Sums tasks into rows by `keyOf`, biggest estimate first. */
export function groupAccuracy(
  tasks: AccuracyTask[],
  keyOf: (t: AccuracyTask) => string,
  labelOf: (key: string) => { label: string; color?: string }
): AccuracyRow[] {
  const map = new Map<string, AccuracyRow>();
  for (const t of tasks) {
    const key = keyOf(t);
    let row = map.get(key);
    if (!row) {
      row = { key, ...labelOf(key), tasks: 0, estimateHours: 0, actualHours: 0, ratio: 1 };
      map.set(key, row);
    }
    row.tasks += 1;
    row.estimateHours += t.estimate_hours;
    row.actualHours += t.total_time_seconds / 3600;
  }
  return [...map.values()]
    .map((r) => ({ ...r, ratio: r.estimateHours > 0 ? r.actualHours / r.estimateHours : 1 }))
    .sort((a, b) => b.estimateHours - a.estimateHours);
}

/** "Takes 40% longer", "Takes 20% less", "On target". */
export function describeRatio(ratio: number): string {
  const pct = Math.round((ratio - 1) * 100);
  if (Math.abs(pct) < 10) return 'On target';
  return pct > 0 ? `Takes ${pct}% longer` : `Takes ${-pct}% less`;
}

/** Ratio for a category, once there are at least `min` finished tasks in it. */
export async function categoryRatio(db: SQLiteDatabase, category: string, min = 3): Promise<AccuracyRow | null> {
  const key = category.trim().toLowerCase();
  const tasks = (await listAccuracyTasks(db, null)).filter((t) => (t.category ?? '').toLowerCase() === key);
  if (tasks.length < min) return null;
  return groupAccuracy(tasks, () => key, () => ({ label: category }))[0] ?? null;
}
