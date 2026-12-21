// Shows what the Outlook sync would create, without touching the database.
// Usage: OUTLOOK_ICS_URL="<feed url>" node scripts/outlook-dry-run.mjs [YYYY-MM-DD]
//    or: OUTLOOK_ICS_FILE=calendar.ics node scripts/outlook-dry-run.mjs [YYYY-MM-DD]
import fs from 'node:fs';
import { parseIcs, wantedMeetings } from '../worker/outlookSync.mjs';

const url = process.env.OUTLOOK_ICS_URL;
const file = process.env.OUTLOOK_ICS_FILE;
if (!url && !file) {
  console.error('Set OUTLOOK_ICS_URL (or OUTLOOK_ICS_FILE) first (the calendar.ics link). Never commit it.');
  process.exit(1);
}
const from = process.argv[2] ?? new Date().toISOString().slice(0, 10);
const to = new Date(Date.parse(from) + 35 * 86400000).toISOString().slice(0, 10);
const events = parseIcs(file ? fs.readFileSync(file, 'utf8') : await (await fetch(url)).text());
const rows = [...wantedMeetings(events, from, to).values()].sort((a, b) => (a.date + a.start_time).localeCompare(b.date + b.start_time));
for (const r of rows) console.log(r.date, r.start_time, r.end_time, r.title);
console.log(`${rows.length} meetings from ${from} to ${to} (${events.length} events in the feed)`);
