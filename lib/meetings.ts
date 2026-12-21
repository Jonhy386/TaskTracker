// Meetings: tasks with a fixed time slot on a date, optionally repeating
// weekly on some weekdays (starting at due_date, until the task is closed).
import type { Task } from './types';

const DAY_SHORT = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export function isMeeting(task: Pick<Task, 'task_type'>): boolean {
  return task.task_type === 'meeting';
}

/** Normalizes '9:5', '0930', '9h30', '9.30' to 'HH:MM'; undefined if invalid. */
export function parseTime(input: string): string | undefined {
  const s = input.trim().toLowerCase().replace(/h|\.|,/g, ':');
  let h: number;
  let m: number;
  if (/^\d{1,2}$/.test(s)) {
    h = Number(s);
    m = 0;
  } else if (/^\d{3,4}$/.test(s)) {
    h = Number(s.slice(0, -2));
    m = Number(s.slice(-2));
  } else {
    const match = s.match(/^(\d{1,2}):(\d{0,2})$/);
    if (!match) return undefined;
    h = Number(match[1]);
    m = Number(match[2] || 0);
  }
  if (h > 23 || m > 59) return undefined;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function minutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

export function meetingHours(task: Pick<Task, 'start_time' | 'end_time'>): number {
  if (!task.start_time || !task.end_time) return 0;
  return Math.max(0, Math.round(((minutes(task.end_time) - minutes(task.start_time)) / 60) * 100) / 100);
}

export function repeatDays(task: Pick<Task, 'repeat_days'>): number[] {
  return task.repeat_days ? task.repeat_days.split(',').map(Number).filter((n) => n >= 1 && n <= 7) : [];
}

function isoWeekday(date: string): number {
  const [y, m, d] = date.split('-').map(Number);
  const js = new Date(y, m - 1, d).getDay();
  return js === 0 ? 7 : js;
}

// --- One-week changes to a repeating series ---
// moved_dates: 'orig>new' pairs, comma-separated, e.g. '2026-12-19>2026-12-17'.
// 'orig>' (nothing after) = that week is skipped. The rest of the series
// stays on its usual weekdays. A moved occurrence is known by its new date
// (done_dates, time logs and week plans use the day it really happens).

/** Original date -> new date ('' = skipped). */
export function movedDates(task: Pick<Task, 'moved_dates'>): Map<string, string> {
  const map = new Map<string, string>();
  for (const pair of (task.moved_dates ?? '').split(',')) {
    const [from, to = ''] = pair.split('>');
    if (/^\d{4}-\d{2}-\d{2}$/.test(from ?? '') && (to === '' || /^\d{4}-\d{2}-\d{2}$/.test(to))) map.set(from, to);
  }
  return map;
}

/** Is `date` one of the series' usual days (before any one-week change)? */
export function onUsualDay(task: Pick<Task, 'repeat_days' | 'due_date'>, date: string): boolean {
  const days = repeatDays(task);
  if (days.length === 0 || !task.due_date || date < task.due_date) return false;
  return days.includes(isoWeekday(date));
}

/** If an occurrence was moved to `date`, its usual date; else null. */
export function movedFrom(task: Pick<Task, 'repeat_days' | 'due_date' | 'moved_dates'>, date: string): string | null {
  if (!task.moved_dates) return null;
  for (const [from, to] of movedDates(task)) if (to === date && onUsualDay(task, from)) return from;
  return null;
}

/** Does a repeating series have an occurrence on `date`, one-week changes included? */
function seriesOn(task: Pick<Task, 'repeat_days' | 'due_date' | 'moved_dates'>, date: string): boolean {
  if (movedFrom(task, date)) return true;
  return onUsualDay(task, date) && !movedDates(task).has(date);
}

/**
 * New moved_dates after moving the occurrence usually on `original` to
 * `target` (null = skip that week). Moving it back to its usual day undoes it.
 */
export function withMovedOccurrence(task: Pick<Task, 'moved_dates'>, original: string, target: string | null): string | null {
  const map = movedDates(task);
  if (target === original) map.delete(original);
  else map.set(original, target ?? '');
  const list = [...map.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([from, to]) => `${from}>${to}`);
  return list.length ? list.join(',') : null;
}

export interface Occurrence {
  /** The series' usual date for this week's occurrence. */
  original: string;
  /** When it really happens: the usual date, a moved date, or null if skipped. */
  date: string | null;
}

/**
 * Occurrences of a repeating series from `from` on, in date order (moved and
 * skipped ones included, so they can be undone). Up to `count` of them.
 */
export function upcomingOccurrences(task: Task, from: string, count: number): Occurrence[] {
  if (!task.repeat_days || !task.due_date) return [];
  const moves = movedDates(task);
  const out: Occurrence[] = [];
  // Moved here from an earlier usual day (e.g. last Friday's moved to next Tuesday).
  for (const [orig, to] of moves) if (orig < from && to >= from && onUsualDay(task, orig)) out.push({ original: orig, date: to });
  const start = task.due_date > from ? task.due_date : from;
  const [y, m, d] = start.split('-').map(Number);
  for (let i = 0; i < 400 && out.length < count + 8; i++) {
    const key = toKey(new Date(y, m - 1, d + i));
    if (!onUsualDay(task, key)) continue;
    const to = moves.get(key);
    if (to === undefined) out.push({ original: key, date: key });
    else if (to === '' || to >= from) out.push({ original: key, date: to || null });
  }
  return out.sort((a, b) => (a.date ?? a.original).localeCompare(b.date ?? b.original)).slice(0, count);
}

function toKey(dt: Date): string {
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}

/** Does this meeting take place on `date` ('YYYY-MM-DD')? */
export function occursOn(task: Task, date: string): boolean {
  if (!isMeeting(task) || !task.due_date || task.status === 'cancelled') return false;
  if (repeatDays(task).length === 0) return task.due_date === date;
  if (task.status === 'done') return false;
  return seriesOn(task, date);
}

/** Done for `date`: a one-off meeting marked done, or that day's occurrence ticked. */
export function meetingDoneOn(task: Task, date: string): boolean {
  if (task.status === 'done') return true;
  return repeatDays(task).length > 0 && occurrenceDone(task, date);
}

export function formatMeetingTime(task: Pick<Task, 'start_time' | 'end_time'>): string {
  return task.start_time && task.end_time ? `${task.start_time}–${task.end_time}` : '';
}

export function formatRepeat(task: Pick<Task, 'repeat_days'>): string {
  const days = repeatDays(task);
  if (days.length === 0) return '';
  if (days.join() === '1,2,3,4,5') return 'Every weekday';
  return `Every ${days.map((d) => DAY_SHORT[d - 1]).join(', ')}`;
}

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** 'YYYY-MM-DD' -> 'Fri 19 Dec' */
export function formatDayShort(date: string): string {
  const [, m, d] = date.split('-').map(Number);
  return `${DAY_SHORT[isoWeekday(date) - 1]} ${d} ${MONTH_SHORT[m - 1]}`;
}

export const occurrenceKey = (taskId: string, date: string) => `${taskId}@${date}`;

// --- Repeating tasks (task_type 'task' with repeat_days) ---

export function isRepeatingTask(task: Pick<Task, 'task_type' | 'repeat_days'>): boolean {
  return task.task_type !== 'meeting' && !!task.repeat_days;
}

export function doneDates(task: Pick<Task, 'done_dates'>): Set<string> {
  return new Set((task.done_dates ?? '').split(',').filter(Boolean));
}

/** Plan item of a repeating task whose occurrence was ticked done. */
export function occurrenceDone(task: Pick<Task, 'done_dates'> | undefined, occurrence?: string): boolean {
  return !!task && !!occurrence && doneDates(task).has(occurrence);
}

/** Latest occurrence ticked done, on or before `today` ('YYYY-MM-DD'). */
export function lastDoneOccurrence(task: Pick<Task, 'done_dates'>, today: string): string | null {
  return [...doneDates(task)].filter((d) => d <= today).sort().pop() ?? null;
}

/** Is there an open occurrence of this repeating task due on `date`? */
export function repeatingTaskDueOn(task: Task, date: string): boolean {
  if (!isRepeatingTask(task) || !task.due_date) return false;
  if (task.status === 'done' || task.status === 'cancelled' || doneDates(task).has(date)) return false;
  return seriesOn(task, date);
}

export function formatLead(task: Pick<Task, 'lead_days'>): string {
  if (task.lead_days == null) return 'any day that week';
  if (task.lead_days === 0) return 'on the day';
  return `from ${task.lead_days} day${task.lead_days > 1 ? 's' : ''} before`;
}

/** Every day of the Mon–Sun week holding `date` is skipped (no work that week). */
function wholeWeekOff(date: string, skip: (date: string) => boolean): boolean {
  const [y, m, d] = date.split('-').map(Number);
  const monday = d - ((new Date(y, m - 1, d).getDay() + 6) % 7);
  for (let i = 0; i < 7; i++) if (!skip(toKey(new Date(y, m - 1, monday + i)))) return false;
  return true;
}

/**
 * First occurrence of a repeating task that isn't done yet (its real due date).
 * `skip` leaves out days with no work (holidays / days off), like the planner does.
 */
export function nextOpenOccurrence(task: Task, skip?: (date: string) => boolean): string | null {
  if (!isRepeatingTask(task) || !task.due_date) return null;
  // A week moved earlier than the series' first date still counts.
  const earliest = [...movedDates(task).values()].filter((to) => to && to < task.due_date!).sort()[0];
  const [y, m, d] = (earliest ?? task.due_date).split('-').map(Number);
  for (let i = 0; i < 400; i++) {
    const key = toKey(new Date(y, m - 1, d + i));
    // A week moved on purpose counts even on a day off. So does an occurrence
    // on a day off when that week still has a work day (it's done that week).
    if (repeatingTaskDueOn(task, key) && (!skip?.(key) || movedFrom(task, key) || !wholeWeekOff(key, skip))) return key;
  }
  return null;
}

/** The due date to show / check: next open occurrence for repeating tasks. */
export function effectiveDue(task: Task, skip?: (date: string) => boolean): string | null {
  return isRepeatingTask(task) ? nextOpenOccurrence(task, skip) : task.due_date;
}

/**
 * Personal projects don't use due dates (no deadlines for life stuff). Meetings
 * and repeating tasks still need one (it's their date / first date), and so do
 * meeting follow-ups.
 */
export function dueDateAllowed(
  task: Pick<Task, 'task_type' | 'repeat_days'> & { linked_meeting_id?: string | null },
  projectKind: string | undefined
): boolean {
  return projectKind !== 'personal' || task.task_type === 'meeting' || !!task.repeat_days || !!task.linked_meeting_id;
}
