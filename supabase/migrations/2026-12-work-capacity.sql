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
