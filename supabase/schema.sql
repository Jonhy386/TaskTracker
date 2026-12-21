                        -- TaskTracker cloud schema. Run this once in the Supabase SQL editor
                        -- (Project -> SQL Editor -> New query -> paste -> Run).
                        --
                        -- Mirrors the local SQLite schema (lib/db.ts) one-for-one for projects,
                        -- tasks, ideas and time_sessions, with a user_id + RLS policy added on
                        -- each so the data is scoped to whoever is signed in. pending_captures
                        -- (the on-device "Needs Review" queue for failed AI parses) stays
                        -- local-only and is not synced.
                        
                        create table if not exists projects (
                          id text primary key,
                          user_id uuid not null references auth.users (id) on delete cascade,
                          name text not null,
                          color text not null,
                          is_closed boolean not null default false,
                          updated_at timestamptz not null default now()
                        );
                        
                        create table if not exists tasks (
                          id text primary key,
                          user_id uuid not null references auth.users (id) on delete cascade,
                          title text not null,
                          description text,
                          project_id text not null references projects (id),
                          due_date date,
                          status text not null default 'not_started',
                          created_at timestamptz not null default now(),
                          updated_at timestamptz not null default now(),
                          total_time_seconds integer not null default 0
                        );
                        
                        create table if not exists ideas (
                          id text primary key,
                          user_id uuid not null references auth.users (id) on delete cascade,
                          title text not null,
                          body text not null,
                          project_id text references projects (id),
                          created_at timestamptz not null default now()
                        );
                        
                        create table if not exists time_sessions (
                          id text primary key,
                          user_id uuid not null references auth.users (id) on delete cascade,
                          task_id text references tasks (id),
                          project_id text not null references projects (id),
                          start_time timestamptz not null,
                          end_time timestamptz,
                          duration_seconds integer
                        );
                        
                        -- Web Push subscriptions, one row per browser/device that enabled reminders.
                        create table if not exists push_subscriptions (
                          id uuid primary key default gen_random_uuid(),
                          user_id uuid not null references auth.users (id) on delete cascade,
                          endpoint text not null unique,
                          p256dh text not null,
                          auth_key text not null,
                          created_at timestamptz not null default now()
                        );

                        -- "Please open Quick Add and start recording" signal, written by the
                        -- request-capture Edge Function (hit from an iOS Shortcut bound to the
                        -- Action Button) and consumed by the app on launch/foreground - see
                        -- lib/captureIntent.ts. Works around iOS dropping the URL path when a
                        -- Shortcut opens an installed Home Screen web app via webapp://, so the
                        -- "open straight into recording" signal travels through the database
                        -- instead of the URL.
                        create table if not exists capture_intents (
                          id uuid primary key default gen_random_uuid(),
                          user_id uuid not null references auth.users (id) on delete cascade,
                          created_at timestamptz not null default now()
                        );

                        create index if not exists idx_tasks_user on tasks (user_id);
                        create index if not exists idx_tasks_project on tasks (project_id);
                        create index if not exists idx_ideas_user on ideas (user_id);
                        create index if not exists idx_sessions_user on time_sessions (user_id);
                        create index if not exists idx_push_subs_user on push_subscriptions (user_id);
                        create index if not exists idx_capture_intents_user on capture_intents (user_id);

                        alter table projects enable row level security;
                        alter table tasks enable row level security;
                        alter table ideas enable row level security;
                        alter table time_sessions enable row level security;
                        alter table push_subscriptions enable row level security;
                        alter table capture_intents enable row level security;

                        create policy "own rows" on projects for all
                          using (auth.uid() = user_id) with check (auth.uid() = user_id);
                        create policy "own rows" on tasks for all
                          using (auth.uid() = user_id) with check (auth.uid() = user_id);
                        create policy "own rows" on ideas for all
                          using (auth.uid() = user_id) with check (auth.uid() = user_id);
                        create policy "own rows" on time_sessions for all
                          using (auth.uid() = user_id) with check (auth.uid() = user_id);
                        create policy "own rows" on push_subscriptions for all
                          using (auth.uid() = user_id) with check (auth.uid() = user_id);
                        create policy "own rows" on capture_intents for all
                          using (auth.uid() = user_id) with check (auth.uid() = user_id);

                        -- Daily due-date reminder push, run once the send-reminders Edge
                        -- Function (supabase/functions/send-reminders) is deployed with its
                        -- CRON_SECRET/VAPID_* secrets set. Fires at 08:45 UTC, which is 08:45
                        -- Lisbon time in winter (WET, UTC+0) and 09:45 in summer (WEST, UTC+1,
                        -- late March-late October) - pg_cron has no per-job DST awareness, so
                        -- the clock time it actually lands at drifts by an hour across the
                        -- year. Adjust the "45 8 * * *" below (or re-run this block with a
                        -- different time) if that matters to you.
                        --
                        -- Replace your-project-ref and your-cron-secret below with your own
                        -- project ref and the same CRON_SECRET value set on the function -
                        -- never commit the real secret to this file.
                        create extension if not exists pg_cron;
                        create extension if not exists pg_net;

                        select cron.schedule(
                          'daily-task-reminders',
                          '45 8 * * *',
                          $$
                          select net.http_post(
                            url := 'https://your-project-ref.supabase.co/functions/v1/send-reminders',
                            headers := jsonb_build_object(
                              'Content-Type', 'application/json',
                              'x-cron-secret', 'your-cron-secret'
                            ),
                            body := '{}'::jsonb
                          );
                          $$
                        );

                        -- To change the schedule later: select cron.unschedule('daily-task-reminders');
                        -- then re-run the cron.schedule call above with a new time.
                        -- To check it's firing: select * from cron.job_run_details order by start_time desc limit 5;

