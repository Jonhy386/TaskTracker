import type { SQLiteDatabase } from 'expo-sqlite';
import { generateId } from './id';
import { enqueueSync } from './syncOutbox';
import { projectMatchesSearch } from './projectAliases';
import { dueDateAllowed } from './meetings';
import type {
  Idea,
  IdeaEffort,
  PendingCapture,
  PendingCaptureFailureReason,
  Project,
  ProjectKind,
  TaskType,
  Task,
  TaskStatus,
  TimeSession,
  NotWorking,
} from './types';

// --- Projects ---

export async function listProjects(db: SQLiteDatabase, includeClosed = true): Promise<Project[]> {
  if (includeClosed) {
    return db.getAllAsync<Project>('SELECT * FROM projects ORDER BY name');
  }
  return db.getAllAsync<Project>('SELECT * FROM projects WHERE is_closed = 0 ORDER BY name');
}

export async function createProject(
  db: SQLiteDatabase,
  name: string,
  color: string,
  kind: ProjectKind = 'work'
): Promise<Project> {
  const id = generateId();
  await db.runAsync(
    'INSERT INTO projects (id, name, color, is_closed, kind) VALUES (?, ?, ?, 0, ?)',
    id,
    name,
    color,
    kind
  );
  await enqueueSync(db, 'projects', id, 'upsert');
  return { id, name, color, is_closed: 0, kind, priority: 'medium', aliases: null };
}

export async function updateProject(
  db: SQLiteDatabase,
  id: string,
  fields: Partial<Pick<Project, 'name' | 'color' | 'kind' | 'priority' | 'aliases' | 'needs_minutes' | 'managed' | 'next_action_task_id'>>
): Promise<void> {
  const entries = Object.entries(fields).filter(([, v]) => v !== undefined);
  if (entries.length === 0) return;
  const setClause = entries.map(([k]) => `${k} = ?`).join(', ');
  const values = entries.map(([, v]) => v as string | null);
  await db.runAsync(`UPDATE projects SET ${setClause} WHERE id = ?`, ...values, id);
  await enqueueSync(db, 'projects', id, 'upsert');
}

export async function closeProject(db: SQLiteDatabase, projectId: string): Promise<void> {
  const affectedTasks = await db.getAllAsync<{ id: string }>(
    "SELECT id FROM tasks WHERE project_id = ? AND status != 'cancelled'",
    projectId
  );
  await db.withTransactionAsync(async () => {
    await db.runAsync('UPDATE projects SET is_closed = 1 WHERE id = ?', projectId);
    await db.runAsync(
      "UPDATE tasks SET status = 'cancelled', updated_at = ? WHERE project_id = ? AND status != 'cancelled'",
      new Date().toISOString(),
      projectId
    );
  });
  await enqueueSync(db, 'projects', projectId, 'upsert');
  for (const task of affectedTasks) {
    await enqueueSync(db, 'tasks', task.id, 'upsert');
  }
}

// --- Tasks ---

/**
 * Task columns plus `blocked`: 1 while any task it waits for (waits_for, set in
 * Project plans) is still open. Blocked tasks stay out of Today and Plan my week.
 */
export const TASK_COLS = `*, EXISTS (SELECT 1 FROM tasks d WHERE tasks.waits_for IS NOT NULL AND d.status IN ('not_started', 'in_progress')
  AND (',' || tasks.waits_for || ',') LIKE ('%,' || d.id || ',%')) AS blocked`;
/** Waiting for another task that is still open (see TASK_COLS). */
export const isBlocked = (t: Pick<Task, 'blocked'>) => !!t.blocked;
/** Ids in a task's waits_for. */
export const waitsForIds = (t: Pick<Task, 'waits_for'>) =>
  (t.waits_for ?? '')
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);

/** SQL: the task is mine (not someone else's). */
export const NOT_OTHERS = "(assignee IS NULL OR TRIM(assignee) = '')";
/** Someone else does this task: a reminder only (no time, planning or estimates). */
export const isOthers = (t: Pick<Task, 'assignee'>) => !!t.assignee?.trim();

/** Open tasks someone else does, for reminders. */
export async function listOthersTasks(db: SQLiteDatabase): Promise<Task[]> {
  return db.getAllAsync<Task>(
    `SELECT ${TASK_COLS} FROM tasks WHERE NOT ${NOT_OTHERS} AND status IN ('not_started', 'in_progress')
     ORDER BY due_date IS NULL, due_date ASC, created_at DESC`
  );
}

