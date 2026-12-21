-- Automatic "Project management" phase (Dec 2026): every managed project has a
-- top-level phase of that name, weight 0 (never counts toward project %).
-- Created by a trigger when a project becomes managed (app, connector, anywhere),
-- and backfilled below. Idempotent: never duplicates (name, top-level, case-insensitive).
create or replace function ensure_pm_phase(p_project_id text) returns void
language plpgsql as $$
declare
  pr record;
  fri date := (date_trunc('week', (now() at time zone 'Europe/Lisbon')::date) + interval '4 days')::date;
begin
  select id, user_id, managed into pr from projects where id = p_project_id;
  if pr.id is null or not pr.managed then return; end if;
  if exists (
    select 1 from project_phases
    where project_id = pr.id and parent_id is null and lower(trim(name)) = 'project management'
  ) then return; end if;
  insert into project_phases (id, user_id, project_id, name, target_date, done, weight, sort, created_by)
  values (gen_random_uuid()::text, pr.user_id, pr.id, 'Project management', fri, false, 0, 0, 'auto');
end $$;

create or replace function trg_ensure_pm_phase() returns trigger
language plpgsql as $$
begin
  if new.managed then perform ensure_pm_phase(new.id); end if;
  return new;
end $$;

drop trigger if exists ensure_pm_phase_trg on projects;
create constraint trigger ensure_pm_phase_trg
  after insert or update of managed on projects
  deferrable initially deferred
  for each row execute function trg_ensure_pm_phase();

-- Backfill
select ensure_pm_phase(id) from projects where managed;
