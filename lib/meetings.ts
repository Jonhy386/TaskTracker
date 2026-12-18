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

/** Does this meeting take place on `date` ('YYYY-MM-DD')? */
export function occursOn(task: Task, date: string): boolean {
  if (!isMeeting(task) || !task.due_date || task.status === 'cancelled') return false;
  const days = repeatDays(task);
  if (days.length === 0) return task.due_date === date;
  if (task.status === 'done' || date < task.due_date) return false;
  const [y, m, d] = date.split('-').map(Number);
  const js = new Date(y, m - 1, d).getDay();
  return days.includes(js === 0 ? 7 : js);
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

export const occurrenceKey = (taskId: string, date: string) => `${taskId}@${date}`;

// --- Repeating tasks (task_type 'task' with repeat_days) ---

export function isRepeatingTask(task: Pick<Task, 'task_type' | 'repeat_days'>): boolean {
  return task.task_type !== 'meeting' && !!task.repeat_days;
}

export function doneDates(task: Pick<Task, 'done_dates'>): Set<string> {
  return new Set((task.done_dates ?? '').split(',').filter(Boolean));
}

/** Is there an open occurrence of this repeating task due on `date`? */
export function repeatingTaskDueOn(task: Task, date: string): boolean {
  if (!isRepeatingTask(task) || !task.due_date || date < task.due_date) return false;
  if (task.status === 'done' || task.status === 'cancelled' || doneDates(task).has(date)) return false;
  const [y, m, d] = date.split('-').map(Number);
  const js = new Date(y, m - 1, d).getDay();
  return repeatDays(task).includes(js === 0 ? 7 : js);
}

export function formatLead(task: Pick<Task, 'lead_days'>): string {
  if (task.lead_days == null) return 'any day that week';
  if (task.lead_days === 0) return 'on the day';
  return `from ${task.lead_days} day${task.lead_days > 1 ? 's' : ''} before`;
}

/**
 * First occurrence of a repeating task that isn't done yet (its real due date).
 * `skip` leaves out days with no work (holidays / days off), like the planner does.
 */
export function nextOpenOccurrence(task: Task, skip?: (date: string) => boolean): string | null {
  if (!isRepeatingTask(task) || !task.due_date) return null;
  const [y, m, d] = task.due_date.split('-').map(Number);
  for (let i = 0; i < 400; i++) {
    const dt = new Date(y, m - 1, d + i);
    const key = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
    if (repeatingTaskDueOn(task, key) && !skip?.(key)) return key;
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
