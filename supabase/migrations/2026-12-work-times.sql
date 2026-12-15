-- Work-day times (Dec 2026): when the day starts and the lunch break.
alter table user_settings add column if not exists day_start text default '09:00';
alter table user_settings add column if not exists lunch_start text default '13:00';
alter table user_settings add column if not exists lunch_end text default '14:00';
