// Untracked gaps: time inside working hours with no time entry and not
// marked "Not working". Shown in the time report's day view.
import { dayTimes, workDayEnd } from './timeline';
import { fromDateKey, isWorkDay, type WorkSettings } from './workCalendar';
import type { NotWorking, TimeSession } from './types';

export const MIN_GAP_MS = 5 * 60 * 1000;

export interface Gap {
  start: Date;
  end: Date;
  /** The whole of a day off, offered as one gap. */
  wholeDay?: boolean;
}

type Range = [number, number];

/** Working-hours ranges for a day (ms), lunch excluded; [] on non-work days. */
export function workRanges(settings: WorkSettings, day: string): { ranges: Range[]; dayOff: boolean } {
  const date = fromDateKey(day);
  const dayOff = settings.daysOff.includes(day);
  if (!isWorkDay(settings, date) && !dayOff) return { ranges: [], dayOff: false };
  const times = dayTimes(settings);
  const at = (min: number) => date.getTime() + min * 60_000;
  const start = at(times.dayStart);
  const end = at(workDayEnd(times, settings.hoursPerDay));
  // A day off is one whole-day gap, lunch included.
  if (dayOff) return { ranges: [[start, end]], dayOff: true };
  const lunch = times.lunch;
  if (lunch && at(lunch.start) < end && at(lunch.end) > start) {
    return {
      ranges: [
        [start, Math.max(start, at(lunch.start))],
        [Math.min(end, at(lunch.end)), end],
      ].filter(([a, b]) => b > a) as Range[],
      dayOff: false,
    };
  }
  return { ranges: [[start, end]], dayOff: false };
}

function subtract(ranges: Range[], cut: Range): Range[] {
  const out: Range[] = [];
  for (const [a, b] of ranges) {
    if (cut[1] <= a || cut[0] >= b) out.push([a, b]);
    else {
      if (cut[0] > a) out.push([a, cut[0]]);
      if (cut[1] < b) out.push([cut[1], b]);
    }
  }
  return out;
}

export function computeGaps(
  settings: WorkSettings,
  day: string,
  sessions: TimeSession[],
  notWorking: NotWorking[],
  now: Date = new Date()
): Gap[] {
  const { ranges, dayOff } = workRanges(settings, day);
  if (ranges.length === 0) return [];
  const nowMs = now.getTime();
  const dayStartMs = fromDateKey(day).getTime();
  const isToday = nowMs >= dayStartMs && nowMs < dayStartMs + 86_400_000;
  // Today: only up to now. A running timer counts as an entry up to now,
  // so time before it started still shows as a gap.

  let free: Range[] = ranges.map(([a, b]) => [a, isToday ? Math.min(b, nowMs) : b] as Range).filter(([a, b]) => b > a);
  for (const s of sessions) {
    const end = s.end_time ? new Date(s.end_time).getTime() : nowMs;
    free = subtract(free, [new Date(s.start_time).getTime(), end]);
  }
  for (const n of notWorking) {
    free = subtract(free, [new Date(n.start_time).getTime(), new Date(n.end_time).getTime()]);
  }
  const gaps = free
    .filter(([a, b]) => b - a >= MIN_GAP_MS)
    .map(([a, b]) => ({ start: new Date(a), end: new Date(b) }) as Gap);
  // Untouched day off: offer it as one whole-day gap.
  if (dayOff && gaps.length === 1 && free.length === 1 && free[0][0] === ranges[0][0] && free[0][1] === ranges[0][1]) {
    gaps[0].wholeDay = true;
  }
  return gaps;
}

/** Turns 'HH:MM' cut times into ordered pieces of [start, end). Throws a message on bad input. */
export function piecesFromCuts(start: Date, end: Date, cuts: string[]): { start: Date; end: Date }[] {
  const points: number[] = [];
  for (const cut of cuts) {
    const [h, m] = cut.split(':').map(Number);
    const d = new Date(start);
    d.setHours(h, m, 0, 0);
    if (d.getTime() <= start.getTime()) d.setDate(d.getDate() + 1); // entry crosses midnight
    if (d.getTime() <= start.getTime() || d.getTime() >= end.getTime()) {
      throw new Error(`${cut} is not inside the entry.`);
    }
    points.push(d.getTime());
  }
  const sorted = [...new Set(points)].sort((a, b) => a - b);
  const edges = [start.getTime(), ...sorted, end.getTime()];
  const pieces = [];
  for (let i = 0; i < edges.length - 1; i++) {
    if (edges[i + 1] - edges[i] < 60_000) throw new Error('Each piece must be at least 1 minute.');
    pieces.push({ start: new Date(edges[i]), end: new Date(edges[i + 1]) });
  }
  return pieces;
}
