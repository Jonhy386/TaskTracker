-- Moving a task to another project also moves its logged time (Dec 2026).
-- The app does this itself; the trigger covers changes made through the
-- Claude connector (update_task), so weekly per-project totals stay right.
create or replace function move_task_sessions_with_project()
returns trigger language plpgsql as $$
begin
  if new.project_id is distinct from old.project_id then
    update time_sessions set project_id = new.project_id
    where task_id = new.id and project_id is distinct from new.project_id;
  end if;
  return new;
end $$;

drop trigger if exists tasks_move_sessions on tasks;
create trigger tasks_move_sessions
  after update of project_id on tasks
  for each row execute function move_task_sessions_with_project();
