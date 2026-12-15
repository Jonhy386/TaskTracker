-- Task scheduling (Dec 2026)
alter table tasks add column if not exists start_date date;   -- optional "not before" date
alter table tasks add column if not exists lead_days int;     -- repeating tasks: can start N days before the due weekday (null = any day that week)
alter table tasks add column if not exists done_dates text;   -- repeating tasks: occurrences done, 'YYYY-MM-DD,YYYY-MM-DD'