-- Claude connector (Dec 2026): who created a row ('claude' or null = João),
-- and which workspace folder a project maps to (e.g. 'projects/watchlog').
alter table tasks add column if not exists created_by text;
alter table ideas add column if not exists created_by text;
alter table projects add column if not exists workspace_folder text;

-- Task estimates (Dec 2026)
alter table tasks add column if not exists estimate_hours numeric;

-- See migrations/2026-12-work-capacity.sql
-- Work capacity (Dec 2026): projects are work or personal; per-user work settings.
alter table projects add column if not exists kind text not null default 'work';
alter table projects drop constraint if exists projects_kind_check;
alter table projects add constraint projects_kind_check check (kind in ('work', 'personal'));
update projects set kind = 'personal'
  where name in ('Personal', 'Receitas app', 'Tasks app', 'TV Tracker app', 'TW Planner');

create table if not exists user_settings (
  user_id uuid primary key references auth.users (id) on delete cascade,
  work_hours_per_day numeric not null default 7.5,
  work_days int[] not null default '{1,2,3,4,5}', -- ISO weekdays, 1 = Monday
  days_off date[] not null default '{}',          -- vacation etc. (holidays are automatic)
  updated_at timestamptz not null default now()
);
alter table user_settings enable row level security;
drop policy if exists "own rows" on user_settings;
create policy "own rows" on user_settings for all
  using (auth.uid() = user_id) with check (auth.uid() = user_id);
insert into user_settings (user_id) select id from auth.users on conflict do nothing;

-- See migrations/2026-12-plan-week.sql
-- Plan my week (Dec 2026)
alter table projects add column if not exists priority text not null default 'medium';
alter table projects drop constraint if exists projects_priority_check;
alter table projects add constraint projects_priority_check check (priority in ('high', 'medium', 'low'));

-- Monday of the week a task is pinned to ("must be this week"), or null.
alter table tasks add column if not exists pinned_week date;

-- Default order of planning rules.
alter table user_settings add column if not exists plan_rules text[] not null
  default '{due_date,project_priority,in_progress,oldest,shortest}';

create table if not exists week_plans (
  user_id uuid not null references auth.users (id) on delete cascade,
  week_start date not null,            -- Monday
  rules text[] not null,
  days jsonb not null,                 -- [{date, capacity, items:[{task_id, hours}]}]
  overflow jsonb not null default '[]',
  updated_at timestamptz not null default now(),
  primary key (user_id, week_start)
);
alter table week_plans enable row level security;
drop policy if exists "own rows" on week_plans;
create policy "own rows" on week_plans for all
  using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- See migrations/2026-12-meetings.sql
