-- Paused timers (Dec 2026)
-- A finished session with paused = true is work waiting to be resumed.
-- Starting another timer pauses the running one; stopping resumes the most
-- recently paused (ordered by end_time). Resuming clears the flag and opens
-- a new session for the same task or project.
alter table time_sessions add column if not exists paused boolean not null default false;
