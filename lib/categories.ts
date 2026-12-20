// Task categories (Dec 2026): an optional type of work on each task, such as
// "Configuration" or "Specification", used to see how far estimates are from
// the time actually logged. The categories are their own list (see "The
// category list" below); tasks.category holds the name of one of them.
import type { SQLiteDatabase } from 'expo-sqlite';
import { Platform } from 'react-native';
import { supabase } from './supabase';
import { enqueueSync } from './syncOutbox';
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

// --- The category list (Dec 2026) ---
// Categories are their own list, kept in Supabase (user_settings.categories)
// so phone, PC and the Claude connector share it. A task stores the name of
// one of them in tasks.category. Renaming or removing a category updates the
// tasks that use it. Cached in localStorage on web for offline use.

const CACHE_KEY = 'task_categories';

function readCache(): string[] | null {
  if (Platform.OS !== 'web') return null;
  try {
    const raw = window.localStorage.getItem(CACHE_KEY);
    return raw ? (JSON.parse(raw) as string[]) : null;
  } catch {
    return null;
  }
}

function writeCache(list: string[]) {
  if (Platform.OS !== 'web') return;
  try {
    window.localStorage.setItem(CACHE_KEY, JSON.stringify(list));
  } catch {
    // ignore (private mode / quota)
  }
}

async function currentUserId(): Promise<string | null> {
  const { data } = await supabase.auth.getSession();
  return data.session?.user.id ?? null;
}

/** Same name ignoring case and extra spaces. */
export const sameCategory = (a: string | null | undefined, b: string | null | undefined) =>
  !!a && !!b && a.trim().replace(/\s+/g, ' ').toLowerCase() === b.trim().replace(/\s+/g, ' ').toLowerCase();

/** Defaults plus the categories already used on tasks (before the list existed, or offline). */
async function legacyCategories(db: SQLiteDatabase): Promise<string[]> {
  const rows = await db.getAllAsync<{ category: string }>(
    "SELECT DISTINCT category FROM tasks WHERE category IS NOT NULL AND TRIM(category) != ''"
  );
  const out = [...DEFAULT_CATEGORIES];
  for (const r of rows) if (!out.some((c) => sameCategory(c, r.category))) out.push(r.category.trim());
  return out;
}

/** The category list, in its saved order. */
export async function listCategories(db: SQLiteDatabase): Promise<string[]> {
  const userId = await currentUserId();
  if (userId) {
    const { data, error } = await supabase.from('user_settings').select('categories').eq('user_id', userId).maybeSingle();
    if (!error && Array.isArray(data?.categories)) {
      writeCache(data.categories as string[]);
      return data.categories as string[];
    }
  }
  return readCache() ?? legacyCategories(db);
}

async function saveCategories(list: string[]): Promise<void> {
  writeCache(list);
  const userId = await currentUserId();
  if (!userId) throw new Error('Not signed in');
  const { error } = await supabase
    .from('user_settings')
    .update({ categories: list, updated_at: new Date().toISOString() })
    .eq('user_id', userId);
  if (error) throw error;
}

/** Adds a category to the list (if it isn't there yet) and returns its name as listed. */
export async function addCategory(db: SQLiteDatabase, name: string): Promise<string> {
  const clean = cleanCategory(name);
  if (!clean) throw new Error('Type a name for the category.');
  const list = await listCategories(db);
  const existing = list.find((c) => sameCategory(c, clean));
  if (existing) return existing;
  await saveCategories([...list, clean]);
  return clean;
}

async function setTasksCategory(db: SQLiteDatabase, from: string, to: string | null): Promise<number> {
  const rows = await db.getAllAsync<{ id: string }>(
    "SELECT id FROM tasks WHERE category IS NOT NULL AND LOWER(TRIM(category)) = LOWER(TRIM(?))",
    from
  );
  const now = new Date().toISOString();
  for (const r of rows) {
    await db.runAsync('UPDATE tasks SET category = ?, updated_at = ? WHERE id = ?', to, now, r.id);
    await enqueueSync(db, 'tasks', r.id, 'upsert');
  }
  return rows.length;
}

