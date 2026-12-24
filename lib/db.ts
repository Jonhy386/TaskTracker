import type { SQLiteDatabase } from 'expo-sqlite';

export const DATABASE_NAME = 'tasktracker.db';

const DEFAULT_PROJECTS = [
  { id: 'aqs', name: 'AQS', color: '#4F46E5' },
  { id: 'lactogal', name: 'Lactogal', color: '#059669' },
  { id: 'caetano', name: 'Caetano', color: '#DC2626' },
  { id: 'kt-internal', name: 'KT Internal', color: '#D97706' },
];

export async function migrateDbIfNeeded(db: SQLiteDatabase) {
  await migrateVersions(db);
  // Columns added without a version bump (safe to run every start, and other
  // changes can bump the version without clashing).
  await addMissingColumns(db, 'tasks', {
    // Repeating meetings/tasks: one-week moves and skips ('orig>new' pairs).
    moved_dates: 'TEXT',
    // Personal projects: the version a task belongs to (see lib/versions.ts).
    version_id: 'TEXT',
    // Versions board 'In tests' column (see Task.in_tests).
    in_tests: 'INTEGER',
  });
}

async function migrateVersions(db: SQLiteDatabase) {
  const DATABASE_VERSION = 23;
  const row = await db.getFirstAsync<{ user_version: number }>('PRAGMA user_version');
  let currentVersion = row?.user_version ?? 0;
  if (currentVersion >= DATABASE_VERSION) {
    return;
  }

  if (currentVersion === 0) {
    await db.execAsync(`
      PRAGMA journal_mode = 'wal';

      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY NOT NULL,
        name TEXT NOT NULL,
        color TEXT NOT NULL,
        is_closed INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY NOT NULL,
        title TEXT NOT NULL,
        description TEXT,
        project_id TEXT NOT NULL,
        due_date TEXT,
        status TEXT NOT NULL DEFAULT 'not_started',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        total_time_seconds INTEGER NOT NULL DEFAULT 0,
        FOREIGN KEY (project_id) REFERENCES projects(id)
      );

      CREATE TABLE IF NOT EXISTS time_sessions (
        id TEXT PRIMARY KEY NOT NULL,
        task_id TEXT NOT NULL,
        start_time TEXT NOT NULL,
        end_time TEXT,
        duration_seconds INTEGER,
        FOREIGN KEY (task_id) REFERENCES tasks(id)
      );

      CREATE TABLE IF NOT EXISTS pending_captures (
        id TEXT PRIMARY KEY NOT NULL,
        raw_text TEXT NOT NULL,
        failure_reason TEXT NOT NULL,
        created_at TEXT NOT NULL,
        resolved INTEGER NOT NULL DEFAULT 0
      );

      CREATE INDEX IF NOT EXISTS idx_tasks_project ON tasks(project_id);
      CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status);
      CREATE INDEX IF NOT EXISTS idx_sessions_task ON time_sessions(task_id);
    `);

    for (const p of DEFAULT_PROJECTS) {
      await db.runAsync(
        'INSERT OR IGNORE INTO projects (id, name, color, is_closed) VALUES (?, ?, ?, 0)',
        p.id,
        p.name,
        p.color
      );
    }

    currentVersion = 1;
  }

  if (currentVersion === 1) {
    await db.execAsync(`ALTER TABLE pending_captures ADD COLUMN audio_uri TEXT;`);
    currentVersion = 2;
  }

  if (currentVersion === 2) {
    await db.execAsync(`
      CREATE TABLE IF NOT EXISTS ideas (
        id TEXT PRIMARY KEY NOT NULL,
        title TEXT NOT NULL,
        body TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `);
    currentVersion = 3;
  }

  if (currentVersion === 3) {
    // Rebuild time_sessions to allow task_id to be null (time logged against a
    // project directly, categorized into a task later). project_id is
    // denormalized onto every session (backfilled from the task for existing
    // rows) so a session keeps its original project attribution even if the
    // task is later reassigned to a different project.
    await db.execAsync(`
      CREATE TABLE time_sessions_new (
        id TEXT PRIMARY KEY NOT NULL,
        task_id TEXT,
        project_id TEXT NOT NULL,
        start_time TEXT NOT NULL,
        end_time TEXT,
        duration_seconds INTEGER,
        FOREIGN KEY (task_id) REFERENCES tasks(id),
        FOREIGN KEY (project_id) REFERENCES projects(id)
      );

      INSERT INTO time_sessions_new (id, task_id, project_id, start_time, end_time, duration_seconds)
      SELECT ts.id, ts.task_id, t.project_id, ts.start_time, ts.end_time, ts.duration_seconds
      FROM time_sessions ts
      JOIN tasks t ON t.id = ts.task_id;

      DROP TABLE time_sessions;
      ALTER TABLE time_sessions_new RENAME TO time_sessions;

      CREATE INDEX IF NOT EXISTS idx_sessions_task ON time_sessions(task_id);
      CREATE INDEX IF NOT EXISTS idx_sessions_project ON time_sessions(project_id);
    `);
    currentVersion = 4;
  }

  if (currentVersion === 4) {
    await db.execAsync(`ALTER TABLE ideas ADD COLUMN project_id TEXT;`);
    currentVersion = 5;
  }

  if (currentVersion === 5) {
    // Queue of local writes waiting to be pushed to Supabase. Keyed by
    // "table:row_id" so repeated edits before the next sync collapse into
    // one pending op (INSERT OR REPLACE) instead of piling up.
    await db.execAsync(`
      CREATE TABLE IF NOT EXISTS sync_outbox (
        key TEXT PRIMARY KEY NOT NULL,
        table_name TEXT NOT NULL,
        row_id TEXT NOT NULL,
        op TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
    currentVersion = 6;
  }

  if (currentVersion === 6) {
    // Who created the row: null for João, 'claude' for the Claude connector.
    // Cloud-owned: pulled down, never pushed up.
    await db.execAsync(`
      ALTER TABLE tasks ADD COLUMN created_by TEXT;
      ALTER TABLE ideas ADD COLUMN created_by TEXT;
    `);
    currentVersion = 7;
  }

  if (currentVersion === 7) {
    // Optional estimate in hours (used by weekly planning).
    await db.execAsync(`ALTER TABLE tasks ADD COLUMN estimate_hours REAL;`);
    currentVersion = 8;
  }

  if (currentVersion === 8) {
    // Work vs personal project (only work counts toward weekly capacity).
    await db.execAsync(`ALTER TABLE projects ADD COLUMN kind TEXT NOT NULL DEFAULT 'work';`);
    currentVersion = 9;
  }

  if (currentVersion === 9) {
    // Weekly planning: project priority and "must be this week" pins.
    await db.execAsync(`
      ALTER TABLE projects ADD COLUMN priority TEXT NOT NULL DEFAULT 'medium';
      ALTER TABLE tasks ADD COLUMN pinned_week TEXT;
    `);
    currentVersion = 10;
  }

  if (currentVersion === 10) {
    // Meetings: a task type with a time slot and optional weekly repeat.
    await db.execAsync(`
      ALTER TABLE tasks ADD COLUMN task_type TEXT NOT NULL DEFAULT 'task';
      ALTER TABLE tasks ADD COLUMN start_time TEXT;
      ALTER TABLE tasks ADD COLUMN end_time TEXT;
      ALTER TABLE tasks ADD COLUMN repeat_days TEXT;
    `);
    currentVersion = 11;
  }

  if (currentVersion === 11) {
    // Task scheduling: not-before date, repeating-task window and done weeks.
    await db.execAsync(`
      ALTER TABLE tasks ADD COLUMN start_date TEXT;
      ALTER TABLE tasks ADD COLUMN lead_days INTEGER;
      ALTER TABLE tasks ADD COLUMN done_dates TEXT;
    `);
    currentVersion = 12;
  }

  if (currentVersion === 12) {
    // Paused timers: a finished session waiting to be resumed (see pauseTimer).
    await db.execAsync(`ALTER TABLE time_sessions ADD COLUMN paused INTEGER NOT NULL DEFAULT 0;`);
    currentVersion = 13;
  }

  if (currentVersion === 13) {
    // Untracked gaps marked "Not working" in the time report.
    await db.execAsync(`
      CREATE TABLE IF NOT EXISTS not_working (
        id TEXT PRIMARY KEY NOT NULL,
        start_time TEXT NOT NULL,
        end_time TEXT NOT NULL
      );
    `);
    currentVersion = 14;
  }

  if (currentVersion === 14) {
    // Project aliases: other names a project can be found by.
    await db.execAsync(`ALTER TABLE projects ADD COLUMN aliases TEXT;`);
    currentVersion = 15;
  }

  if (currentVersion === 15) {
    // Checklists, waiting-on, meeting minutes/preparation follow-ups.
    await db.execAsync(`
      ALTER TABLE tasks ADD COLUMN checklist TEXT;
      ALTER TABLE tasks ADD COLUMN waiting_on TEXT;
      ALTER TABLE tasks ADD COLUMN waiting_until TEXT;
      ALTER TABLE tasks ADD COLUMN needs_minutes INTEGER;
      ALTER TABLE tasks ADD COLUMN prep_hours REAL;
      ALTER TABLE tasks ADD COLUMN linked_meeting_id TEXT;
      ALTER TABLE tasks ADD COLUMN link_kind TEXT;
      ALTER TABLE projects ADD COLUMN needs_minutes INTEGER NOT NULL DEFAULT 0;
    `);
    currentVersion = 16;
  }

  if (currentVersion === 16) {
    // Task categories (optional type of work, for estimate vs actual).
    await db.execAsync(`ALTER TABLE tasks ADD COLUMN category TEXT;`);
    currentVersion = 17;
  }

  if (currentVersion === 17) {
    // Ideas: effort tag (quick win / long view) and priority order.
    await db.execAsync(`
      ALTER TABLE ideas ADD COLUMN effort TEXT;
      ALTER TABLE ideas ADD COLUMN priority INTEGER;
    `);
    currentVersion = 18;
  }

  if (currentVersion === 18) {
    // Project management: "I'm managing a project here", next action, task phase.
    await db.execAsync(`
      ALTER TABLE projects ADD COLUMN managed INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE projects ADD COLUMN next_action_task_id TEXT;
      ALTER TABLE tasks ADD COLUMN phase_id TEXT;
    `);
    currentVersion = 19;
  }

  if (currentVersion === 19) {
    // Ideas: done (built) ideas are kept but hidden by default.
    await db.execAsync(`ALTER TABLE ideas ADD COLUMN done_at TEXT;`);
    currentVersion = 20;
  }

  if (currentVersion === 20) {
    // Updated estimate for ongoing tasks (the first estimate stays as it was).
    await db.execAsync(`ALTER TABLE tasks ADD COLUMN revised_estimate_hours REAL;`);
    currentVersion = 21;
  }

  if (currentVersion === 21) {
    // Tasks done by someone else (reminder only, no time).
    await db.execAsync(`ALTER TABLE tasks ADD COLUMN assignee TEXT;`)
    currentVersion = 22;
  }

  if (currentVersion === 22) {
    // Task dependencies: ids of the tasks this one waits for (comma-separated).
    await db.execAsync(`ALTER TABLE tasks ADD COLUMN waits_for TEXT;`);
    currentVersion = 23;
  }

  await db.execAsync(`PRAGMA user_version = ${DATABASE_VERSION}`);
}

async function addMissingColumns(db: SQLiteDatabase, table: string, columns: Record<string, string>) {
  const existing = new Set((await db.getAllAsync<{ name: string }>(`PRAGMA table_info(${table})`)).map((c) => c.name));
  for (const [name, type] of Object.entries(columns)) {
    if (!existing.has(name)) await db.execAsync(`ALTER TABLE ${table} ADD COLUMN ${name} ${type};`);
  }
}
