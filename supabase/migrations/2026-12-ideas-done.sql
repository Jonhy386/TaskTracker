-- Ideas: mark as done (built) instead of deleting (Dec 2026).
-- done_at null = still open. Done ideas are hidden from the Ideas list by default.
alter table ideas add column if not exists done_at timestamptz;
