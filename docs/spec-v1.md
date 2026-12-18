# Spec: TaskTracker v1, good enough to use daily

## Why João doesn't use it today (Dec 2026)
1. It's phone-only, and at work he doesn't want to be on his phone.
2. It can't help him plan his week.
3. It's too basic: no reporting or dashboard.
4. The bottom tab bar overlaps the bottom edge of the iPhone screen.
5. Habit, which the fixes above should solve.

## Goal
João plans each week and tracks his work in TaskTracker, from both his PC and his iPhone.

## In scope (built in this order)
1. **Bottom bar fix.** Done when the tab bar sits fully above the iPhone home indicator in the Home Screen app.
2. **Desktop app.** Installable from Edge/Chrome on Windows and usable at desktop width. Done when it opens in its own window and the layout doesn't look stretched.
3. **Estimates.** Each task has an optional estimate in hours. Done when it can be set on new/edit task and is shown in lists.
4. **Weekly capacity.** Settings for available hours per week, split into **work** and **personal**. Each project is marked as work or personal.
5. **Plan my week.** Shows the week's tasks (due this week, overdue, or picked for the week), their estimated hours against capacity (work and personal), and whether the week is over or under. Done when João can see at a glance whether the week fits.
6. **Dashboard.** Shows open tasks by project, hours logged this week against the weekly target (work and personal), and overdue tasks.

## Out of scope v1
- A native Windows app (the installable PWA covers it).
- Calendar integration.
- Drag-and-drop day scheduling.

## Status (15 Dec 2026)
All six v1 items are built and live, plus: meetings as a task type (fixed slot, weekly repeat, On/Off in the plan, one-tap log), a Start timer on Today, a Dashboard tab (work only, 6 weeks / 6 work days chart), Settings split into Schedule / Projects / General, and screens that refresh after sync.

**Next:** João uses it for a week, and his feedback drives v1.1. Desktop layout shipped 15 Dec 2026 (window ≥ 1000px wide: sidebar with all screens + running timer, Tasks list and detail side by side, two-column Today, Dashboard grid, Ideas grid, shortcuts N / Q / 1-4 / arrow keys), then reworked the same day after his feedback: auto-zoom on big screens; Today and Tasks get their own desktop components (components/desktop/: one working list with ✓ / ▶ on every row, inline add, side detail; Tasks = filters rail | grouped list | detail); Plan my week = day columns with drag across days; Calendar opens on a full-width week; Log Time in two columns. Pause and switch timers (15 Dec 2026): ⏸ pauses the running timer; starting another task (▶, or ⇄ on the phone) pauses the current one onto a stack; Stop resumes the most recently paused one; a Paused list offers Resume, ✕ and Stop all (time_sessions.paused column). Waiting on João's feedback. Workspace folder rename is pending (do it at the end of a session, then fix the paths in `.mcp.json` and the `daily-email-tasks` scheduled task).

## v1.1 (17 Dec 2026), from João's ideas
- **Simpler Today (phone):** Now card + one "Up next" list (meetings, planned, due today) with ▶ to start; no stats or ideas. Ideas also left the desktop Today.
- **Personal projects have no due dates** (meetings, repeating tasks and meeting follow-ups still do). Enforced in the app and the connector; existing personal due dates were left as they were and can be cleared in Edit.
- **Checklists in tasks** (tasks.checklist, JSON): tick / add / ✕ on the task screen, "☑ 2/5" in lists. Connector: checklist on create/update_task, plus `edit_checklist`.
- **Waiting on someone** (tasks.waiting_on + waiting_until): set in Edit; "✓ It arrived" clears it. Waiting tasks aren't planned. Tasks tab has a "⏳ Waiting" filter; Today shows "Time to chase" once the date arrives.
- **Meeting follow-ups** (lib/meetingLinks.ts): project default "📝 Minutes" in Settings › Projects, overridable per meeting; "Send minutes" task (~20 min per meeting hour, min 15) on the meeting's day. Per-meeting "Preparation (hours)" creates a "Prepare" task due on the meeting's day (its due date can be moved earlier). Linked by id `<meeting>:minutes|prep`; reconciled on every sync, so meetings made by Claude get them too. Past one-off meetings never get them.
- **Connector:** `update_idea` (title, body, project). No delete, by design.

**Not done:** push notification when a waiting date passes (today it's a visual flag only); planner doesn't place minutes at an exact time "right after" the meeting, only on its day.
