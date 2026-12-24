-- 'In tests' state for the versions board (Dec 2026): made, being checked on João's PC.
-- A flag, not a new status: status stays 'in_progress', so every work screen, planner,
-- widget_now and report still sees an open, in-progress task. Only meaningful while
-- status = 'in_progress'; the connector only sets it on personal-project tasks.
alter table tasks add column if not exists in_tests boolean not null default false;
