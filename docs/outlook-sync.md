# Outlook calendar sync

Every 5 minutes the Worker (`scheduled` in `worker/index.js`) reads João's published work calendar and keeps his
meetings in step with it (`worker/outlookSync.mjs`).

- The feed URL is the Worker secret `OUTLOOK_ICS_URL` (the `calendar.ics` link). The repo is public: never put it in code, docs or PRs.
  Set it with `npx wrangler secret put OUTLOOK_ICS_URL`.
- Looks 35 days ahead. New Outlook meeting -> new meeting (`created_by = 'outlook'`, `tasks.ical_uid` = feed UID + original date).
  Moved/renamed -> updated. Removed or cancelled in Outlook -> cancelled here (never deleted; not if time was logged, and never more than 15 at once).
- Only title, date and times follow Outlook. Project, minutes follow-up, prep etc. stay João's. A closed (done/cancelled) meeting is never reopened.
- Project: same series as an earlier one -> its project; else a project whose name/alias appears in the title; else KT Internal.
- Not synced: all-day events, Free events, cancelled ("Canceled:") occurrences, and meetings on days marked Out of office all day.
- No duplicates: if a hand-entered meeting is on the same day, overlapping and starting about the same time (or sharing a word), the Outlook one is skipped.
- Try it without the database: `OUTLOOK_ICS_URL=... node scripts/outlook-dry-run.mjs` (or `OUTLOOK_ICS_FILE=calendar.ics`).
