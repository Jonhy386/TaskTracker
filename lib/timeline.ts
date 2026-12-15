// Turns a planned day (hours per task) into time blocks for the Calendar.
// Meetings sit at their real times; tasks fill the free gaps in plan order,
// starting at the work-day start, and split around meetings when needed.
import { parseTime } from './meetings';
import type { PlanDay } from './planner';
import type { Task } from './types';

export interface TimeBlock {
  task_id: string;
  /** minutes from midnight */
  start: number;
  end: number;
  meeting: boolean;
  /** meeting switched off in the plan: shown faded, doesn't take time */
  excluded: boolean;
  /** this is the 2nd+ piece of a task split around a meeting */
  continued: boolean;
  /** the lunch break (task_id is '') */
  lunch?: boolean;
}

export interface DayTimes {
  /** minutes from midnight */
  dayStart: number;
  lunch: { start: number; end: number } | null;
}

export function dayTimes(s: { dayStart: string; lunchStart: string | null; lunchEnd: string | null }): DayTimes {
  const start = toMin(s.dayStart) ?? DAY_START;
  const ls = toMin(s.lunchStart);
  const le = toMin(s.lunchEnd);
  return { dayStart: start, lunch: ls != null && le != null && le > ls ? { start: ls, end: le } : null };
}

export const DAY_START = 9 * 60;

const toMin = (t: string | null) => {
  const p = t ? parseTime(t) : null;
  if (!p) return null;
  const [h, m] = p.split(':').map(Number);
  return h * 60 + m;
};

export function formatMin(min: number): string {
  const m = Math.round(min);
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

export function layoutDay(
  day: PlanDay,
  taskMap: Map<string, Task>,
  times: DayTimes = { dayStart: DAY_START, lunch: null }
): TimeBlock[] {
  const dayStart = times.dayStart;
  const blocks: TimeBlock[] = [];
  const busy: { start: number; end: number }[] = [];
  if (times.lunch && day.capacity > 0) {
    busy.push(times.lunch);
    blocks.push({ task_id: '', ...times.lunch, meeting: false, excluded: false, continued: false, lunch: true });
  }

  for (const item of day.items) {
    if (!item.meeting) continue;
    const t = taskMap.get(item.task_id);
    const start = toMin(t?.start_time ?? null);
    const end = toMin(t?.end_time ?? null);
    if (start == null || end == null || end <= start) continue;
    blocks.push({ task_id: item.task_id, start, end, meeting: true, excluded: !!item.excluded, continued: false });
    if (!item.excluded) busy.push({ start, end });
  }
  busy.sort((a, b) => a.start - b.start);

  let cursor = dayStart;
  // Skip past any meeting the cursor is inside.
  const bump = () => {
    let moved = true;
    while (moved) {
      moved = false;
      for (const b of busy) {
        if (cursor >= b.start && cursor < b.end) {
          cursor = b.end;
          moved = true;
        }
      }
    }
  };

  for (const item of day.items) {
    if (item.meeting) continue;
    let need = Math.round(item.hours * 60);
    let first = true;
    while (need > 0) {
      bump();
      const nextMeeting = busy.find((b) => b.start > cursor);
      const room = nextMeeting ? nextMeeting.start - cursor : Infinity;
      const take = Math.min(need, room);
      if (take > 0) {
        blocks.push({ task_id: item.task_id, start: cursor, end: cursor + take, meeting: false, excluded: false, continued: !first });
        first = false;
        cursor += take;
        need -= take;
      } else {
        cursor = nextMeeting!.end;
      }
    }
  }
  return blocks.sort((a, b) => a.start - b.start);
}

/** Visible hour range for a set of blocks: at least dayStart → dayStart + capacity. */
export function hourRange(blocks: TimeBlock[], capacityHours: number, times: DayTimes = { dayStart: DAY_START, lunch: null }): { from: number; to: number } {
  let from = times.dayStart;
  let to = workDayEnd(times, capacityHours);
  for (const b of blocks) {
    from = Math.min(from, b.start);
    to = Math.max(to, b.end);
  }
  return { from: Math.floor(from / 60) * 60, to: Math.ceil(to / 60) * 60 };
}

/** When the day ends: start + hours, plus lunch if it falls inside. */
export function workDayEnd(times: DayTimes, capacityHours: number): number {
  let end = times.dayStart + Math.max(capacityHours, 1) * 60;
  if (times.lunch && times.lunch.start < end) end += times.lunch.end - times.lunch.start;
  return end;
}
