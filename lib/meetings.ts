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
