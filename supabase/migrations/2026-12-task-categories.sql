-- Task categories (Dec 2026): optional type of work, e.g. 'Configuration'.
-- Used to compare estimates with logged time per category. Null = not classified yet.
alter table tasks add column if not exists category text;
