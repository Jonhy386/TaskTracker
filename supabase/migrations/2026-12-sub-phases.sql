-- Phases inside phases (Dec 2026): a phase can belong to another phase, to any
-- depth (e.g. Track and trace audit > Design > Spec of feature X). Weight,
-- client % and my % are only used on top-level phases (parent_id null).
alter table project_phases add column if not exists parent_id text;
create index if not exists idx_project_phases_parent on project_phases (parent_id);
