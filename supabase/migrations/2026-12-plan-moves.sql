-- Manual moves in Plan my week (Dec 2026): { "<task_id>": "YYYY-MM-DD" | "removed" }
alter table week_plans add column if not exists moves jsonb not null default '{}';
