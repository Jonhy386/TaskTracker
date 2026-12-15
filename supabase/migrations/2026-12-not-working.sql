-- Untracked gaps (Dec 2026): stretches of working hours marked "Not working",
-- so they stop showing as untracked in the time report.
create table if not exists not_working (
  id text primary key,
  user_id uuid not null references auth.users (id) on delete cascade default auth.uid(),
  start_time timestamptz not null,
  end_time timestamptz not null,
  created_at timestamptz not null default now()
);
alter table not_working enable row level security;
drop policy if exists "own rows" on not_working;
create policy "own rows" on not_working for all
  using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- New default lunch break 12:30-13:30 (existing users keep theirs).
alter table user_settings alter column lunch_start set default '12:30';
alter table user_settings alter column lunch_end set default '13:30';
