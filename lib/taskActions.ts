// Small task helpers shared by the desktop screens.
import type { SQLiteDatabase } from 'expo-sqlite';
import { effectiveDue, isRepeatingTask, nextOpenOccurrence } from './meetings';
import { getRunningSession, markOccurrenceDone, markTaskDone, stopTimer } from './queries';
import type { Task } from './types';
import { fromDateKey, isWorkDay, startOfWeek, toDateKey } from './workCalendar';
import { getCachedWorkSettings } from './workSettings';

export const skipNonWork = (d: string) => !isWorkDay(getCachedWorkSettings(), fromDateKey(d));

/** Due date to show/sort by (next open occurrence for repeating tasks). */
export const dueOf = (t: Task) => effectiveDue(t, skipNonWork);

/** Done: closes this occurrence of a repeating task, or the whole task. */
export async function completeTask(db: SQLiteDatabase, task: Task, occurrence?: string) {
  // Its timer is running: stop it (the paused task before it resumes).
  const running = await getRunningSession(db);
  if (running?.task_id === task.id) await stopTimer(db, running.id);
  // A planned row knows its own occurrence; otherwise the next open one.
  const next = isRepeatingTask(task) ? occurrence ?? nextOpenOccurrence(task, skipNonWork) : null;
  if (next) await markOccurrenceDone(db, task, next);
  else await markTaskDone(db, task.id);
}

export type DueGroup = 'Overdue' | 'Today' | 'This week' | 'Later' | 'No date';
export const DUE_GROUPS: DueGroup[] = ['Overdue', 'Today', 'This week', 'Later', 'No date'];

export function dueGroup(due: string | null, today = toDateKey(new Date())): DueGroup {
  if (!due) return 'No date';
  if (due < today) return 'Overdue';
  if (due === today) return 'Today';
  const sunday = new Date(startOfWeek(new Date()));
  sunday.setDate(sunday.getDate() + 6);
  return due <= toDateKey(sunday) ? 'This week' : 'Later';
}

/** Short due label for compact rows: Today, Tomorrow, Wed, 23/12. */
export function shortDue(due: string | null, today = toDateKey(new Date())): string {
  if (!due) return '';
  const d = fromDateKey(due);
  const t = fromDateKey(today);
  const diff = Math.round((d.getTime() - t.getTime()) / 864e5);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Tomorrow';
  if (diff === -1) return 'Yesterday';
  if (diff > 1 && diff < 7) return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getDay()];
  return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}`;
}
