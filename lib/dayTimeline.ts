// The time report's day timeline: what happened in each stretch of the day,
// in order. Logged entries, "Not working" stretches, lunch and the untracked
// gaps between them, so a day can be read top to bottom and gaps filled in.
import { computeGaps, workRanges, type Gap } from './gaps';
import { fromDateKey, type WorkSettings } from './workCalendar';
import type { NotWorking, TimeSession } from './types';

export type TimelineItem =
  | { kind: 'entry'; start: Date; end: Date; running: boolean; session: TimeSession }
  | { kind: 'gap'; start: Date; end: Date; gap: Gap }
  | { kind: 'notWorking'; start: Date; end: Date; id: string }
  | { kind: 'lunch'; start: Date; end: Date };

export function buildDayTimeline(
  settings: WorkSettings,
  day: string,
  sessions: TimeSession[],
  notWorking: NotWorking[],
  now: Date = new Date()
): TimelineItem[] {
  const dayStart = fromDateKey(day);
  const dayEnd = new Date(dayStart);
  dayEnd.setDate(dayEnd.getDate() + 1);
  const clip = (d: Date) => new Date(Math.min(Math.max(d.getTime(), dayStart.getTime()), dayEnd.getTime()));

  const items: TimelineItem[] = [];
  for (const s of sessions) {
    const start = clip(new Date(s.start_time));
    const end = clip(s.end_time ? new Date(s.end_time) : now);
    if (end.getTime() <= start.getTime() && s.end_time) continue;
    items.push({ kind: 'entry', start, end, running: !s.end_time, session: s });
  }
  for (const n of notWorking) {
    const start = clip(new Date(n.start_time));
    const end = clip(new Date(n.end_time));
    if (end.getTime() > start.getTime()) items.push({ kind: 'notWorking', start, end, id: n.id });
  }
  for (const g of computeGaps(settings, day, sessions, notWorking, now)) {
    items.push({ kind: 'gap', start: g.start, end: g.end, gap: g });
  }
  // Lunch: the hole between the two working-hours ranges, when nothing covers it.
  const { ranges, dayOff } = workRanges(settings, day);
  if (!dayOff && ranges.length === 2) {
    const start = new Date(ranges[0][1]);
    const end = new Date(ranges[1][0]);
    const covered = items.some((i) => i.start < end && i.end > start);
    if (!covered && end > start && start <= now) items.push({ kind: 'lunch', start, end });
  }
  const order = { lunch: 0, notWorking: 1, gap: 2, entry: 3 };
  return items.sort((a, b) => a.start.getTime() - b.start.getTime() || order[a.kind] - order[b.kind]);
}
