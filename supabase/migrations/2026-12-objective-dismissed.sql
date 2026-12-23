-- Recover earlier objectives (Dec 2026): when planning future weeks, objectives from earlier
-- weeks that were not achieved are offered again. dismissed_at marks one as handled (carried
-- to a later week, or dropped) so it stops being offered. The original row keeps its status
-- and reason, so that week's plan email is unchanged.
alter table weekly_objectives add column if not exists dismissed_at timestamptz;
