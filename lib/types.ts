export type TaskStatus = 'not_started' | 'in_progress' | 'done' | 'cancelled';

export type PendingCaptureFailureReason = 'no_connection' | 'api_error' | 'malformed_response';

export type ProjectKind = 'work' | 'personal';
export type TaskType = 'task' | 'meeting';
export type ProjectPriority = 'high' | 'medium' | 'low';

export interface Project {
  id: string;
  name: string;
  color: string;
  is_closed: number;
  kind: ProjectKind;
  priority: ProjectPriority;
  /** Other names, comma-separated (e.g. "Aquinos"). */
  aliases: string | null;
  /** Default for this project's meetings: a "Send minutes" follow-up after each one. */
  needs_minutes?: number | null;
  /** 1 = "I'm managing a project here": macro plan, risk warning and next action show. */
  managed?: number | null;
  /** Managed projects: the one task that moves the project forward. */
  next_action_task_id?: string | null;
}

export interface ChecklistItem {
  text: string;
  done: boolean;
}

export type LinkKind = 'minutes' | 'prep';

export interface Task {
  id: string;
  title: string;
  description: string | null;
  project_id: string;
  due_date: string | null;
  status: TaskStatus;
  created_at: string;
  updated_at: string;
  total_time_seconds: number;
  estimate_hours: number | null;
  /** Updated total estimate once time is logged (lib/estimate.ts); null = use estimate_hours. */
  revised_estimate_hours?: number | null;
  /** Someone else does it (their name); null = me. Shown as a reminder only: never planned, timed or estimated. */
  assignee?: string | null;
  /** Ids of the tasks this one waits for (comma-separated, same project); set in Project plans. */
  waits_for?: string | null;
  /** Computed when read (lib/queries TASK_COLS): 1 while any task it waits for is still open. */
  blocked?: number | boolean;
  /** Monday ('YYYY-MM-DD') of the week this task must be planned in, or null. */
  pinned_week: string | null;
  task_type: TaskType;
  /** Meetings: 'HH:MM' */
  start_time: string | null;
  end_time: string | null;
  /** Meetings: ISO weekdays '1,3' for weekly repeats starting at due_date; null = one-off. */
  repeat_days: string | null;
  /** Optional: don't plan before this date ('YYYY-MM-DD'). */
  start_date: string | null;
  /** Repeating tasks: can start N days before the due weekday; null = any day that week. */
  lead_days: number | null;
  /** Repeating tasks: occurrence dates already done, comma-separated. */
  done_dates: string | null;
  /** Repeating meetings/tasks: one-week changes, 'orig>new' pairs ('orig>' = skipped). See lib/meetings.ts. */
  moved_dates?: string | null;
  created_by: string | null;
  /** JSON ChecklistItem[] (see lib/checklist.ts). */
  checklist?: string | null;
  /** Waiting on someone else: who, and the date it should arrive by. */
  waiting_on?: string | null;
  waiting_until?: string | null;
  /** Meetings: 1/0 = minutes after or not; null = project default. */
  needs_minutes?: number | null;
  /** Meetings: preparation hours; null/0 = none. */
  prep_hours?: number | null;
  /** Follow-up tasks: the meeting they belong to, and which kind. */
  linked_meeting_id?: string | null;
  link_kind?: LinkKind | null;
  /** Optional type of work, e.g. 'Configuration' (see lib/categories.ts). */
  category?: string | null;
  /** Managed projects: the macro-plan phase this task moves forward (lib/projectPlan.ts). */
  phase_id?: string | null;
  /** Personal projects: the version (project_versions) this task belongs to; null = backlog. */
  version_id?: string | null;
  /** Personal-project tasks on the versions board: made, being checked on João's PC. Only meaningful while status is 'in_progress'; every other screen just sees an in-progress task. */
  in_tests?: number | boolean | null;
}

export interface TimeSession {
  id: string;
  task_id: string | null;
  project_id: string;
  start_time: string;
  end_time: string | null;
  duration_seconds: number | null;
  /** 1 = finished but waiting to be resumed (paused timer stack, newest end_time on top). */
  paused?: number;
}

/** A stretch of working hours marked "Not working" (hides it as a gap). */
export interface NotWorking {
  id: string;
  start_time: string;
  end_time: string;
}

export interface PendingCapture {
  id: string;
  raw_text: string;
  audio_uri: string | null;
  failure_reason: PendingCaptureFailureReason;
  created_at: string;
  resolved: number;
}

export interface Idea {
  id: string;
  title: string;
  body: string;
  project_id: string | null;
  created_at: string;
  created_by: string | null;
  /** 'quick_win' or 'long_view'; null = not tagged. */
  effort: IdeaEffort | null;
  /** Order to do them in: 1 = first; null = not ranked yet. */
  priority: number | null;
  /** When it was marked done (built); null = still open. */
  done_at: string | null;
}

export type IdeaEffort = 'quick_win' | 'long_view';
