-- Days already copied to the company time system (Dec 2026).
-- One row per registered day; no row = still pending.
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
