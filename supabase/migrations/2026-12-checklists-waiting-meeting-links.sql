-- Checklists, waiting-on, and meeting follow-ups (Dec 2026). Additive only.

-- Checklist inside a task: JSON array [{"text": "...", "done": false}].
alter table tasks add column if not exists checklist text;

-- Waiting on someone else: who, and by when it should arrive (chase after that date).
alter table tasks add column if not exists waiting_on text;
alter table tasks add column if not exists waiting_until date;

-- Meetings: minutes after (null = project default) and preparation hours (null/0 = none).
alter table tasks add column if not exists needs_minutes boolean;
alter table tasks add column if not exists prep_hours numeric;

-- Follow-up tasks created from a meeting: which meeting, and 'minutes' or 'prep'.
alter table tasks add column if not exists linked_meeting_id text;
alter table tasks add column if not exists link_kind text;

-- Project default: do this project's meetings need minutes afterwards?
alter table projects add column if not exists needs_minutes boolean not null default false;
