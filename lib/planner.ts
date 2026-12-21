// "Plan my week": fits open work tasks into the week's work capacity, day by
// day. Pure functions only (no DB), so it's easy to test and reuse.
import { isMeeting, isRepeatingTask, meetingHours, movedDates, movedFrom, occurrenceKey, occursOn, repeatingTaskDueOn } from './meetings';
import type { Project, ProjectPriority, Task } from './types';
import { toDateKey, workWeek, type WorkSettings } from './workCalendar';
import { currentEstimate } from './estimate';

export type PlanRule = 'due_date' | 'project_priority' | 'in_progress' | 'oldest' | 'shortest';

export const DEFAULT_PLAN_RULES: PlanRule[] = ['due_date', 'project_priority', 'in_progress', 'oldest', 'shortest'];

export const PLAN_RULE_LABELS: Record<PlanRule, string> = {
  due_date: 'Due date (overdue first)',
  project_priority: 'Project priority (High → Low)',
  in_progress: 'In progress first',
  oldest: 'Oldest first',
  shortest: 'Shortest first (quick wins)',
};

export interface PlanItem {
  task_id: string;
  hours: number;
  /** A meeting occurrence (fixed to this day). */
  meeting?: boolean;
  /** Meeting switched off for this plan: shown, but its hours stay free. */
  excluded?: boolean;
  /** Placed here by hand (dragged). */
  moved?: boolean;
  /** Repeating task: the occurrence (due date) this work is for. */
  occurrence?: string;
  /** Repeating task whose set day is a holiday / day off: placed on a work day that week; pick the day. */
  offDay?: boolean;
}

/** Manual moves for one week: task id -> day ('YYYY-MM-DD') or 'removed'. */
export type PlanMoves = Record<string, string>;

export interface PlanDay {
  date: string;
  capacity: number;
  /** Why the day has no capacity (holiday name, 'Day off', 'Past'), if any. */
  reason?: string;
  items: PlanItem[];
}

export interface WeekPlan {
  weekStart: string;
  rules: PlanRule[];
  days: PlanDay[];
  /** Hours that didn't fit this week, per task. */
  overflow: PlanItem[];
  /** Open work tasks left out because they have no estimate. */
  missingEstimate: string[];
  /** Tasks whose estimate is already used up by logged time. */
  overEstimate: string[];
  /** Tasks planned (at least partly) after their due date. */
  late: string[];
  /** Days (today or later) whose included meetings exceed the day's hours. */
  overbooked: string[];
  /** Meeting occurrences on a holiday, day off or non-work day ('id@date'). */
  meetingsOnDayOff: string[];
  excluded: string[];
  moves: PlanMoves;
  /** Tasks taken out of this week by hand. */
  removed: PlanItem[];
  /** Tasks left out because they're already planned in another (current/future) week. */
  plannedElsewhere: PlanItem[];
  capacity: number;
  planned: number;
}

const PRIORITY_RANK: Record<ProjectPriority, number> = { high: 0, medium: 1, low: 2 };
const round = (h: number) => Math.round(h * 100) / 100;

function addDaysTo(dateKey: string, n: number): Date {
  const [y, m, d] = dateKey.split('-').map(Number);
  return new Date(y, m - 1, d + n);
}

export function remainingHours(task: Task): number {
  return round((currentEstimate(task) ?? 0) - task.total_time_seconds / 3600);
}

function comparator(rule: PlanRule, projects: Map<string, Project>) {
  return (a: Task, b: Task): number => {
    switch (rule) {
      case 'due_date':
        if (a.due_date === b.due_date) return 0;
        if (!a.due_date) return 1;
        if (!b.due_date) return -1;
        return a.due_date < b.due_date ? -1 : 1;
      case 'project_priority':
        return (
          PRIORITY_RANK[projects.get(a.project_id)?.priority ?? 'medium'] -
          PRIORITY_RANK[projects.get(b.project_id)?.priority ?? 'medium']
        );
      case 'in_progress':
        return Number(b.status === 'in_progress') - Number(a.status === 'in_progress');
      case 'oldest':
        return a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0;
      case 'shortest':
        return remainingHours(a) - remainingHours(b);
    }
  };
}

