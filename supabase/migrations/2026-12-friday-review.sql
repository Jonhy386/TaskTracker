-- Friday review (Dec 2026): weekly objectives, frozen weekly plan, stale tasks.

-- Weekly objectives. Free-standing for a week (week_start = Monday), optionally
-- linked to a project and to tasks. status/reason are written in the Friday
-- review: 'achieved' / 'not_achieved' (null = not reviewed yet).
create table if not exists weekly_objectives (
  id text primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  week_start date not null,
  title text not null,
  project_id text references projects (id),
  task_ids text[] not null default '{}',
  status text,
  reason text,
  sort int not null default 0,
  created_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table weekly_objectives drop constraint if exists weekly_objectives_status_check;
alter table weekly_objectives add constraint weekly_objectives_status_check
  check (status is null or status in ('achieved', 'not_achieved'));
create index if not exists idx_weekly_objectives_week on weekly_objectives (user_id, week_start);
alter table weekly_objectives enable row level security;
drop policy if exists "own rows" on weekly_objectives;
create policy "own rows" on weekly_objectives for all
  using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- Frozen weekly plan (baseline). Kept in step with the saved plan until the
-- week starts (so Friday's tweaks count); from Monday on it never changes,
-- and a plan first saved during the week is frozen as it was first saved.
create table if not exists week_plan_baselines (
  user_id uuid not null references auth.users (id) on delete cascade,
  week_start date not null,
  days jsonb not null,
  overflow jsonb not null default '[]',
  frozen_at timestamptz not null default now(),
  primary key (user_id, week_start)
);
alter table week_plan_baselines enable row level security;
drop policy if exists "own rows" on week_plan_baselines;
create policy "own rows" on week_plan_baselines for all
  using (auth.uid() = user_id) with check (auth.uid() = user_id);

create or replace function freeze_week_plan() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if (now() at time zone 'Europe/Lisbon')::date < new.week_start then
    insert into week_plan_baselines (user_id, week_start, days, overflow, frozen_at)
    values (new.user_id, new.week_start, new.days, new.overflow, now())
    on conflict (user_id, week_start) do update
      set days = excluded.days, overflow = excluded.overflow, frozen_at = excluded.frozen_at;
  else
    insert into week_plan_baselines (user_id, week_start, days, overflow, frozen_at)
    values (new.user_id, new.week_start, new.days, new.overflow, now())
    on conflict (user_id, week_start) do nothing;
  end if;
  return new;
end;
$$;
drop trigger if exists week_plans_freeze on week_plans;
create trigger week_plans_freeze after insert or update on week_plans
  for each row execute function freeze_week_plan();

-- Plans saved before this existed: their current version is the best baseline we have.
insert into week_plan_baselines (user_id, week_start, days, overflow, frozen_at)
select user_id, week_start, days, overflow, updated_at from week_plans
on conflict do nothing;

-- When a task was finished (for "done this week"). Cloud-only, set by a trigger
-- from the status change, so the app and the connector don't have to send it.
alter table tasks add column if not exists completed_at timestamptz;
create or replace function set_task_completed_at() returns trigger
language plpgsql as $$
begin
  if new.status = 'done' then
    if tg_op = 'INSERT' or old.status is distinct from 'done' then
      new.completed_at := coalesce(new.updated_at, now());
    elsif new.completed_at is null then
      new.completed_at := old.completed_at;
    end if;
  else
    new.completed_at := null;
  end if;
  return new;
end;
$$;
drop trigger if exists tasks_completed_at on tasks;
create trigger tasks_completed_at before insert or update on tasks
  for each row execute function set_task_completed_at();
update tasks set completed_at = updated_at where status = 'done' and completed_at is null;

-- Stale tasks: a work task untouched for this many days shows in the review.
alter table user_settings add column if not exists stale_after_days int not null default 14;
