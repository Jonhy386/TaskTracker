// "Plan my week": fits open work tasks into the week's work capacity, day by
// day. Pure functions only (no DB), so it's easy to test and reuse.
import { isMeeting, meetingHours, occurrenceKey, occursOn } from './meetings';
import type { Project, ProjectPriority, Task } from './types';
import { toDateKey, workWeek, type WorkSettings } from './workCalendar';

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
  capacity: number;
  planned: number;
}

const PRIORITY_RANK: Record<ProjectPriority, number> = { high: 0, medium: 1, low: 2 };
const round = (h: number) => Math.round(h * 100) / 100;

export function remainingHours(task: Task): number {
  return round((task.estimate_hours ?? 0) - task.total_time_seconds / 3600);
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
      // Repeating meetings don't happen on holidays / days off / weekends.
      if (m.repeat_days && baseDays[i].reason) continue;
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
    if (t.estimate_hours == null) missingEstimate.push(t.id);
    else if (remainingHours(t) <= 0) overEstimate.push(t.id);
    else plannable.push(t);
  }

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
  const isAuto = (t: Task) => !moves[t.id];
  for (const t of plannable) {
    const target = moves[t.id];
    if (!target) continue;
    if (target === 'removed') {
      removed.push({ task_id: t.id, hours: remainingHours(t) });
      continue;
    }
    const i = days.findIndex((d) => d.date === target);
    if (i < 0) continue; // a move saved for another week: ignore
    days[i].items.push({ task_id: t.id, hours: remainingHours(t), moved: true });
    left[i] = round(left[i] - remainingHours(t));
    if (t.due_date && target > t.due_date) late.push(t.id);
  }
  days.forEach((day, i) => {
    if (day.date >= todayKey && left[i] < -0.001) overbooked.push(day.date);
    left[i] = Math.max(0, left[i]);
  });

  const pinned = plannable.filter((t) => isAuto(t) && t.pinned_week === weekKey).sort(byRules);
  const rest = plannable.filter((t) => isAuto(t) && t.pinned_week !== weekKey).sort(byRules);


  for (const task of [...pinned, ...rest]) {
    let need = remainingHours(task);
    let lastDay: string | null = null;
    for (let i = 0; i < days.length && need > 0.001; i++) {
      if (left[i] <= 0.001) continue;
      const hours = round(Math.min(need, left[i]));
      days[i].items.push({ task_id: task.id, hours });
      left[i] = round(left[i] - hours);
      need = round(need - hours);
      lastDay = days[i].date;
    }
    if (need > 0.001) overflow.push({ task_id: task.id, hours: need });
    if (task.due_date && lastDay && lastDay > task.due_date) late.push(task.id);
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
    capacity,
    planned,
  };
}
