-- Project management (Dec 2026): "I'm managing a project here" switch, macro
-- plan phases with target dates, next action per project.

-- One switch per project/client: João is the project manager AND there is an
-- active project to manage. All project-management features show only when on.
alter table projects add column if not exists managed boolean not null default false;
-- The one task that moves the project forward (flagged in the Friday review
-- when missing, finished, cancelled or waiting on someone).
alter table projects add column if not exists next_action_task_id text;

-- Macro plan: phases with a target date (required). Not ordered: several can
-- run at once. done = phase finished.
create table if not exists project_phases (
  id text primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  project_id text not null references projects (id),
  name text not null,
  target_date date not null,
  done boolean not null default false,
  sort int not null default 0,
  created_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_project_phases_project on project_phases (user_id, project_id);
alter table project_phases enable row level security;
drop policy if exists "own rows" on project_phases;
create policy "own rows" on project_phases for all
  using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- Tasks and weekly objectives can belong to a phase.
alter table tasks add column if not exists phase_id text;
alter table weekly_objectives add column if not exists phase_id text;
