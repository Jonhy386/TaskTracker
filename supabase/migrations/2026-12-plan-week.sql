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
