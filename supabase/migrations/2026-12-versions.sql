-- Versions (Dec 2026): plan development per version for PERSONAL projects.
-- A version has a name and one expected delivery date that João sets himself;
-- tasks carry no dates or estimates there, they just belong to a version
-- (tasks.version_id) or to the backlog (null). Cloud-only table like
-- project_phases; tasks.version_id syncs with the task.
create table if not exists project_versions (
  id text primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  project_id text not null references projects (id),
  name text not null,
  delivery_date date,
  -- who set the delivery date: 'me' (João) or 'claude' (predicted from the workload, updated when he replans)
  delivery_source text not null default 'me' check (delivery_source in ('me', 'claude')),
  -- active = being worked on now: shown on the kanban board
  active boolean not null default true,
  sort int not null default 0,
  created_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_project_versions_project on project_versions (user_id, project_id);
alter table project_versions enable row level security;
drop policy if exists "own rows" on project_versions;
create policy "own rows" on project_versions for all
  using (auth.uid() = user_id) with check (auth.uid() = user_id);

alter table tasks add column if not exists version_id text;