-- Meetings as a task type (Dec 2026)
alter table tasks add column if not exists task_type text not null default 'task';
alter table tasks drop constraint if exists tasks_task_type_check;
alter table tasks add constraint tasks_task_type_check check (task_type in ('task', 'meeting'));
alter table tasks add column if not exists start_time text;   -- 'HH:MM' (meetings)
alter table tasks add column if not exists end_time text;     -- 'HH:MM' (meetings)
alter table tasks add column if not exists repeat_days text;  -- ISO weekdays '1,3' = weekly on Mon+Wed; null = one-off

-- Meeting occurrences switched off in a saved week plan: ['<task_id>@YYYY-MM-DD']
alter table week_plans add column if not exists excluded jsonb not null default '[]';

-- See migrations/2026-12-plan-moves.sql
-- Manual moves in Plan my week (Dec 2026): { "<task_id>": "YYYY-MM-DD" | "removed" }
alter table week_plans add column if not exists moves jsonb not null default '{}';

-- See migrations/2026-12-task-scheduling.sql
-- Task scheduling (Dec 2026)
alter table tasks add column if not exists start_date date;   -- optional "not before" date
alter table tasks add column if not exists lead_days int;     -- repeating tasks: can start N days before the due weekday (null = any day that week)
alter table tasks add column if not exists done_dates text;   -- repeating tasks: occurrences done, 'YYYY-MM-DD,YYYY-MM-DD'
alter table tasks add column if not exists moved_dates text;  -- repeating meetings/tasks: one-week moves 'orig>new', 'orig>' = skipped (migrations/2026-12-moved-occurrences.sql)

-- See migrations/2026-12-work-times.sql
-- Work-day times (Dec 2026): when the day starts and the lunch break.
alter table user_settings add column if not exists day_start text default '09:00';
alter table user_settings add column if not exists lunch_start text default '13:00';
alter table user_settings add column if not exists lunch_end text default '14:00';

-- See migrations/2026-12-registered-days.sql
-- Days already copied to the company time system (Dec 2026). No row = pending.
create table if not exists registered_days (
  user_id uuid not null references auth.users (id) on delete cascade,
  day date not null,
  registered_at timestamptz not null default now(),
  primary key (user_id, day)
);
alter table registered_days enable row level security;
drop policy if exists "own rows" on registered_days;
create policy "own rows" on registered_days for all
  using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- See migrations/2026-12-plan-quick-wins.sql
-- Daily buffer, idea effort/priority, task category list (Dec 2026).
alter table user_settings add column if not exists daily_buffer_minutes int not null default 30;
alter table ideas add column if not exists effort text;
alter table ideas drop constraint if exists ideas_effort_check;
alter table ideas add constraint ideas_effort_check check (effort is null or effort in ('quick_win', 'long_view'));
alter table ideas add column if not exists priority int;
alter table user_settings add column if not exists categories text[]; -- seeded by the migration

-- See migrations/2026-12-friday-review.sql (Dec 2026): weekly_objectives,
-- week_plan_baselines (+ freeze trigger on week_plans), tasks.completed_at
-- (+ trigger), user_settings.stale_after_days.

-- See migrations/2026-12-project-management.sql (Dec 2026): projects.managed,
-- projects.next_action_task_id, project_phases, tasks.phase_id,
-- weekly_objectives.phase_id.
-- See migrations/2026-12-objective-colors.sql: objective status is achieved / in_progress / blocked.
-- See migrations/2026-12-slipped-tasks.sql: week_plan_baselines.slip_decisions (Friday review "Slipped" step).

-- See migrations/2026-12-ideas-done.sql: ideas.done_at (null = open; set = done, hidden by default).
alter table ideas add column if not exists done_at timestamptz;

-- See migrations/2026-12-revised-estimate.sql: tasks.revised_estimate_hours (updated
-- estimate once time is logged; widget_now() uses it).
alter table tasks add column if not exists revised_estimate_hours numeric;

-- See migrations/2026-12-others-tasks.sql: tasks.assignee (someone else does it;
-- null = me). Reminders only: widget_now() skips them.
alter table tasks add column if not exists assignee text;

-- See migrations/2026-12-task-dependencies.sql: tasks.waits_for (ids of the tasks
-- this one waits for; locked out of Today / Plan my week until they are done).
alter table tasks add column if not exists waits_for text;
