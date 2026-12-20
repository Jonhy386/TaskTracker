-- Phase progress (Dec 2026): how much of the project each phase is worth and
-- how far along it is, always typed in by João (never computed from tasks).
-- weight     = % of the whole project this phase is worth (null = share what's left evenly)
-- client_pct = % done as the client sees it (the one that gets paid)
-- my_pct     = % done in João's own view as project manager
alter table project_phases add column if not exists weight numeric;
alter table project_phases add column if not exists client_pct numeric;
alter table project_phases add column if not exists my_pct numeric;