/**
 * Renames a category everywhere: in the list and on every task that uses it.
 * Renaming onto another existing category merges the two. Returns how many tasks changed.
 */
export async function renameCategory(db: SQLiteDatabase, from: string, to: string): Promise<number> {
  const clean = cleanCategory(to);
  if (!clean) throw new Error('Type a name for the category.');
  const list = await listCategories(db);
  const target = list.find((c) => sameCategory(c, clean) && !sameCategory(c, from)) ?? clean;
  const next: string[] = [];
  for (const c of list) {
    const name = sameCategory(c, from) ? target : c;
    if (!next.some((x) => sameCategory(x, name))) next.push(name);
  }
  if (!next.some((x) => sameCategory(x, target))) next.push(target);
  await saveCategories(next);
  return setTasksCategory(db, from, target);
}

/** Removes a category from the list; its tasks become unclassified. Returns how many tasks changed. */
export async function removeCategory(db: SQLiteDatabase, name: string): Promise<number> {
  const list = await listCategories(db);
  await saveCategories(list.filter((c) => !sameCategory(c, name)));
  return setTasksCategory(db, name, null);
}

/** Tasks per category name (lower-cased), not counting cancelled ones. */
export async function countTasksByCategory(db: SQLiteDatabase): Promise<Record<string, number>> {
  const rows = await db.getAllAsync<{ k: string; n: number }>(
    "SELECT LOWER(TRIM(category)) AS k, COUNT(*) AS n FROM tasks WHERE category IS NOT NULL AND TRIM(category) != '' AND status != 'cancelled' AND (assignee IS NULL OR TRIM(assignee) = '') GROUP BY k"
  );
  return Object.fromEntries(rows.map((r) => [r.k, r.n]));
}

// Categories are for work only: tasks in personal projects are never "unclassified".
const WORK_ONLY = "project_id NOT IN (SELECT id FROM projects WHERE kind = 'personal')";

/** Open and finished work tasks with no category yet (meetings and follow-ups count as classified). */
export async function listUnclassifiedTasks(db: SQLiteDatabase): Promise<Task[]> {
  const rows = await db.getAllAsync<Task>(
    `SELECT * FROM tasks
     WHERE (category IS NULL OR TRIM(category) = '')
       AND task_type != 'meeting' AND link_kind IS NULL AND status != 'cancelled'
       AND ${WORK_ONLY} AND (assignee IS NULL OR TRIM(assignee) = '')
     ORDER BY status = 'done', updated_at DESC`
  );
  return rows;
}

export async function countUnclassifiedTasks(db: SQLiteDatabase): Promise<number> {
  const row = await db.getFirstAsync<{ n: number }>(
    `SELECT COUNT(*) AS n FROM tasks
     WHERE (category IS NULL OR TRIM(category) = '')
       AND task_type != 'meeting' AND link_kind IS NULL AND status != 'cancelled'
       AND ${WORK_ONLY} AND (assignee IS NULL OR TRIM(assignee) = '')`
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
 * Finished one-off work tasks with an estimate and logged time, finished on or after `since`
 * ('YYYY-MM-DD', or null for all). "Finished" = last time logged on it, else last update.
 */
export async function listAccuracyTasks(db: SQLiteDatabase, since: string | null): Promise<AccuracyTask[]> {
  const rows = await db.getAllAsync<Task & { last_session: string | null }>(
    `SELECT t.*, (SELECT MAX(COALESCE(s.end_time, s.start_time)) FROM time_sessions s WHERE s.task_id = t.id) AS last_session
     FROM tasks t
     WHERE t.status = 'done' AND t.estimate_hours > 0 AND t.total_time_seconds > 0
       AND t.task_type != 'meeting' AND (t.repeat_days IS NULL OR t.repeat_days = '')
       AND (t.assignee IS NULL OR TRIM(t.assignee) = '')
       AND t.${WORK_ONLY}`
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
