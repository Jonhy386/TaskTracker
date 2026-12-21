-- Widget follows Today (Dec 2026 consistency review): a task waiting on someone
-- (waiting_on) or waiting for another open task (waits_for, Project plans) is
-- never shown as "next" or in today's list.
-- widget_now(): same as 2026-12-others-tasks.sql plus those two filters.
create or replace function widget_now()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  uid constant uuid := '7df04e4b-f740-42d7-ae46-5948df4e42cd';
  tz constant text := 'Europe/Lisbon';
  local_now timestamp := now() at time zone tz;
  today date := local_now::date;
  hhmm text := to_char(local_now, 'HH24:MI');
  monday date := today - (extract(isodow from today)::int - 1);
  running jsonb;
  running_task text;
  soon jsonb;
  later jsonb;
  planned jsonb;
  due jsonb;
  today_list jsonb;
begin
  select jsonb_build_object(
           'id', s.task_id,
           'task', t.title,
           'project', p.name,
           'color', p.color,
           'started_at', s.start_time,
           'estimate_minutes', round(coalesce(t.revised_estimate_hours, t.estimate_hours) * 60)),
         s.task_id
    into running, running_task
    from time_sessions s
    join projects p on p.id = s.project_id
    left join tasks t on t.id = s.task_id
   where s.user_id = uid and s.end_time is null
   order by s.start_time desc
   limit 1;

  -- Meetings still to start today, in time order.
  with m as (
    select t.id, t.title, p.name as project, p.color, t.start_time, t.end_time
      from tasks t join projects p on p.id = t.project_id
     where t.user_id = uid
       and t.task_type = 'meeting'
       and p.kind <> 'personal'
       and t.status not in ('done', 'cancelled')
       and t.start_time > hhmm
       and (
         (t.repeat_days is null and t.due_date = today)
         or (t.repeat_days is not null
             and coalesce(t.done_dates, '') not like '%' || today::text || '%'
             and (
               -- usual weekday, unless this week's meeting was moved or skipped
               (extract(isodow from today)::text = any (string_to_array(t.repeat_days, ','))
                and t.due_date <= today
                and coalesce(t.moved_dates, '') not like '%' || today::text || '>%')
               -- or this week's meeting was moved to today
               or coalesce(t.moved_dates, '') like '%>' || today::text || '%'))
       )
  )
  select
    (select jsonb_build_object('kind', 'meeting', 'id', id, 'title', title, 'project', project, 'color', color, 'at', start_time, 'until', end_time)
       from m where start_time <= to_char(local_now + interval '60 minutes', 'HH24:MI') order by start_time limit 1),
    (select jsonb_build_object('kind', 'meeting', 'id', id, 'title', title, 'project', project, 'color', color, 'at', start_time, 'until', end_time)
       from m order by start_time limit 1)
    into soon, later;

  -- First open task in today's saved plan (Plan my week).
  select jsonb_build_object('kind', 'task', 'id', t.id, 'title', t.title, 'project', p.name, 'color', p.color, 'at', null, 'estimate_minutes', round(coalesce(t.revised_estimate_hours, t.estimate_hours) * 60), 'left_minutes', greatest(0, round(coalesce(t.revised_estimate_hours, t.estimate_hours) * 60 - coalesce(t.total_time_seconds, 0) / 60.0)))
    into planned
    from week_plans w,
         jsonb_array_elements(w.days) with ordinality d(day, dn),
         jsonb_array_elements(d.day -> 'items') with ordinality i(item, n)
    join tasks t on t.id = i.item ->> 'task_id'
    join projects p on p.id = t.project_id
   where w.user_id = uid and w.week_start = monday
     and d.day ->> 'date' = today::text
     and coalesce((i.item ->> 'meeting')::boolean, false) = false
     and t.task_type <> 'meeting'
     and t.status not in ('done', 'cancelled')
     and coalesce(trim(t.assignee), '') = ''
     -- waiting on someone, or waits for a task that isn't done yet: not "next" (same as Today)
     and coalesce(trim(t.waiting_on), '') = ''
     and not exists (select 1 from tasks w4 where t.waits_for is not null and w4.status in ('not_started', 'in_progress')
                      and (',' || t.waits_for || ',') like ('%,' || w4.id || ',%'))
     and t.id is distinct from running_task
     and (i.item ->> 'occurrence' is null
          or coalesce(t.done_dates, '') not like '%' || (i.item ->> 'occurrence') || '%')
   order by n
   limit 1;

  -- Fallback: the open task due soonest.
  select jsonb_build_object('kind', 'task', 'id', t.id, 'title', t.title, 'project', p.name, 'color', p.color, 'at', null, 'estimate_minutes', round(coalesce(t.revised_estimate_hours, t.estimate_hours) * 60), 'left_minutes', greatest(0, round(coalesce(t.revised_estimate_hours, t.estimate_hours) * 60 - coalesce(t.total_time_seconds, 0) / 60.0)), 'due', t.due_date)
    into due
    from tasks t join projects p on p.id = t.project_id
   where t.user_id = uid and t.task_type <> 'meeting'
     and p.kind <> 'personal'
     and t.status not in ('done', 'cancelled')
     and t.repeat_days is null
     and coalesce(trim(t.assignee), '') = ''
     -- waiting on someone, or waits for a task that isn't done yet: not "next" (same as Today)
     and coalesce(trim(t.waiting_on), '') = ''
     and not exists (select 1 from tasks w4 where t.waits_for is not null and w4.status in ('not_started', 'in_progress')
                      and (',' || t.waits_for || ',') like ('%,' || w4.id || ',%'))
     and t.id is distinct from running_task
   order by t.due_date nulls last, t.created_at
   limit 1;

  -- Today's saved plan, in order (meetings sorted by time), for the larger widget sizes.
  select coalesce(jsonb_agg(x order by x ->> 'sort'), '[]'::jsonb)
    into today_list
    from (
      select jsonb_build_object(
               'id', t.id, 'title', t.title, 'project', p.name, 'color', p.color,
               'at', case when t.task_type = 'meeting' then t.start_time end,
               'done', t.status = 'done'
                       or (i.item ->> 'occurrence' is not null and coalesce(t.done_dates, '') like '%' || (i.item ->> 'occurrence') || '%')
                       or (t.task_type = 'meeting' and t.repeat_days is not null and coalesce(t.done_dates, '') like '%' || today::text || '%'),
               'sort', case when t.task_type = 'meeting' then '0' || t.start_time else '1' || lpad(n::text, 3, '0') end) as x
        from week_plans w,
             jsonb_array_elements(w.days) d(day),
             jsonb_array_elements(d.day -> 'items') with ordinality i(item, n)
        join tasks t on t.id = i.item ->> 'task_id'
        join projects p on p.id = t.project_id
       where w.user_id = uid and w.week_start = monday
         and d.day ->> 'date' = today::text
         and p.kind <> 'personal'
         and t.status <> 'cancelled'
         -- tasks waiting on someone or on another open task stay off (same as Today)
         and (t.task_type = 'meeting' or (coalesce(trim(t.waiting_on), '') = '' and not exists (select 1 from tasks w4 where t.waits_for is not null and w4.status in ('not_started', 'in_progress')
                      and (',' || t.waits_for || ',') like ('%,' || w4.id || ',%'))))
         -- a repeating meeting moved away from today (one week only) isn't on today
         and not (t.task_type = 'meeting' and t.repeat_days is not null
                  and coalesce(t.moved_dates, '') like '%' || today::text || '>%'
                  and coalesce(t.moved_dates, '') not like '%>' || today::text || '%')
      union all
      -- a repeating meeting moved to today after the plan was saved
      select jsonb_build_object(
               'id', t.id, 'title', t.title, 'project', p.name, 'color', p.color,
               'at', t.start_time,
               'done', coalesce(t.done_dates, '') like '%' || today::text || '%',
               'sort', '0' || t.start_time) as x
        from tasks t join projects p on p.id = t.project_id
       where t.user_id = uid and t.task_type = 'meeting' and t.repeat_days is not null
         and p.kind <> 'personal'
         and t.status not in ('done', 'cancelled')
         and coalesce(t.moved_dates, '') like '%>' || today::text || '%'
         and not exists (
           select 1 from week_plans w2,
                         jsonb_array_elements(w2.days) d2(day),
                         jsonb_array_elements(d2.day -> 'items') i2(item)
            where w2.user_id = uid and w2.week_start = monday
              and d2.day ->> 'date' = today::text
              and i2.item ->> 'task_id' = t.id)
       limit 12
    ) q;

  return jsonb_build_object(
    'now', now(),
    'today', today_list,
    'running', running,
    'next', coalesce(soon, planned, later, due)
  );
end;
$$;

revoke all on function widget_now() from public;
grant execute on function widget_now() to anon, authenticated;
