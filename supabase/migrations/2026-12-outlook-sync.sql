-- Outlook calendar sync (Dec 2026): meetings created from João's published work calendar.
-- ical_uid = feed UID + '|' + the occurrence's original date, so a moved occurrence stays the same meeting.
alter table tasks add column if not exists ical_uid text;
create index if not exists tasks_ical_uid_idx on tasks (user_id, ical_uid) where ical_uid is not null;
-- Which days off came from Outlook holiday blocks (so one removed in Outlook is taken off again).
alter table user_settings add column if not exists outlook_days_off date[] not null default '{}';
-- Outlook meetings João chose to skip (feed key = UID + original date), so they are not proposed again.
alter table user_settings add column if not exists outlook_skipped text[] not null default '{}';
