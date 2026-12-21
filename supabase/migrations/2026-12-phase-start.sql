-- Real start week per phase (Dec 2026), for the Gantt. Null = guessed (week after the
-- previous phase ends). AQS phases start 01/12/2026.
alter table project_phases add column if not exists start_date date;
update project_phases set start_date = '2026-12-01'
  where start_date is null and project_id in (select id from projects where name = 'AQS' or aliases ilike '%aquinos%');