export function planWeek(opts: {
  tasks: Task[];
  projects: Project[];
  settings: WorkSettings;
  weekStart: Date;
  rules: PlanRule[];
  /** Days before this date get no capacity (default: today). */
  today?: Date;
  /** Meeting occurrences switched off ('taskId@YYYY-MM-DD'). */
  excluded?: string[];
  moves?: PlanMoves;
  /** Hours per task already placed in other saved plans (this week onward). */
  plannedElsewhere?: Record<string, number>;
  /** Tasks waiting for open tasks that may still go in this week (lib/dependencies unlockedForWeek). */
  unlocked?: Set<string>;
}): WeekPlan {
  const { tasks, projects, settings, weekStart, rules } = opts;
  const excluded = new Set(opts.excluded ?? []);
  const moves = opts.moves ?? {};
  const todayKey = toDateKey(opts.today ?? new Date());
  const projectMap = new Map(projects.map((p) => [p.id, p]));
  const weekKey = toDateKey(weekStart);

  const baseDays = workWeek(settings, weekStart).days;
  const days: PlanDay[] = baseDays.map((d) => {
    if (d.date < todayKey) return { date: d.date, capacity: 0, reason: d.reason ?? 'Past', items: [] };
    return { date: d.date, capacity: d.hours, reason: d.reason, items: [] };
  });

  const isWorkProject = (t: Task) =>
    projectMap.get(t.project_id)?.kind === 'work' && !projectMap.get(t.project_id)?.is_closed;

  // 1) Meetings go on their own day first and use up that day's hours.
  const left = days.map((d) => d.capacity);
  const overbooked: string[] = [];
  const meetingsOnDayOff: string[] = [];
  const meetings = tasks
    .filter((t) => isMeeting(t) && isWorkProject(t))
    .sort((a, b) => (a.start_time ?? '').localeCompare(b.start_time ?? ''));
  days.forEach((day, i) => {
    const isPast = day.date < todayKey;
    for (const m of meetings) {
      if (!occursOn(m, day.date)) continue;
      // Repeating meetings don't happen on holidays / days off / weekends,
      // unless that week's meeting was moved to this day on purpose.
      if (m.repeat_days && baseDays[i].reason && !movedFrom(m, day.date)) continue;
      const key = occurrenceKey(m.id, day.date);
      const off = excluded.has(key);
      const hours = meetingHours(m);
      day.items.push({ task_id: m.id, hours, meeting: true, ...(off ? { excluded: true } : {}) });
      if (off) continue;
      if (!isPast && day.reason && day.reason !== 'Past') meetingsOnDayOff.push(key);
      left[i] = round(left[i] - hours);
    }
  });

  // 2) Then the normal tasks.
  const candidates = tasks.filter(
    (t) =>
      !isMeeting(t) &&
      !t.waiting_on && // blocked on someone else: nothing to plan until it arrives
      !t.assignee?.trim() && // someone else does it: a reminder only
      // Waits for another open task: only once that one is planned (or, someone
      // else's, due) in an earlier week.
      (!t.blocked || !!opts.unlocked?.has(t.id)) &&
      (t.status === 'not_started' || t.status === 'in_progress') &&
      projectMap.get(t.project_id)?.kind === 'work' &&
      !projectMap.get(t.project_id)?.is_closed
  );

  const overflow: PlanItem[] = [];
  const late: string[] = [];
  const missingEstimate: string[] = [];
  const overEstimate: string[] = [];
  const plannable: Task[] = [];
  for (const t of candidates) {
    if (currentEstimate(t) == null) missingEstimate.push(t.id);
    else if (!isRepeatingTask(t) && remainingHours(t) <= 0) overEstimate.push(t.id);
    else plannable.push(t);
  }

  // Work units: a normal task, or one week's occurrence of a repeating task.
  // `earliest` = first day it may be planned (not-before date / repeat window).
  interface Unit {
    task: Task;
    hours: number;
    due: string | null;
    earliest: string | null;
    occurrence?: string;
    offDay?: boolean;
  }
  const weekEnd = days[days.length - 1].date;
  const units: Unit[] = [];
  const skippedElsewhere: PlanItem[] = [];
  for (const t of plannable) {
    if (isRepeatingTask(t)) {
      days.forEach((d, i) => {
        if (!repeatingTaskDueOn(t, d.date)) return;
        if (!baseDays[i].reason || movedFrom(t, d.date)) {
          const start = t.lead_days == null ? weekKey : toDateKey(addDaysTo(d.date, -t.lead_days));
          units.push({ task: t, hours: t.estimate_hours ?? 0, due: d.date, earliest: start, occurrence: d.date });
          return;
        }
        // Its set day is a holiday / day off / weekend: the work still has to be
        // done that week, so it goes on the nearest work day before it (else
        // after), flagged so the day gets picked. A week with no work day left
        // has no occurrence.
        const open = (k: number) => !days[k].reason && days[k].capacity > 0;
        let j = -1;
        for (let k = i - 1; k >= 0 && j < 0; k--) if (open(k)) j = k;
        for (let k = i + 1; k < days.length && j < 0; k++) if (open(k)) j = k;
        if (j < 0) return;
        const on = days[j].date;
        units.push({ task: t, hours: t.estimate_hours ?? 0, due: on, earliest: on, occurrence: d.date, offDay: true });
      });
    } else {
      if (t.start_date && t.start_date > weekEnd) continue; // not this week yet
      // Already planned in another week: only what's left over is planned here
      // (a task moved here by hand is always kept).
      const elsewhere = moves[t.id] ? 0 : opts.plannedElsewhere?.[t.id] ?? 0;
      const hours = round(remainingHours(t) - elsewhere);
      if (elsewhere > 0) skippedElsewhere.push({ task_id: t.id, hours: round(Math.min(elsewhere, remainingHours(t))) });
      if (hours <= 0.001) continue;
      units.push({ task: t, hours, due: t.due_date, earliest: t.start_date });
    }
  }
  const asTask = (u: Unit): Task => (u.occurrence ? { ...u.task, due_date: u.due } : u.task);
  const occ = (u: Unit) => (u.occurrence ? { occurrence: u.occurrence } : {});
  const flag = (u: Unit) => (u.offDay ? { offDay: true } : {});

  const comparators = rules.map((r) => comparator(r, projectMap));
  const byRules = (a: Task, b: Task) => {
    for (const cmp of comparators) {
      const c = cmp(a, b);
      if (c !== 0) return c;
    }
    return 0;
  };
  // 2a) Tasks moved by hand: the whole remainder goes on that day, even if it doesn't fit.
  const removed: PlanItem[] = [];
  const isAuto = (u: Unit) => !moves[u.task.id];
  for (const u of units) {
    const t = u.task;
    const target = moves[t.id];
    if (!target) continue;
    if (target === 'removed') {
      removed.push({ task_id: t.id, hours: u.hours, ...occ(u) });
      continue;
    }
    const i = days.findIndex((d) => d.date === target);
    if (i < 0) continue; // a move saved for another week: ignore
    days[i].items.push({ task_id: t.id, hours: u.hours, moved: true, ...occ(u) });
    left[i] = round(left[i] - u.hours);
    if (u.due && target > u.due) late.push(t.id);
  }
  // 2b) Tasks the planner would skip (other project kinds, no estimate, estimate
  // used up, starting later) still go where they were moved by hand, with the
  // hours they have left (0 if there's no estimate).
  const unitIds = new Set(units.map((u) => u.task.id));
  for (const t of tasks) {
    const target = moves[t.id];
    if (!target || target === 'removed' || unitIds.has(t.id)) continue;
    if (isMeeting(t) || isRepeatingTask(t) || (t.status !== 'not_started' && t.status !== 'in_progress')) continue;
    const i = days.findIndex((d) => d.date === target);
    if (i < 0) continue;
    const hours = Math.max(0, remainingHours(t));
    days[i].items.push({ task_id: t.id, hours: round(hours), moved: true });
    left[i] = round(left[i] - hours);
    if (t.due_date && target > t.due_date) late.push(t.id);
  }
  const placedByHand = (id: string) => !!moves[id] && moves[id] !== 'removed';
  for (const list of [missingEstimate, overEstimate]) {
    for (let k = list.length - 1; k >= 0; k--) if (placedByHand(list[k])) list.splice(k, 1);
  }

  days.forEach((day, i) => {
    if (day.date >= todayKey && left[i] < -0.001) overbooked.push(day.date);
    left[i] = Math.max(0, left[i]);
  });

  // Daily buffer: keep some time free each work day for unplanned work. Only
  // the auto planner respects it; meetings and moves by hand can still use it.
  const buffer = Math.max(0, (settings.bufferMinutes ?? 0) / 60);
  days.forEach((day, i) => {
    if (day.capacity <= 0 || buffer <= 0) return;
    left[i] = round(Math.max(0, left[i] - Math.min(buffer, day.capacity)));
  });

  const byUnitRules = (a: Unit, b: Unit) => byRules(asTask(a), asTask(b));
  const pinned = units.filter((u) => isAuto(u) && u.task.pinned_week === weekKey).sort(byUnitRules);
  const rest = units.filter((u) => isAuto(u) && u.task.pinned_week !== weekKey).sort(byUnitRules);

  for (const u of [...pinned, ...rest]) {
    let need = u.hours;
    let lastDay: string | null = null;
    for (let i = 0; i < days.length && need > 0.001; i++) {
      if (left[i] <= 0.001) continue;
      if (u.earliest && days[i].date < u.earliest) continue;
      const hours = round(Math.min(need, left[i]));
      days[i].items.push({ task_id: u.task.id, hours, ...occ(u), ...flag(u) });
      left[i] = round(left[i] - hours);
      need = round(need - hours);
      lastDay = days[i].date;
    }
    if (need > 0.001) overflow.push({ task_id: u.task.id, hours: need, ...occ(u), ...flag(u) });
    if (u.due && lastDay && lastDay > u.due) late.push(u.task.id);
  }

  const capacity = round(days.reduce((s, d) => s + d.capacity, 0));
  const planned = round(
    days.reduce((s, d) => s + d.items.filter((i) => !i.excluded && d.capacity > 0).reduce((x, i) => x + i.hours, 0), 0)
  );
  return {
    weekStart: weekKey,
    rules,
    days,
    overflow,
    missingEstimate,
    overEstimate,
    late,
    overbooked,
    meetingsOnDayOff,
    excluded: [...excluded],
    moves,
    removed,
    plannedElsewhere: skippedElsewhere,
    capacity,
    planned,
  };
}

