-- Task dependencies (Dec 2026).
-- tasks.waits_for: ids of the tasks this one waits for (comma-separated, same
-- project), set in Project plans by linking two tasks of a phase. While any of
-- them is still open the task is locked: kept out of Today and Plan my week.
alter table tasks add column if not exists waits_for text;
