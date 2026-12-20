-- Slipped tasks in the Friday review (Dec 2026): what João decided for each
-- task that was in the week's frozen plan but didn't get done. Kept on the
-- week's baseline row: { task_id: { kind, hours?, waiting_on?, at } } with kind
-- next_week / estimate / waiting / drop. The freeze trigger only writes days,
-- overflow and frozen_at, so it never clears this.
alter table week_plan_baselines add column if not exists slip_decisions jsonb not null default '{}';
