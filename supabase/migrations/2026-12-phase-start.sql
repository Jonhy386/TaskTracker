-- Real start week per phase (Dec 2026). Stores the Monday of the start week;
-- the end stays target_date (Friday of its week). Null = the Gantt guesses.
alter table project_phases add column if not exists start_date date;

-- AQS: every phase and sub-phase starts the week of 01/12/2026 (Monday 30/11).
update project_phases set start_date = '2026-11-30' where project_id = 'aqs';