/**
 * A saved plan is a snapshot: each task got the hours it had left when the
 * plan was saved. Time logged since then is taken off here, so the plan shows
 * what is really left. Past days stay as they were (and time logged on them
 * was planned there); today and later are trimmed earliest first, then the
 * overflow. Meetings, repeating tasks, finished tasks and tasks without an
 * estimate are left alone. An item whose hours are used up stays, at 0h, so
 * the task doesn't drop out of the plan while it's still open.
 */
export function withRemainingHours<P extends { days: PlanDay[]; overflow: PlanItem[]; excluded?: string[] }>(
  saved: P,
  tasks: Task[],
  today: Date = new Date()
): P {
  const plan = withMovedMeetings(saved, tasks);
  const todayKey = toDateKey(today);
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const trims = (item: PlanItem): Task | null => {
    if (item.meeting || item.occurrence) return null;
    const t = byId.get(item.task_id);
    if (!t || currentEstimate(t) == null || isMeeting(t) || isRepeatingTask(t)) return null;
    if (t.status !== 'not_started' && t.status !== 'in_progress') return null;
    return t;
  };

  // Hours planned per task from today on (overflow included).
  const planned = new Map<string, number>();
  const future = plan.days.filter((d) => d.date >= todayKey);
  for (const item of [...future.flatMap((d) => d.items), ...plan.overflow]) {
    if (!item.excluded && trims(item)) planned.set(item.task_id, (planned.get(item.task_id) ?? 0) + item.hours);
  }
  // Hours to take off per task.
  const cut = new Map<string, number>();
  for (const [id, hours] of planned) {
    const extra = round(hours - Math.max(0, remainingHours(byId.get(id)!)));
    if (extra > 0.001) cut.set(id, extra);
  }
  if (cut.size === 0) return plan;

  const trimList = (items: PlanItem[]): PlanItem[] =>
    items.flatMap((item) => {
      const c = cut.get(item.task_id);
      if (!c || item.excluded || !trims(item)) return [item];
      const take = Math.min(c, item.hours);
      cut.set(item.task_id, round(c - take));
      const hours = round(item.hours - take);
      return [{ ...item, hours: Math.max(0, hours) }];
    });

  return {
    ...plan,
    days: plan.days.map((d) => (d.date < todayKey ? d : { ...d, items: trimList(d.items) })),
    overflow: trimList(plan.overflow),
  };
}

