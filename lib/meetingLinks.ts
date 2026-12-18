// Meeting follow-ups: a "Send minutes" task right after a meeting, and a
// "Prepare" task before it. Each is an ordinary task linked to its meeting
// (linked_meeting_id + link_kind), with a fixed id `<meeting id>:<kind>` so
// two devices reconciling at the same time make the same row, not duplicates.
//
// - Minutes: on when the meeting says so, else the project's default.
//   ~20 minutes per meeting hour (min 15). Planned on the meeting's day.
// - Preparation: on when the meeting has prep_hours > 0. Due on the meeting's
//   day; it can be planned any time before (its due date is editable).
// Repeating meetings get repeating follow-ups on the same weekdays.
// Turning a follow-up off, or cancelling/deleting the meeting, cancels it.
import type { SQLiteDatabase } from 'expo-sqlite';
import { isMeeting, meetingHours } from './meetings';
import { enqueueSync } from './syncOutbox';
import type { LinkKind, Project, Task } from './types';
import { toDateKey } from './workCalendar';

const KINDS: LinkKind[] = ['minutes', 'prep'];

export const linkId = (meetingId: string, kind: LinkKind) => `${meetingId}:${kind}`;

export function wantsMinutes(meeting: Task, project: Project | undefined): boolean {
  return meeting.needs_minutes != null ? !!meeting.needs_minutes : !!project?.needs_minutes;
}

export function minutesHours(meeting: Task): number {
  return Math.max(0.25, Math.round((meetingHours(meeting) / 3) * 4) / 4);
}

function wanted(meeting: Task, project: Project | undefined, kind: LinkKind): boolean {
  if (!isMeeting(meeting) || meeting.status === 'cancelled' || !meeting.due_date) return false;
  if (meeting.repeat_days && meeting.status === 'done') return false; // series ended
  return kind === 'minutes' ? wantsMinutes(meeting, project) : (meeting.prep_hours ?? 0) > 0;
}

// firstDue: a repeating follow-up starts from today (or the meeting's start, if
// later), never from the series' first date: past weeks aren't owed.
function desiredFields(meeting: Task, kind: LinkKind, firstDue: string | null) {
  const repeating = !!meeting.repeat_days;
  return {
    title: kind === 'minutes' ? `Send minutes: ${meeting.title}` : `Prepare: ${meeting.title}`,
    project_id: meeting.project_id,
    due_date: repeating ? firstDue : meeting.due_date,
    task_type: 'task',
    repeat_days: meeting.repeat_days ?? null,
    // One-week moves / skips of the meeting move its follow-ups too.
    moved_dates: repeating ? meeting.moved_dates ?? null : null,
    // Minutes happen on the day itself; prep can start a day early for weekly meetings.
    lead_days: repeating ? (kind === 'minutes' ? 0 : 1) : null,
    start_date: !repeating && kind === 'minutes' ? meeting.due_date : null,
    estimate_hours: kind === 'minutes' ? minutesHours(meeting) : Number(meeting.prep_hours),
    linked_meeting_id: meeting.id,
    link_kind: kind,
  } as const;
}

const same = (a: unknown, b: unknown) => String(a ?? '') === String(b ?? '');
const isOpen = (t: Task) => t.status === 'not_started' || t.status === 'in_progress';

async function setStatus(db: SQLiteDatabase, id: string, status: string) {
  await db.runAsync('UPDATE tasks SET status = ?, updated_at = ? WHERE id = ?', status, new Date().toISOString(), id);
  await enqueueSync(db, 'tasks', id, 'upsert');
}

/** Makes one meeting's follow-up tasks match its settings. Returns true if anything changed. */
export async function syncMeetingLinks(db: SQLiteDatabase, meeting: Task, project: Project | undefined): Promise<boolean> {
  let changed = false;
  for (const kind of KINDS) {
    const id = linkId(meeting.id, kind);
    const existing = await db.getFirstAsync<Task>('SELECT * FROM tasks WHERE id = ?', id);
    if (!wanted(meeting, project, kind)) {
      if (existing && isOpen(existing)) {
        await setStatus(db, id, 'cancelled');
        changed = true;
      }
      continue;
    }
    const today = toDateKey(new Date());
    const start = meeting.due_date! > today ? meeting.due_date! : today;
    // Once created, keep its first date (missed weeks stay owed) unless the meeting now starts later.
    const firstDue = existing?.repeat_days && existing.due_date && existing.due_date >= meeting.due_date! ? existing.due_date : start;
    const want = desiredFields(meeting, kind, firstDue);
    const now = new Date().toISOString();
    // Never create follow-ups for one-off meetings that are already over.
    if (!existing && !meeting.repeat_days && (meeting.due_date! < today || meeting.status === 'done')) continue;
    if (!existing) {
      await db.runAsync(
        `INSERT INTO tasks (id, title, description, project_id, due_date, status, created_at, updated_at, total_time_seconds,
           estimate_hours, task_type, start_time, end_time, repeat_days, start_date, lead_days, linked_meeting_id, link_kind, moved_dates)
         VALUES (?, ?, NULL, ?, ?, 'not_started', ?, ?, 0, ?, 'task', NULL, NULL, ?, ?, ?, ?, ?, ?)`,
        id, want.title, want.project_id, want.due_date, now, now, want.estimate_hours,
        want.repeat_days, want.start_date, want.lead_days, want.linked_meeting_id, want.link_kind, want.moved_dates
      );
      await enqueueSync(db, 'tasks', id, 'upsert');
      changed = true;
      continue;
    }
    // Switched back on after being cancelled: bring it back.
    if (existing.status === 'cancelled') {
      await setStatus(db, id, 'not_started');
      changed = true;
    }
    // Keep it in step with the meeting (title, date, repeat, length). The due
    // date of a one-off prep task is left alone once João has moved it.
    const keys = Object.keys(want) as (keyof typeof want)[];
    const diff = keys.filter((k) => {
      if (k === 'due_date' && kind === 'prep' && !meeting.repeat_days && existing.due_date && existing.due_date <= (meeting.due_date ?? '')) return false;
      return !same(existing[k as keyof Task], want[k]);
    });
    if (diff.length) {
      await db.runAsync(
        `UPDATE tasks SET ${diff.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`,
        ...diff.map((k) => want[k] as string | number | null),
        now,
        id
      );
      await enqueueSync(db, 'tasks', id, 'upsert');
      changed = true;
    }
  }
  return changed;
}

/**
 * Brings every meeting's follow-ups in line (also for meetings Claude created
 * through the connector, and after a project's default changes), and cancels
 * open follow-ups whose meeting is gone. Returns true if anything changed.
 */
export async function reconcileMeetingLinks(db: SQLiteDatabase): Promise<boolean> {
  const [tasks, projects] = await Promise.all([
    db.getAllAsync<Task>('SELECT * FROM tasks'),
    db.getAllAsync<Project>('SELECT * FROM projects'),
  ]);
  const projectById = new Map(projects.map((p) => [p.id, p]));
  const ids = new Set(tasks.map((t) => t.id));
  let changed = false;
  for (const t of tasks) {
    if (isMeeting(t)) {
      if (await syncMeetingLinks(db, t, projectById.get(t.project_id))) changed = true;
    } else if (t.linked_meeting_id && !ids.has(t.linked_meeting_id) && isOpen(t)) {
      await setStatus(db, t.id, 'cancelled');
      changed = true;
    }
  }
  return changed;
}
