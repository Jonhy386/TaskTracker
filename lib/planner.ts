// "Plan my week": fits open work tasks into the week's work capacity, day by
// day. Pure functions only (no DB), so it's easy to test and reuse.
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
}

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
}): WeekPlan {
  const { tasks, projects, settings, weekStart, rules } = opts;
  const todayKey = toDateKey(opts.today ?? new Date());
  const projectMap = new Map(projects.map((p) => [p.id, p]));
  const weekKey = toDateKey(weekStart);

  const days: PlanDay[] = workWeek(settings, weekStart).days.map((d) => {
    if (d.date < todayKey) return { date: d.date, capacity: 0, reason: d.reason ?? 'Past', items: [] };
    return { date: d.date, capacity: d.hours, reason: d.reason, items: [] };
  });

  const candidates = tasks.filter(
    (t) =>
      (t.status === 'not_started' || t.status === 'in_progress') &&
      projectMap.get(t.project_id)?.kind === 'work' &&
      !projectMap.get(t.project_id)?.is_closed
  );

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
  const pinned = plannable.filter((t) => t.pinned_week === weekKey).sort(byRules);
  const rest = plannable.filter((t) => t.pinned_week !== weekKey).sort(byRules);

  const left = days.map((d) => d.capacity);
  const overflow: PlanItem[] = [];
  const late: string[] = [];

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
  const planned = round(days.reduce((s, d) => s + d.items.reduce((x, i) => x + i.hours, 0), 0));
  return { weekStart: weekKey, rules, days, overflow, missingEstimate, overEstimate, late, capacity, planned };
}