/**
 * A saved plan is a snapshot, so a repeating meeting moved or skipped for one
 * week after saving would still sit on its usual day. This takes it off that
 * day and puts it on the day it was moved to (if that day is in the plan).
 */
export function withMovedMeetings<P extends { days: PlanDay[]; excluded?: string[] }>(plan: P, tasks: Task[]): P {
  const changed = tasks.filter((t) => isMeeting(t) && t.repeat_days && t.moved_dates);
  if (changed.length === 0) return plan;
  const byId = new Map(changed.map((t) => [t.id, t]));
  const excluded = new Set(plan.excluded ?? []);
  let touched = false;
  const days = plan.days.map((day) => {
    let items = day.items.filter((i) => {
      const t = i.meeting ? byId.get(i.task_id) : undefined;
      const gone = !!t && movedDates(t).has(day.date) && !occursOn(t, day.date);
      if (gone) touched = true;
      return !gone;
    });
    const arriving = changed
      .filter((t) => movedFrom(t, day.date) && occursOn(t, day.date) && !items.some((i) => i.meeting && i.task_id === t.id))
      .map((t) => ({
        task_id: t.id,
        hours: meetingHours(t),
        meeting: true,
        ...(excluded.has(occurrenceKey(t.id, day.date)) ? { excluded: true } : {}),
      }));
    if (arriving.length) {
      touched = true;
      items = [...arriving, ...items];
    }
    return items === day.items ? day : { ...day, items };
  });
  return touched ? { ...plan, days } : plan;
}
