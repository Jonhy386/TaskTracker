-- Data cleanup (15 Dec 2026), asked by João:
-- 1. Delete the 3 cancelled duplicate "Deliver planning for the next 2 weeks"
--    tasks (the weekly repeating one, cba09a08…, stays). No time was logged on them.
-- 2. Remove plan items whose task is cancelled or no longer exists from every
--    saved week plan (days and overflow).
delete from tasks
where id in (
  '47f17763-12ab-48db-98ea-5c5f1046f5ce',
  '3be728aa-7d83-40e6-9bfd-38a2a4022429',
  '16465756-b284-4862-aa3a-7ec59e713b4b'
) and status = 'cancelled';

update week_plans w
set days = (
      select coalesce(jsonb_agg(
        jsonb_set(d, '{items}', coalesce((
          select jsonb_agg(i order by n)
          from jsonb_array_elements(d->'items') with ordinality as y(i, n)
          where exists (select 1 from tasks t where t.id = i->>'task_id' and t.status <> 'cancelled')
        ), '[]'::jsonb))
        order by ord), '[]'::jsonb)
      from jsonb_array_elements(w.days) with ordinality as x(d, ord)
    ),
    overflow = coalesce((
      select jsonb_agg(i order by n)
      from jsonb_array_elements(coalesce(w.overflow, '[]'::jsonb)) with ordinality as y(i, n)
      where exists (select 1 from tasks t where t.id = i->>'task_id' and t.status <> 'cancelled')
    ), '[]'::jsonb),
    updated_at = now()
where exists (
  select 1
  from jsonb_array_elements(w.days) d, jsonb_array_elements(d->'items') i
  left join tasks t on t.id = i->>'task_id'
  where t.id is null or t.status = 'cancelled'
) or exists (
  select 1
  from jsonb_array_elements(coalesce(w.overflow, '[]'::jsonb)) i
  left join tasks t on t.id = i->>'task_id'
  where t.id is null or t.status = 'cancelled'
);
