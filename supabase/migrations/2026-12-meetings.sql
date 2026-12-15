-- Meetings as a task type (Dec 2026)
alter table tasks add column if not exists task_type text not null default 'task';
alter table tasks drop constraint if exists tasks_task_type_check;
alter table tasks add constraint tasks_task_type_check check (task_type in ('task', 'meeting'));
alter table tasks add column if not exists start_time text;   -- 'HH:MM' (meetings)
alter table tasks add column if not exists end_time text;     -- 'HH:MM' (meetings)
alter table tasks add column if not exists repeat_days text;  -- ISO weekdays '1,3' = weekly on Mon+Wed; null = one-off

-- Meeting occurrences switched off in a saved week plan: ['<task_id>@YYYY-MM-DD']
alter table week_plans add column if not exists excluded jsonb not null default '[]';
