-- Plan my week quick wins + idea tags + category list (Dec 2026).

-- Daily buffer: minutes kept free each work day for unplanned work.
-- The auto planner won't fill them; planning by hand still can.
alter table user_settings add column if not exists daily_buffer_minutes int not null default 30;

-- Ideas: effort tag and priority order (1 = do first; null = not ranked yet).
alter table ideas add column if not exists effort text;
alter table ideas drop constraint if exists ideas_effort_check;
alter table ideas add constraint ideas_effort_check check (effort is null or effort in ('quick_win', 'long_view'));
alter table ideas add column if not exists priority int;

-- Task categories as their own list (tasks.category holds one of these names).
-- Seeded with the default categories plus every category already used on a task.
alter table user_settings add column if not exists categories text[];
insert into user_settings (user_id) select id from auth.users on conflict do nothing;
update user_settings s
set categories = (
  select array_agg(name order by ord, name)
  from (
    select distinct on (lower(name)) name, ord
    from (
      select d.name, d.ord
      from unnest(array['Configuration', 'Specification', 'Development', 'Testing', 'Support', 'Meeting prep', 'Minutes'])
        with ordinality as d(name, ord)
      union all
      select trim(t.category), 100
      from tasks t
      where t.user_id = s.user_id and t.category is not null and trim(t.category) <> ''
    ) all_names
    order by lower(name), ord
  ) uniq
)
where s.categories is null;
