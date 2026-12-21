# Import from Outlook

More > 📥 Import from Outlook (app/outlook-import.tsx). Manual, on request: nothing is added until João ticks it and taps Import.
The Worker (`worker/outlookSync.mjs`, routes `/api/outlook/proposals` and `/api/outlook/import`, signed-in user only) reads his published work calendar.

- The feed URL is the Worker secret `OUTLOOK_ICS_URL` (the `calendar.ics` link). The repo is public: never put it in code, docs or PRs.
  Set it with `npx wrangler secret put OUTLOOK_ICS_URL`.
- Proposes the next 35 days: **New** meetings (each with a suggested project: same series as one imported before, else a project whose name/alias is in the title; no match = "Pick project" and unticked),
  **Changed** (moved/renamed in Outlook, tied to the meeting by `tasks.ical_uid` = feed UID + original date), **Gone from Outlook** (cancel, never delete; not offered if time was logged),
  **Days off** (whole-day Out-of-office blocks like "Férias" -> `user_settings.days_off`, tracked in `outlook_days_off`), and **Skipped** (new ones he unticked on purpose; `outlook_skipped`).
- Only title, date and times follow Outlook. Project, category, minutes follow-up etc. stay João's; a done/cancelled meeting is never reopened.
- Not meetings: all-day events, Free events, "Canceled:" occurrences. Meetings on holiday days are not proposed.
- No duplicates: a hand-entered meeting on the same day, overlapping and starting about the same time (or sharing a word), hides the Outlook one ("N already in the app").
- Try the parser without the database: `OUTLOOK_ICS_URL=... node scripts/outlook-dry-run.mjs` (or `OUTLOOK_ICS_FILE=calendar.ics`).
