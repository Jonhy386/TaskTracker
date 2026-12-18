-- Friday review colours (Dec 2026): objectives are green (achieved), yellow
-- (in_progress: under way, with a reason) or red (blocked: not started,
-- something blocks it). Replaces achieved / not_achieved.
alter table weekly_objectives drop constraint if exists weekly_objectives_status_check;
update weekly_objectives set status = 'in_progress' where status = 'not_achieved';
alter table weekly_objectives add constraint weekly_objectives_status_check
  check (status is null or status in ('achieved', 'in_progress', 'blocked'));