export async function listTasks(
  db: SQLiteDatabase,
  filters: { projectId?: string; status?: TaskStatus; search?: string; includeOthers?: boolean } = {}
): Promise<Task[]> {
  const clauses: string[] = [];
  // Someone else's tasks are reminders only: left out unless a screen asks for them
  // (Project plans only).
  if (!filters.includeOthers) clauses.push(NOT_OTHERS);
  const params: string[] = [];
  if (filters.projectId) {
    clauses.push('project_id = ?');
    params.push(filters.projectId);
  }
  if (filters.status) {
    clauses.push('status = ?');
    params.push(filters.status);
  }
  if (filters.search?.trim()) {
    // A search also finds every task of a project whose name or alias matches.
    const projects = await db.getAllAsync<Project>('SELECT * FROM projects');
    const ids = projects.filter((p) => projectMatchesSearch(p, filters.search!)).map((p) => p.id);
    clauses.push(`(LOWER(title) LIKE ?${ids.length ? ` OR project_id IN (${ids.map(() => '?').join(', ')})` : ''})`);
    params.push(`%${filters.search.trim().toLowerCase()}%`, ...ids);
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  return db.getAllAsync<Task>(
    `SELECT ${TASK_COLS} FROM tasks ${where} ORDER BY due_date IS NULL, due_date ASC, created_at DESC`,
    ...params
  );
}

export async function listPendingTasksWithDueDate(db: SQLiteDatabase): Promise<Task[]> {
  return db.getAllAsync<Task>(
    `SELECT ${TASK_COLS} FROM tasks
     WHERE due_date IS NOT NULL AND status IN ('not_started', 'in_progress') AND ${NOT_OTHERS}
     ORDER BY due_date ASC`
  );
}

export async function getTask(db: SQLiteDatabase, id: string): Promise<Task | null> {
  return db.getFirstAsync<Task>(`SELECT ${TASK_COLS} FROM tasks WHERE id = ?`, id);
}

export async function createTask(
  db: SQLiteDatabase,
  fields: {
    title: string;
    description?: string | null;
    project_id: string;
    due_date?: string | null;
    estimate_hours?: number | null;
    task_type?: TaskType;
    start_time?: string | null;
    end_time?: string | null;
    repeat_days?: string | null;
    start_date?: string | null;
    lead_days?: number | null;
    category?: string | null;
    assignee?: string | null;
    version_id?: string | null;
  }
): Promise<Task> {
  const id = generateId();
  const now = new Date().toISOString();
  const kind = (await db.getFirstAsync<{ kind: string }>('SELECT kind FROM projects WHERE id = ?', fields.project_id))?.kind;
  if (!dueDateAllowed({ task_type: fields.task_type ?? 'task', repeat_days: fields.repeat_days ?? null }, kind)) {
    fields = { ...fields, due_date: null };
  }
  await db.runAsync(
    `INSERT INTO tasks (id, title, description, project_id, due_date, status, created_at, updated_at, total_time_seconds, estimate_hours, task_type, start_time, end_time, repeat_days, start_date, lead_days, category, assignee, version_id)
     VALUES (?, ?, ?, ?, ?, 'not_started', ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    fields.title,
    fields.description ?? null,
    fields.project_id,
    fields.due_date ?? null,
    now,
    now,
    fields.estimate_hours ?? null,
    fields.task_type ?? 'task',
    fields.start_time ?? null,
    fields.end_time ?? null,
    fields.repeat_days ?? null,
    fields.start_date ?? null,
    fields.lead_days ?? null,
    fields.category ?? null,
    fields.assignee?.trim() || null,
    fields.version_id ?? null
  );
  await enqueueSync(db, 'tasks', id, 'upsert');
  return {
    id,
    title: fields.title,
    description: fields.description ?? null,
    project_id: fields.project_id,
    due_date: fields.due_date ?? null,
    status: 'not_started',
    created_at: now,
    updated_at: now,
    total_time_seconds: 0,
    estimate_hours: fields.estimate_hours ?? null,
    pinned_week: null,
    task_type: fields.task_type ?? 'task',
    start_time: fields.start_time ?? null,
    end_time: fields.end_time ?? null,
    repeat_days: fields.repeat_days ?? null,
    start_date: fields.start_date ?? null,
    lead_days: fields.lead_days ?? null,
    done_dates: null,
    created_by: null,
    category: fields.category ?? null,
    assignee: fields.assignee?.trim() || null,
  };
}

export async function updateTask(
  db: SQLiteDatabase,
  id: string,
  fields: Partial<Pick<Task, 'title' | 'description' | 'project_id' | 'due_date' | 'status' | 'estimate_hours' | 'revised_estimate_hours' | 'pinned_week' | 'task_type' | 'start_time' | 'end_time' | 'repeat_days' | 'start_date' | 'lead_days' | 'done_dates' | 'checklist' | 'waiting_on' | 'waiting_until' | 'needs_minutes' | 'prep_hours' | 'category' | 'moved_dates' | 'phase_id' | 'assignee' | 'waits_for' | 'version_id' | 'in_tests'>>
): Promise<void> {
  if (fields.due_date) {
    // Personal projects don't take due dates (see dueDateAllowed).
    const current = await getTask(db, id);
    const merged = { ...current, ...fields } as Task;
    const kind = (await db.getFirstAsync<{ kind: string }>('SELECT kind FROM projects WHERE id = ?', merged.project_id))?.kind;
    if (current && !dueDateAllowed(merged, kind)) fields = { ...fields, due_date: null };
  }
  // Any status change ends 'in tests' unless it is being set on purpose.
  if (fields.status !== undefined && fields.in_tests === undefined) fields = { ...fields, in_tests: 0 };
  // Someone else's task is a reminder only: never categorised, estimated or planned.
  const others = fields.assignee !== undefined ? !!fields.assignee?.trim() : isOthers((await getTask(db, id)) ?? {});
  if (others) fields = { ...fields, category: null, estimate_hours: null, revised_estimate_hours: null, pinned_week: null };
  if (fields.project_id && fields.phase_id === undefined) {
    // A phase belongs to one project: moving the task drops the link.
    const current = await getTask(db, id);
    if (current && current.project_id !== fields.project_id && current.phase_id) fields = { ...fields, phase_id: null };
  }
  if (fields.project_id && fields.version_id === undefined) {
    // A version belongs to one project too.
    const current = await getTask(db, id);
    if (current && current.project_id !== fields.project_id && current.version_id) fields = { ...fields, version_id: null };
  }
  const entries = Object.entries(fields).filter(([, v]) => v !== undefined);
  if (entries.length === 0) return;
  const setClause = entries.map(([k]) => `${k} = ?`).join(', ');
  const values = entries.map(([, v]) => v as string | number | null);
  await db.runAsync(
    `UPDATE tasks SET ${setClause}, updated_at = ? WHERE id = ?`,
    ...values,
    new Date().toISOString(),
    id
  );
  await enqueueSync(db, 'tasks', id, 'upsert');
  if (fields.project_id) {
    // Logged time follows the task, so per-project totals stay right.
    const moved = await db.getAllAsync<{ id: string }>(
      'SELECT id FROM time_sessions WHERE task_id = ? AND project_id != ?',
      id,
      fields.project_id
    );
    for (const m of moved) {
      await db.runAsync('UPDATE time_sessions SET project_id = ? WHERE id = ?', fields.project_id, m.id);
      await enqueueSync(db, 'time_sessions', m.id, 'upsert');
    }
  }
}

export async function deleteTask(db: SQLiteDatabase, id: string): Promise<void> {
  const affectedSessions = await db.getAllAsync<{ id: string }>(
    'SELECT id FROM time_sessions WHERE task_id = ?',
    id
  );
  await db.withTransactionAsync(async () => {
    await db.runAsync('DELETE FROM time_sessions WHERE task_id = ?', id);
    await db.runAsync('DELETE FROM tasks WHERE id = ?', id);
  });
  for (const session of affectedSessions) {
    await enqueueSync(db, 'time_sessions', session.id, 'delete');
  }
  await enqueueSync(db, 'tasks', id, 'delete');
}

export async function markTaskDone(db: SQLiteDatabase, id: string): Promise<void> {
  await updateTask(db, id, { status: 'done' });
}

// --- Time sessions ---

export async function getRunningSession(db: SQLiteDatabase): Promise<TimeSession | null> {
  return db.getFirstAsync<TimeSession>('SELECT * FROM time_sessions WHERE end_time IS NULL');
}

async function recomputeTotalTime(db: SQLiteDatabase, taskId: string): Promise<void> {
  const row = await db.getFirstAsync<{ total: number | null }>(
    'SELECT SUM(duration_seconds) as total FROM time_sessions WHERE task_id = ?',
    taskId
  );
  await db.runAsync(
    'UPDATE tasks SET total_time_seconds = ? WHERE id = ?',
    row?.total ?? 0,
    taskId
  );
  await enqueueSync(db, 'tasks', taskId, 'upsert');
}

async function stopSession(db: SQLiteDatabase, session: TimeSession): Promise<void> {
  const endTime = new Date();
  const durationSeconds = Math.max(
    0,
    Math.round((endTime.getTime() - new Date(session.start_time).getTime()) / 1000)
  );
  await db.runAsync(
    'UPDATE time_sessions SET end_time = ?, duration_seconds = ? WHERE id = ?',
    endTime.toISOString(),
    durationSeconds,
    session.id
  );
  await enqueueSync(db, 'time_sessions', session.id, 'upsert');
  if (session.task_id) {
    await recomputeTotalTime(db, session.task_id);
  }
}

// --- Timer change listeners (the desktop sidebar shows the timer everywhere) ---
const timerListeners = new Set<() => void>();
export function onTimerChange(fn: () => void): () => void {
  timerListeners.add(fn);
  return () => {
    timerListeners.delete(fn);
  };
}
function notifyTimer() {
  timerListeners.forEach((fn) => fn());
}

// --- Paused timers ---
// Starting a timer while another runs pauses the running one (it goes on a
// stack). Stopping the active timer resumes the most recently paused one.
// A paused entry is a finished session with paused = 1; resuming clears the
// flag and opens a new session for the same task or project.

async function setPaused(db: SQLiteDatabase, ids: string[], paused: 0 | 1): Promise<void> {
  for (const id of ids) {
    await db.runAsync('UPDATE time_sessions SET paused = ? WHERE id = ?', paused, id);
    await enqueueSync(db, 'time_sessions', id, 'upsert');
  }
}

/** Clears paused entries for this task (or whole-project timer), e.g. when it starts again. */
async function clearPausedFor(db: SQLiteDatabase, taskId: string | null, projectId: string, exceptId?: string) {
  const rows = await db.getAllAsync<{ id: string }>(
    taskId
      ? 'SELECT id FROM time_sessions WHERE paused = 1 AND task_id = ?'
      : 'SELECT id FROM time_sessions WHERE paused = 1 AND task_id IS NULL AND project_id = ?',
    taskId ?? projectId
  );
  await setPaused(db, rows.map((r) => r.id).filter((id) => id !== exceptId), 0);
}

async function pauseSession(db: SQLiteDatabase, session: TimeSession): Promise<void> {
  await stopSession(db, session);
  await clearPausedFor(db, session.task_id, session.project_id, session.id);
  await setPaused(db, [session.id], 1);
}

export type PausedTimer = TimeSession & { label: string; color: string };

/** Paused timers, most recent first. Entries for finished or deleted tasks are dropped. */
export async function listPausedSessions(db: SQLiteDatabase): Promise<PausedTimer[]> {
  const rows = await db.getAllAsync<PausedTimer & { task_status: string | null; task_exists: string | null }>(
    `SELECT s.*, t.status AS task_status, t.id AS task_exists,
            COALESCE(t.title, p.name, 'Timer') AS label, COALESCE(p.color, '#999') AS color
     FROM time_sessions s
     LEFT JOIN tasks t ON t.id = s.task_id
     LEFT JOIN projects p ON p.id = s.project_id
     WHERE s.paused = 1 ORDER BY s.end_time DESC`
  );
  const stale = rows.filter((r) => r.task_id && (!r.task_exists || r.task_status === 'done' || r.task_status === 'cancelled'));
  if (stale.length) await setPaused(db, stale.map((r) => r.id), 0);
  const staleIds = new Set(stale.map((r) => r.id));
  return rows
    .filter((r) => !staleIds.has(r.id))
    .map(({ task_status: _s, task_exists: _e, ...r }) => r as PausedTimer);
}

/** Pause: stop the clock but keep the work on the paused list. */
export async function pauseTimerInner(db: SQLiteDatabase): Promise<void> {
  const running = await getRunningSession(db);
  if (running) await pauseSession(db, running);
  notifyTimer();
}

/** Resume a paused entry (pauses whatever is running now). */
export async function resumePausedInner(db: SQLiteDatabase, sessionId: string): Promise<void> {
  const s = await db.getFirstAsync<TimeSession>('SELECT * FROM time_sessions WHERE id = ?', sessionId);
  if (!s) return;
  await setPaused(db, [s.id], 0);
  if (s.task_id) await startTimerInner(db, s.task_id);
  else await startProjectTimerInner(db, s.project_id);
}

/** Take an entry off the paused list without resuming it. */
export async function dropPaused(db: SQLiteDatabase, sessionId: string): Promise<void> {
  await setPaused(db, [sessionId], 0);
  notifyTimer();
}

/** Stop the running timer and clear the paused list. */
export async function stopAllTimersInner(db: SQLiteDatabase): Promise<void> {
  const running = await getRunningSession(db);
  if (running) await stopTimerInner(db, running.id, { resume: false });
  const rows = await db.getAllAsync<{ id: string }>('SELECT id FROM time_sessions WHERE paused = 1');
  await setPaused(db, rows.map((r) => r.id), 0);
  notifyTimer();
}

/**
 * Logs a meeting occurrence: a finished session from its start to end time on
 * `date`. One-off meetings are also marked done; repeating ones stay open.
 */
export async function logMeeting(db: SQLiteDatabase, task: Task, date: string): Promise<void> {
  if (!task.start_time || !task.end_time) return;
  const [y, m, d] = date.split('-').map(Number);
  const at = (hhmm: string) => {
    const [h, min] = hhmm.split(':').map(Number);
    return new Date(y, m - 1, d, h, min);
  };
  const start = at(task.start_time);
  const end = at(task.end_time);
  const id = generateId();
  await db.withTransactionAsync(async () => {
    await db.runAsync(
      'INSERT INTO time_sessions (id, task_id, project_id, start_time, end_time, duration_seconds) VALUES (?, ?, ?, ?, ?, ?)',
      id,
      task.id,
      task.project_id,
      start.toISOString(),
      end.toISOString(),
      Math.max(0, Math.round((end.getTime() - start.getTime()) / 1000))
    );
    await enqueueSync(db, 'time_sessions', id, 'upsert');
    await recomputeTotalTime(db, task.id);
    if (!task.repeat_days) {
      await db.runAsync("UPDATE tasks SET status = 'done', updated_at = ? WHERE id = ?", new Date().toISOString(), task.id);
      await enqueueSync(db, 'tasks', task.id, 'upsert');
    }
  });
}

/** True if a session for this task already starts on `date` (local). */
export async function isMeetingLogged(db: SQLiteDatabase, taskId: string, date: string): Promise<boolean> {
  const row = await db.getFirstAsync<{ n: number }>(
    "SELECT COUNT(*) as n FROM time_sessions WHERE task_id = ? AND date(start_time, 'localtime') = ?",
    taskId,
    date
  );
  return (row?.n ?? 0) > 0;
}

// Starting a timer on a task pauses whatever timer is currently running
// (see Paused timers above); starting the one already running does nothing.
export async function startTimerInner(db: SQLiteDatabase, taskId: string): Promise<TimeSession> {
  const current = await getRunningSession(db);
  if (current?.task_id === taskId) return current;
  const id = generateId();
  const startTime = new Date().toISOString();
  const task = await getTask(db, taskId);
  if (!task) {
    throw new Error(`Task not found: ${taskId}`);
  }
  if (isOthers(task)) throw new Error(`${task.assignee} does this task: no time is logged on it.`);

  await db.withTransactionAsync(async () => {
    const running = await getRunningSession(db);
    if (running) {
      await pauseSession(db, running);
    }
    await clearPausedFor(db, taskId, task.project_id);
    await db.runAsync(
      'INSERT INTO time_sessions (id, task_id, project_id, start_time, end_time, duration_seconds) VALUES (?, ?, ?, ?, NULL, NULL)',
      id,
      taskId,
      task.project_id,
      startTime
    );
    if (task.status === 'not_started') {
      await updateTask(db, taskId, { status: 'in_progress' });
    }
  });
  await enqueueSync(db, 'time_sessions', id, 'upsert');
  notifyTimer();

  return {
    id,
    task_id: taskId,
    project_id: task.project_id,
    start_time: startTime,
    end_time: null,
    duration_seconds: null,
  };
}

// Starting a timer for a project directly (no task yet) — same rule: the
// running timer is paused.
export async function startProjectTimerInner(
  db: SQLiteDatabase,
  projectId: string
): Promise<TimeSession> {
  const current = await getRunningSession(db);
  if (current && current.task_id === null && current.project_id === projectId) return current;
  const id = generateId();
  const startTime = new Date().toISOString();

  await db.withTransactionAsync(async () => {
    const running = await getRunningSession(db);
    if (running) {
      await pauseSession(db, running);
    }
    await clearPausedFor(db, null, projectId);
    await db.runAsync(
      'INSERT INTO time_sessions (id, task_id, project_id, start_time, end_time, duration_seconds) VALUES (?, NULL, ?, ?, NULL, NULL)',
      id,
      projectId,
      startTime
    );
  });
  await enqueueSync(db, 'time_sessions', id, 'upsert');
  notifyTimer();

  return {
    id,
    task_id: null,
    project_id: projectId,
    start_time: startTime,
    end_time: null,
    duration_seconds: null,
  };
}

/**
 * Stops a timer. By default the most recently paused timer then resumes,
 * so an interruption hands back to what you were doing.
 */
export async function stopTimerInner(
  db: SQLiteDatabase,
  sessionId: string,
  { resume = true }: { resume?: boolean } = {}
): Promise<void> {
  let stopped = false;
  await db.withTransactionAsync(async () => {
    const session = await db.getFirstAsync<TimeSession>(
      'SELECT * FROM time_sessions WHERE id = ?',
      sessionId
    );
    if (session && session.end_time === null) {
      await stopSession(db, session);
      stopped = true;
    }
  });
  if (stopped && resume) {
    const [next] = await listPausedSessions(db);
    if (next) await resumePausedInner(db, next.id);
  }
  notifyTimer();
}

export async function listSessionsForTask(
  db: SQLiteDatabase,
  taskId: string
): Promise<TimeSession[]> {
  return db.getAllAsync<TimeSession>(
    'SELECT * FROM time_sessions WHERE task_id = ? ORDER BY start_time DESC',
    taskId
  );
}

export async function getSessionById(
  db: SQLiteDatabase,
  id: string
): Promise<TimeSession | null> {
  return db.getFirstAsync<TimeSession>('SELECT * FROM time_sessions WHERE id = ?', id);
}

export async function deleteSession(db: SQLiteDatabase, id: string): Promise<void> {
  const session = await getSessionById(db, id);
  await db.runAsync('DELETE FROM time_sessions WHERE id = ?', id);
  await enqueueSync(db, 'time_sessions', id, 'delete');
  if (session?.task_id) {
    await recomputeTotalTime(db, session.task_id);
  }
}

// Stopped, not-yet-assigned-to-a-task sessions — logged against a project directly.
export async function listUncategorizedSessions(db: SQLiteDatabase): Promise<TimeSession[]> {
  return db.getAllAsync<TimeSession>(
    `SELECT * FROM time_sessions
     WHERE task_id IS NULL AND end_time IS NOT NULL
     ORDER BY start_time DESC`
  );
}

// Moves a time entry to another project and/or task (null = project only).
// A given task decides the project. Recomputes both tasks' totals.
export async function moveSession(
  db: SQLiteDatabase,
  sessionId: string,
  projectId: string,
  taskId: string | null
): Promise<void> {
  const session = await getSessionById(db, sessionId);
  if (!session) return;
  if (taskId) {
    const task = await getTask(db, taskId);
    if (task) projectId = task.project_id;
  }
  if (session.project_id === projectId && session.task_id === taskId) return;
  await db.runAsync(
    'UPDATE time_sessions SET project_id = ?, task_id = ? WHERE id = ?',
    projectId,
    taskId,
    sessionId
  );
  await enqueueSync(db, 'time_sessions', sessionId, 'upsert');
  if (session.task_id && session.task_id !== taskId) await recomputeTotalTime(db, session.task_id);
  if (taskId) await recomputeTotalTime(db, taskId);
}

// Edits a stopped session's start/end time and recomputes duration + the
// owning task's total (if it has one).
export async function updateSessionTimes(
  db: SQLiteDatabase,
  sessionId: string,
  startTime: string,
  endTime: string
): Promise<void> {
  const durationSeconds = Math.max(
    0,
    Math.round((new Date(endTime).getTime() - new Date(startTime).getTime()) / 1000)
  );
  const session = await getSessionById(db, sessionId);
  await db.runAsync(
    'UPDATE time_sessions SET start_time = ?, end_time = ?, duration_seconds = ? WHERE id = ?',
    startTime,
    endTime,
    durationSeconds,
    sessionId
  );
  await enqueueSync(db, 'time_sessions', sessionId, 'upsert');
  if (session?.task_id) {
    await recomputeTotalTime(db, session.task_id);
  }
}

export interface TaskTimeForDay {
  task_id: string | null;
  title: string;
  project_id: string;
  total_seconds: number;
}

// day is a local calendar date string, YYYY-MM-DD
export async function getTaskTimeForDay(
  db: SQLiteDatabase,
  day: string
): Promise<TaskTimeForDay[]> {
  return db.getAllAsync<TaskTimeForDay>(
    `
    SELECT t.id as task_id, t.title as title, t.project_id as project_id,
           SUM(ts.duration_seconds) as total_seconds
    FROM time_sessions ts
    JOIN tasks t ON t.id = ts.task_id
    WHERE date(ts.start_time, 'localtime') = ? AND ts.duration_seconds IS NOT NULL
    GROUP BY t.id

    UNION ALL

    SELECT NULL as task_id, 'Uncategorized time' as title, ts.project_id as project_id,
           SUM(ts.duration_seconds) as total_seconds
    FROM time_sessions ts
    WHERE ts.task_id IS NULL AND date(ts.start_time, 'localtime') = ? AND ts.duration_seconds IS NOT NULL
    GROUP BY ts.project_id

    ORDER BY total_seconds DESC
  `,
    day,
    day
  );
}

export interface DayTotal {
  day: string;
  total_seconds: number;
}

// Inclusive range of local calendar date strings, YYYY-MM-DD
export async function getTotalsForDateRange(
  db: SQLiteDatabase,
  startDay: string,
  endDay: string
): Promise<DayTotal[]> {
  return db.getAllAsync<DayTotal>(
    `
    SELECT date(start_time, 'localtime') as day, SUM(duration_seconds) as total_seconds
    FROM time_sessions
    WHERE duration_seconds IS NOT NULL
      AND date(start_time, 'localtime') BETWEEN ? AND ?
    GROUP BY day
  `,
    startDay,
    endDay
  );
}

// --- Pending captures ---

export async function createPendingCapture(
  db: SQLiteDatabase,
  rawText: string,
  failureReason: PendingCaptureFailureReason,
  audioUri: string | null = null
): Promise<PendingCapture> {
  const id = generateId();
  const now = new Date().toISOString();
  await db.runAsync(
    'INSERT INTO pending_captures (id, raw_text, audio_uri, failure_reason, created_at, resolved) VALUES (?, ?, ?, ?, ?, 0)',
    id,
    rawText,
    audioUri,
    failureReason,
    now
  );
  return {
    id,
    raw_text: rawText,
    audio_uri: audioUri,
    failure_reason: failureReason,
    created_at: now,
    resolved: 0,
  };
}

export async function listPendingCaptures(
  db: SQLiteDatabase,
  includeResolved = false
): Promise<PendingCapture[]> {
  if (includeResolved) {
    return db.getAllAsync<PendingCapture>('SELECT * FROM pending_captures ORDER BY created_at DESC');
  }
  return db.getAllAsync<PendingCapture>(
    'SELECT * FROM pending_captures WHERE resolved = 0 ORDER BY created_at DESC'
  );
}

export async function resolvePendingCapture(db: SQLiteDatabase, id: string): Promise<void> {
  await db.runAsync('UPDATE pending_captures SET resolved = 1 WHERE id = ?', id);
}

// --- Ideas ---

export async function createIdea(
  db: SQLiteDatabase,
  title: string,
  body: string,
  projectId: string | null = null
): Promise<Idea> {
  const id = generateId();
  const now = new Date().toISOString();
  await db.runAsync(
    'INSERT INTO ideas (id, title, body, project_id, created_at) VALUES (?, ?, ?, ?, ?)',
    id,
    title,
    body,
    projectId,
    now
  );
  await enqueueSync(db, 'ideas', id, 'upsert');
  return { id, title, body, project_id: projectId, created_at: now, created_by: null, effort: null, priority: null, done_at: null };
}

export async function listIdeas(db: SQLiteDatabase, search?: string): Promise<Idea[]> {
  if (search?.trim()) {
    return db.getAllAsync<Idea>(
      'SELECT * FROM ideas WHERE LOWER(title) LIKE ? OR LOWER(body) LIKE ? ORDER BY created_at DESC',
      `%${search.trim().toLowerCase()}%`,
      `%${search.trim().toLowerCase()}%`
    );
  }
  return db.getAllAsync<Idea>('SELECT * FROM ideas ORDER BY created_at DESC');
}

export async function setIdeaProject(
  db: SQLiteDatabase,
  ideaId: string,
  projectId: string | null
): Promise<void> {
  await db.runAsync('UPDATE ideas SET project_id = ? WHERE id = ?', projectId, ideaId);
  await enqueueSync(db, 'ideas', ideaId, 'upsert');
}

export async function setIdeaEffort(db: SQLiteDatabase, ideaId: string, effort: IdeaEffort | null): Promise<void> {
  await db.runAsync('UPDATE ideas SET effort = ? WHERE id = ?', effort, ideaId);
  await enqueueSync(db, 'ideas', ideaId, 'upsert');
}

export async function setIdeaPriority(db: SQLiteDatabase, ideaId: string, priority: number | null): Promise<void> {
  await db.runAsync('UPDATE ideas SET priority = ? WHERE id = ?', priority, ideaId);
  await enqueueSync(db, 'ideas', ideaId, 'upsert');
}

/** Mark an idea as done (built) or reopen it. Done ideas stay, hidden by default. */
export async function setIdeaDone(db: SQLiteDatabase, ideaId: string, done: boolean): Promise<void> {
  await db.runAsync('UPDATE ideas SET done_at = ? WHERE id = ?', done ? new Date().toISOString() : null, ideaId);
  await enqueueSync(db, 'ideas', ideaId, 'upsert');
}

export async function deleteIdea(db: SQLiteDatabase, id: string): Promise<void> {
  await db.runAsync('DELETE FROM ideas WHERE id = ?', id);
  await enqueueSync(db, 'ideas', id, 'delete');
}

// --- Dashboard ---

export interface DayProjectTotal {
  day: string;
  project_id: string | null;
  total_seconds: number;
}

/** Logged seconds per local day and project, for a date range (inclusive). */
export async function getDayProjectTotals(
  db: SQLiteDatabase,
  startDay: string,
  endDay: string
): Promise<DayProjectTotal[]> {
  return db.getAllAsync<DayProjectTotal>(
    `
    SELECT date(start_time, 'localtime') as day, project_id, SUM(duration_seconds) as total_seconds
    FROM time_sessions
    WHERE duration_seconds IS NOT NULL
      AND date(start_time, 'localtime') BETWEEN ? AND ?
    GROUP BY day, project_id
  `,
    startDay,
    endDay
  );
}

/** Repeating task: mark one occurrence (its due date) done; the series stays open. */
export async function markOccurrenceDone(db: SQLiteDatabase, task: Task, date: string): Promise<void> {
  const dates = new Set((task.done_dates ?? '').split(',').filter(Boolean));
  dates.add(date);
  await updateTask(db, task.id, { done_dates: [...dates].sort().join(',') });
}

// --- Untracked gaps ---

/** Sessions overlapping [from, to) (ISO), running ones included. */
export async function listSessionsOverlapping(
  db: SQLiteDatabase,
  from: string,
  to: string
): Promise<TimeSession[]> {
  const rows = await db.getAllAsync<TimeSession>(
    'SELECT * FROM time_sessions WHERE start_time < ? ORDER BY start_time',
    to
  );
  const fromMs = new Date(from).getTime();
  return rows.filter((s) => (s.end_time ? new Date(s.end_time).getTime() : Date.now()) > fromMs);
}

export async function listNotWorkingOverlapping(
  db: SQLiteDatabase,
  from: string,
  to: string
): Promise<NotWorking[]> {
  const rows = await db.getAllAsync<NotWorking>('SELECT * FROM not_working WHERE start_time < ?', to);
  const fromMs = new Date(from).getTime();
  return rows.filter((r) => new Date(r.end_time).getTime() > fromMs);
}

/** id -> title for the given tasks (missing ids are left out). */
export async function getTaskTitles(db: SQLiteDatabase, ids: string[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();
  const rows = await db.getAllAsync<{ id: string; title: string }>(
    `SELECT id, title FROM tasks WHERE id IN (${unique.map(() => '?').join(', ')})`,
    ...unique
  );
  return new Map(rows.map((r) => [r.id, r.title]));
}

export async function deleteNotWorking(db: SQLiteDatabase, id: string): Promise<void> {
  await db.runAsync('DELETE FROM not_working WHERE id = ?', id);
  await enqueueSync(db, 'not_working', id, 'delete');
}

export async function markNotWorking(db: SQLiteDatabase, start: string, end: string): Promise<void> {
  const id = generateId();
  await db.runAsync('INSERT INTO not_working (id, start_time, end_time) VALUES (?, ?, ?)', id, start, end);
  await enqueueSync(db, 'not_working', id, 'upsert');
}

/** A finished time entry for a gap; adds to the task's logged time. */
export async function createFinishedSession(
  db: SQLiteDatabase,
  projectId: string,
  taskId: string | null,
  start: string,
  end: string
): Promise<string> {
  if (taskId) {
    const task = await getTask(db, taskId);
    if (task) projectId = task.project_id;
  }
  const id = generateId();
  const duration = Math.max(0, Math.round((new Date(end).getTime() - new Date(start).getTime()) / 1000));
  await db.runAsync(
    'INSERT INTO time_sessions (id, task_id, project_id, start_time, end_time, duration_seconds) VALUES (?, ?, ?, ?, ?, ?)',
    id,
    taskId,
    projectId,
    start,
    end,
    duration
  );
  await enqueueSync(db, 'time_sessions', id, 'upsert');
  if (taskId) await recomputeTotalTime(db, taskId);
  return id;
}

export interface SplitPiece {
  start: string;
  end: string;
  projectId: string;
  taskId: string | null;
}

/**
 * Splits a finished entry into pieces (cut times inside it). The first piece
 * keeps the entry's id; the others become new entries. Total time is unchanged
 * because the pieces tile the original range.
 */
export async function splitSession(db: SQLiteDatabase, sessionId: string, pieces: SplitPiece[]): Promise<void> {
  const session = await getSessionById(db, sessionId);
  if (!session || !session.end_time || pieces.length === 0) return;
  const [first, ...rest] = pieces;
  await updateSessionTimes(db, sessionId, first.start, first.end);
  await moveSession(db, sessionId, first.projectId, first.taskId);
  for (const p of rest) await createFinishedSession(db, p.projectId, p.taskId, p.start, p.end);
}

// Timer changes run one at a time: overlapping start/stop taps used to collide
// in the DB transaction, so Start silently did nothing.
let serialTimerChain: Promise<unknown> = Promise.resolve();
function serialTimer<T>(fn: () => Promise<T>): Promise<T> {
  const run = serialTimerChain.then(fn, fn);
  serialTimerChain = run.catch(() => undefined);
  return run;
}
export const startTimer = (db: SQLiteDatabase, taskId: string): Promise<TimeSession> =>
  serialTimer(() => startTimerInner(db, taskId));
export const startProjectTimer = (db: SQLiteDatabase, projectId: string): Promise<TimeSession> =>
  serialTimer(() => startProjectTimerInner(db, projectId));
export const stopTimer = (
  db: SQLiteDatabase,
  sessionId: string,
  opts: { resume?: boolean } = {}
): Promise<void> => serialTimer(() => stopTimerInner(db, sessionId, opts));
export const pauseTimer = (db: SQLiteDatabase): Promise<void> =>
  serialTimer(() => pauseTimerInner(db));
export const resumePaused = (db: SQLiteDatabase, sessionId: string): Promise<void> =>
  serialTimer(() => resumePausedInner(db, sessionId));
export const stopAllTimers = (db: SQLiteDatabase): Promise<void> =>
  serialTimer(() => stopAllTimersInner(db));
