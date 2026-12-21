// Outlook calendar -> meetings, on request (the app's "Import from Outlook" screen).
// Reads João's published work calendar (an .ics feed; its URL is the Worker secret OUTLOOK_ICS_URL, never
// in code) and PROPOSES meetings; nothing is added until he ticks them and taps Import:
//   GET  /api/outlook/proposals -> new meetings (with a suggested project), changed ones, ones gone from
//                                  Outlook, whole-day holidays (days off) and the ones he skipped before
//   POST /api/outlook/import    -> adds the ticked ones, updates, cancels (never deletes), adds days off
// Only title, date and times follow Outlook. Project, category, minutes follow-up etc. stay João's.
// Needs supabase/migrations/2026-12-outlook-sync.sql (tasks.ical_uid, user_settings.outlook_*).

const WINDOW_DAYS = 35; // look this far ahead
const HOME_ZONE = 'Europe/Lisbon';
const FALLBACK_PROJECT = 'KT Internal';
const ZONES = {
  'GMT Standard Time': 'Europe/Lisbon',
  'Romance Standard Time': 'Europe/Paris',
  'W. Europe Standard Time': 'Europe/Berlin',
  'Central Europe Standard Time': 'Europe/Budapest',
  'Central European Standard Time': 'Europe/Warsaw',
  'Eastern Standard Time': 'America/New_York',
  'Pacific Standard Time': 'America/Los_Angeles',
  UTC: 'UTC',
};

// ---------- date helpers (dates are 'YYYY-MM-DD', times 'HH:MM', all wall-clock) ----------
const pad = (n) => String(n).padStart(2, '0');
const dayNum = (date) => {
  const [y, m, d] = date.split('-').map(Number);
  return Math.floor(Date.UTC(y, m - 1, d) / 86400000);
};
const dateOf = (num) => new Date(num * 86400000).toISOString().slice(0, 10);
const addDays = (date, n) => dateOf(dayNum(date) + n);
const isoWeekday = (date) => ((dayNum(date) + 3) % 7) + 1; // 1970-01-01 was a Thursday (4)
const mins = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

const fmtCache = new Map();
function zoneParts(zone, utcMs) {
  if (!fmtCache.has(zone)) {
    fmtCache.set(zone, new Intl.DateTimeFormat('en-GB', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }));
  }
  const p = Object.fromEntries(fmtCache.get(zone).formatToParts(new Date(utcMs)).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}
const zoneOffsetMs = (zone, utcMs) => {
  const { date, time } = zoneParts(zone, utcMs);
  return Date.UTC(...date.split('-').map((v, i) => (i === 1 ? Number(v) - 1 : Number(v))), Number(time.slice(0, 2)), Number(time.slice(3))) - Math.floor(utcMs / 60000) * 60000;
};
function wallToUtc(zone, date, time) {
  const [y, m, d] = date.split('-').map(Number);
  const guess = Date.UTC(y, m - 1, d, Number(time.slice(0, 2)), Number(time.slice(3)));
  let utc = guess - zoneOffsetMs(zone, guess);
  utc = guess - zoneOffsetMs(zone, utc);
  return utc;
}

// A feed date-time ({date, time, tz|'Z'|null}) as wall-clock in João's time zone.
function toHome(dt) {
  if (dt.tz === 'Z') return zoneParts(HOME_ZONE, wallToUtc('UTC', dt.date, dt.time));
  const zone = (dt.tz && ZONES[dt.tz]) || HOME_ZONE;
  if (zone === HOME_ZONE) return { date: dt.date, time: dt.time };
  return zoneParts(HOME_ZONE, wallToUtc(zone, dt.date, dt.time));
}
const utcOf = (dt) => wallToUtc(dt.tz === 'Z' ? 'UTC' : (dt.tz && ZONES[dt.tz]) || HOME_ZONE, dt.date, dt.time);

// ---------- .ics parsing ----------
function unfold(text) {
  return text.replace(/\r?\n[ \t]/g, '').split(/\r?\n/);
}
function unescapeText(v) {
  return v.replace(/\\n/gi, ' ').replace(/\\,/g, ',').replace(/\\;/g, ';').replace(/\\\\/g, '\\');
}
function parseDt(name, value) {
  const params = Object.fromEntries(name.split(';').slice(1).map((p) => p.split('=')));
  const m = value.trim().match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/);
  if (!m) return null;
  const allDay = !m[4] || params.VALUE === 'DATE';
  return { date: `${m[1]}-${m[2]}-${m[3]}`, time: allDay ? '00:00' : `${m[4]}:${m[5]}`, tz: m[7] ? 'Z' : params.TZID ?? null, allDay };
}

export function parseIcs(text) {
  const events = [];
  let cur = null;
  for (const line of unfold(text)) {
    if (line === 'BEGIN:VEVENT') cur = { exdates: [] };
    else if (line === 'END:VEVENT') {
      if (cur?.uid && cur.start) events.push(cur);
      cur = null;
    } else if (cur) {
      const i = line.indexOf(':');
      if (i < 0) continue;
      const name = line.slice(0, i);
      const value = line.slice(i + 1);
      const key = name.split(';')[0].toUpperCase();
      if (key === 'UID') cur.uid = value.trim();
      else if (key === 'SUMMARY') cur.summary = unescapeText(value).trim();
      else if (key === 'DTSTART') cur.start = parseDt(name, value);
      else if (key === 'DTEND') cur.end = parseDt(name, value);
      else if (key === 'RRULE') cur.rrule = Object.fromEntries(value.split(';').map((p) => p.split('=')));
      else if (key === 'RECURRENCE-ID') cur.recurrenceId = parseDt(name, value);
      else if (key === 'EXDATE') for (const v of value.split(',')) cur.exdates.push(parseDt(name, v));
      else if (key === 'X-MICROSOFT-CDO-BUSYSTATUS') cur.busy = value.trim().toUpperCase();
      else if (key === 'TRANSP') cur.transparent = value.trim().toUpperCase() === 'TRANSPARENT';
      else if (key === 'STATUS') cur.status = value.trim().toUpperCase();
      else if (key === 'X-MICROSOFT-CDO-ALLDAYEVENT') cur.allDayFlag = value.trim().toUpperCase() === 'TRUE';
    }
  }
  return events;
}

const DAYS = { MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6, SU: 7 };

// Every start of a repeating event up to `last` (a 'YYYY-MM-DD' date), as feed date-times.
function* occurrences(master, last) {
  const rule = master.rrule;
  const base = master.start;
  const freq = rule.FREQ;
  if (freq !== 'DAILY' && freq !== 'WEEKLY') {
    yield base; // other kinds of repeat (monthly...) are not synced beyond the first one
    return;
  }
  const interval = Math.max(1, Number(rule.INTERVAL ?? 1));
  const byday = rule.BYDAY ? rule.BYDAY.split(',').map((d) => DAYS[d.replace(/[^A-Z]/g, '')]).filter(Boolean) : [isoWeekday(base.date)];
  const wkst = DAYS[rule.WKST ?? 'MO'] ?? 1;
  const until = rule.UNTIL ? parseDt('UNTIL', rule.UNTIL) : null;
  const untilMs = until ? (until.allDay ? Date.UTC(...until.date.split('-').map((v, i) => (i === 1 ? Number(v) - 1 : Number(v))), 23, 59) : utcOf(until)) : Infinity;
  const count = rule.COUNT ? Number(rule.COUNT) : Infinity;
  const startNum = dayNum(base.date);
  const weekStartNum = (n) => n - ((((n + 3) % 7) + 1 - wkst + 7) % 7);
  let made = 0;
  for (let n = startNum; dateOf(n) <= last; n++) {
    const ok = freq === 'DAILY' ? (n - startNum) % interval === 0 : ((weekStartNum(n) - weekStartNum(startNum)) / 7) % interval === 0 && byday.includes(((n + 3) % 7) + 1);
    if (!ok) continue;
    const occ = { ...base, date: dateOf(n) };
    if (utcOf(occ) > untilMs) return;
    if (++made > count) return;
    yield occ;
  }
}

/** Whole-day "Out of office" blocks (holidays): [{label, from, to}] with `to` inclusive. */
export function awayRanges(events) {
  const out = [];
  for (const e of events) {
    if (e.busy !== 'OOF' || !(e.start.allDay || e.allDayFlag) || e.recurrenceId) continue;
    const last = e.end ? dayNum(e.end.date) - 1 : dayNum(e.start.date); // DTEND of an all-day event is the day after
    out.push({ label: e.summary || 'Out of office', from: e.start.date, to: dateOf(Math.min(last, dayNum(e.start.date) + 59)) });
  }
  return out;
}

/** The same days as a Set of 'YYYY-MM-DD'. */
export function awayDays(events) {
  const away = new Set();
  for (const r of awayRanges(events)) for (let n = dayNum(r.from); n <= dayNum(r.to); n++) away.add(dateOf(n));
  return away;
}

/**
 * Meetings wanted in the window [from, to] (both 'YYYY-MM-DD'): Map key -> {title, date, start_time, end_time}.
 * key = feed UID + the occurrence's ORIGINAL date, so a moved occurrence keeps its identity.
 */
export function wantedMeetings(events, from, to) {
  const masters = events.filter((e) => !e.recurrenceId);
  const overrides = events.filter((e) => e.recurrenceId);
  const slots = []; // {uid, origDate, ev, start, end}
  const overridden = new Set(overrides.map((o) => `${o.uid}|${toHome(o.recurrenceId).date}`));
  const lastNeeded = addDays(to, 2);

  for (const ev of masters) {
    if (!ev.rrule) {
      slots.push({ uid: ev.uid, origDate: toHome(ev.start).date, ev, start: ev.start, end: ev.end });
      continue;
    }
    const length = ev.end ? utcOf(ev.end) - utcOf(ev.start) : 0;
    const skip = new Set(ev.exdates.filter(Boolean).map((x) => toHome(x).date));
    for (const occ of occurrences(ev, lastNeeded)) {
      const origDate = toHome(occ).date;
      if (skip.has(origDate) || overridden.has(`${ev.uid}|${origDate}`)) continue;
      const endLocal = ev.end ? zoneParts(occ.tz === 'Z' ? 'UTC' : (occ.tz && ZONES[occ.tz]) || HOME_ZONE, utcOf(occ) + length) : null;
      slots.push({ uid: ev.uid, origDate, ev, start: occ, end: endLocal ? { ...endLocal, tz: occ.tz } : null });
    }
  }
  for (const o of overrides) slots.push({ uid: o.uid, origDate: toHome(o.recurrenceId).date, ev: o, start: o.start, end: o.end });

  const away = awayDays(events);

  const wanted = new Map();
  for (const s of slots) {
    const { ev } = s;
    if (ev.start.allDay || ev.allDayFlag) continue; // holidays / days off are handled in the app's own settings
    if (ev.busy === 'FREE' || ev.transparent || ev.status === 'CANCELLED') continue; // placeholders, not real meetings
    if (/^(canceled|cancelled|cancelado)\s*:/i.test(ev.summary ?? '')) continue; // Outlook marks cancelled occurrences this way
    const a = toHome(s.start);
    if (a.date < from || a.date > to || away.has(a.date)) continue;
    let b = s.end ? toHome(s.end) : { date: a.date, time: a.time };
    if (b.date !== a.date) b = { date: a.date, time: '23:59' };
    if (b.time <= a.time) b = { date: a.date, time: mins(a.time) < 23 * 60 + 29 ? `${pad(Math.floor((mins(a.time) + 30) / 60))}:${pad((mins(a.time) + 30) % 60)}` : '23:59' };
    wanted.set(`${s.uid}|${s.origDate}`, { title: (ev.summary || 'Meeting').slice(0, 200), date: a.date, start_time: a.time, end_time: b.time });
  }
  return wanted;
}

// ---------- matching against what is already in the app ----------
const norm = (s) => String(s ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The project whose name or alias appears in the title; else the fallback ("KT Internal"), or null when `strict`. */
export function pickProject(title, projects, strict = false) {
  const t = norm(title);
  let best = null;
  for (const p of projects) {
    if (p.kind === 'personal' || p.is_closed) continue;
    const names = [p.name, ...String(p.aliases ?? '').split(',')].map((n) => n.trim()).filter((n) => n.length >= 2);
    for (const n of names) {
      if (new RegExp(`(^|[^a-z0-9])${escapeRe(norm(n))}($|[^a-z0-9])`).test(t) && (!best || n.length > best.len)) best = { p, len: n.length };
    }
  }
  if (best || strict) return best?.p ?? null; // strict: no guess when nothing matches
  return projects.find((p) => p.name === FALLBACK_PROJECT) ?? projects.find((p) => p.kind === 'work' && !p.is_closed) ?? null;
}

/** Dates a hand-entered meeting really takes place in [from, to]: [{date, start_time, end_time}] */
function manualOccurrences(m, from, to) {
  if (!m.repeat_days) return m.due_date >= from && m.due_date <= to ? [{ date: m.due_date, title: m.title, start_time: m.start_time, end_time: m.end_time }] : [];
  const days = m.repeat_days.split(',').map(Number);
  const moved = new Map();
  for (const pair of (m.moved_dates ?? '').split(',')) {
    const [a, b = ''] = pair.split('>');
    if (a) moved.set(a, b);
  }
  const out = [];
  for (let n = dayNum(from) - 7; dateOf(n) <= to; n++) {
    const d = dateOf(n);
    if (d >= m.due_date && days.includes(isoWeekday(d)) && !moved.has(d)) out.push({ date: d, title: m.title, start_time: m.start_time, end_time: m.end_time });
  }
  for (const [, b] of moved) if (b) out.push({ date: b, title: m.title, start_time: m.start_time, end_time: m.end_time });
  return out.filter((o) => o.date >= from && o.date <= to);
}

const words = (t) => new Set(norm(t).split(/[^a-z0-9]+/).filter((w) => w.length >= 5).map((w) => w.slice(0, 5)));
const overlapsInTime = (a, b) => a.date === b.date && !!a.start_time && !!b.start_time && mins(a.start_time) < mins(b.end_time ?? b.start_time) + 1 && mins(b.start_time) < mins(a.end_time ?? a.start_time) + 1;

/** Is this Outlook meeting the same one João already typed in? Same day, overlapping, and either about the same start or a shared word. */
export function sameAsManual(manual, wantedMeeting) {
  if (!overlapsInTime(manual, wantedMeeting)) return false;
  if (Math.abs(mins(manual.start_time) - mins(wantedMeeting.start_time)) <= 15) return true;
  const mw = words(manual.title);
  return [...words(wantedMeeting.title)].some((w) => mw.has(w));
}

// ---------- proposals and import ----------
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

// Small Supabase REST helper (service key). Kept here on purpose: importing the connector code into this
// module broke the Worker upload (error 10021).
async function openDb(env) {
  const headers = { apikey: env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`, 'Content-Type': 'application/json' };
  async function rest(method, pathAndQuery, body) {
    const res = await fetch(`${env.SUPABASE_URL}/rest/v1/${pathAndQuery}`, {
      method,
      headers: { ...headers, Prefer: 'return=representation' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    const data = text ? JSON.parse(text) : null;
    if (!res.ok) throw new Error(`Supabase ${method} ${pathAndQuery.split('?')[0]} failed (${res.status}): ${data?.message ?? text}`);
    return data;
  }
  let cached = env.TASKTRACKER_USER_ID || null;
  async function userId() {
    if (cached) return cached;
    const res = await fetch(`${env.SUPABASE_URL}/auth/v1/admin/users`, { headers });
    const users = (await res.json()).users ?? [];
    if (users.length !== 1) throw new Error(`Expected exactly 1 TaskTracker user, found ${users.length}`);
    cached = users[0].id;
    return cached;
  }
  return { rest, userId };
}

async function loadEvents(env) {
  const res = await fetch(env.OUTLOOK_ICS_URL, { headers: { accept: 'text/calendar' } });
  if (!res.ok) throw new Error(`Outlook answered ${res.status}`);
  const events = parseIcs(await res.text());
  if (events.length === 0) throw new Error('The Outlook calendar had no events');
  return events;
}

async function buildProposals(env, db, uid, now) {
  const events = await loadEvents(env);
  const today = zoneParts(HOME_ZONE, now.getTime()).date;
  const to = addDays(today, WINDOW_DAYS);
  const wanted = wantedMeetings(events, today, to);
  const [synced, manual, projects, [settings]] = await Promise.all([
    db.rest('GET', `tasks?user_id=eq.${uid}&task_type=eq.meeting&ical_uid=not.is.null&due_date=gte.${addDays(today, -60)}&select=*`),
    db.rest('GET', `tasks?user_id=eq.${uid}&task_type=eq.meeting&ical_uid=is.null&status=neq.cancelled&select=id,title,due_date,start_time,end_time,repeat_days,moved_dates`),
    db.rest('GET', `projects?user_id=eq.${uid}&select=id,name,aliases,kind,is_closed,color&order=name`),
    db.rest('GET', `user_settings?user_id=eq.${uid}&select=days_off,outlook_skipped`),
  ]);
  const byKey = new Map(synced.map((r) => [r.ical_uid, r]));
  const skipped = new Set(settings?.outlook_skipped ?? []);
  const manualSlots = manual.flatMap((m) => manualOccurrences(m, today, to));
  const items = [];
  let alreadyEntered = 0;

  for (const [key, w] of wanted) {
    const row = byKey.get(key);
    if (row) {
      if (row.status === 'cancelled' || row.status === 'done') continue;
      if (row.title !== w.title || row.due_date !== w.date || row.start_time !== w.start_time || row.end_time !== w.end_time) {
        items.push({ kind: 'changed', key, task_id: row.id, project_id: row.project_id, ...w, old: { title: row.title, date: row.due_date, start_time: row.start_time, end_time: row.end_time } });
      }
      continue;
    }
    if (manualSlots.some((m) => sameAsManual(m, { date: w.date, start_time: w.start_time, end_time: w.end_time, title: w.title }))) {
      alreadyEntered++; // typed in by hand already
      continue;
    }
    const series = key.slice(0, key.lastIndexOf('|'));
    const sibling = synced.filter((r) => r.ical_uid.startsWith(`${series}|`)).sort((a, b) => (b.due_date > a.due_date ? 1 : -1))[0];
    const guess = sibling ? projects.find((p) => p.id === sibling.project_id) : pickProject(w.title, projects, true);
    items.push({ kind: skipped.has(key) ? 'skipped' : 'new', key, ...w, project_id: guess?.id ?? null, matched: !!guess });
  }
  const gone = synced
    .filter((r) => r.due_date >= today && r.due_date <= to && r.status === 'not_started' && !(r.total_time_seconds > 0) && !wanted.has(r.ical_uid))
    .map((r) => ({ task_id: r.id, title: r.title, date: r.due_date, start_time: r.start_time, end_time: r.end_time, project_id: r.project_id }));

  const have = new Set(settings?.days_off ?? []);
  const daysOff = [];
  for (const r of awayRanges(events)) {
    const dates = [];
    for (let n = Math.max(dayNum(r.from), dayNum(today)); n <= Math.min(dayNum(r.to), dayNum(to)); n++) {
      const d = dateOf(n);
      if (isoWeekday(d) <= 5 && !have.has(d)) dates.push(d);
    }
    if (dates.length) daysOff.push({ label: r.label, from: r.from, to: r.to, dates });
  }
  items.sort((a, b) => (a.date + a.start_time).localeCompare(b.date + b.start_time));
  return {
    today,
    to,
    alreadyEntered,
    projects: projects.filter((p) => p.kind !== 'personal' && !p.is_closed).map((p) => ({ id: p.id, name: p.name, color: p.color })),
    items,
    gone,
    daysOff,
  };
}

async function applyImport(db, uid, body) {
  const projects = await db.rest('GET', `projects?user_id=eq.${uid}&select=id`);
  const projectIds = new Set(projects.map((p) => p.id));
  const existing = await db.rest('GET', 'tasks?user_id=eq.' + uid + '&task_type=eq.meeting&ical_uid=not.is.null&select=id,ical_uid,status');
  const known = new Map(existing.map((r) => [r.ical_uid, r]));
  const knownIds = new Set(existing.map((r) => r.id));
  const nowIso = () => new Date().toISOString();
  const result = { created: 0, updated: 0, cancelled: 0, daysOff: 0, skipped: 0 };
  const okTimes = (m) => DATE_RE.test(m.date ?? '') && TIME_RE.test(m.start_time ?? '') && TIME_RE.test(m.end_time ?? '') && m.end_time > m.start_time;

  for (const m of body.create ?? []) {
    if (!okTimes(m) || !projectIds.has(m.project_id) || !m.key || known.has(m.key)) continue;
    const t = nowIso();
    await db.rest('POST', 'tasks', {
      id: crypto.randomUUID(), user_id: uid, title: String(m.title ?? 'Meeting').slice(0, 200), project_id: m.project_id, due_date: m.date,
      status: 'not_started', created_at: t, updated_at: t, total_time_seconds: 0, task_type: 'meeting', start_time: m.start_time, end_time: m.end_time,
      created_by: 'outlook', ical_uid: m.key,
    });
    result.created++;
  }
  for (const m of body.update ?? []) {
    if (!okTimes(m) || !knownIds.has(m.task_id)) continue;
    await db.rest('PATCH', `tasks?id=eq.${encodeURIComponent(m.task_id)}&user_id=eq.${uid}`, { title: String(m.title ?? 'Meeting').slice(0, 200), due_date: m.date, start_time: m.start_time, end_time: m.end_time, updated_at: nowIso() });
    result.updated++;
  }
  for (const id of body.cancel ?? []) {
    if (!knownIds.has(id)) continue;
    await db.rest('PATCH', `tasks?id=eq.${encodeURIComponent(id)}&user_id=eq.${uid}`, { status: 'cancelled', updated_at: nowIso() });
    result.cancelled++;
  }

  const [settings] = await db.rest('GET', `user_settings?user_id=eq.${uid}&select=days_off,outlook_days_off,outlook_skipped`);
  if (settings) {
    const daysOff = new Set(settings.days_off ?? []);
    const fromOutlook = new Set(settings.outlook_days_off ?? []);
    for (const d of body.daysOff ?? []) if (DATE_RE.test(d) && !daysOff.has(d)) { daysOff.add(d); fromOutlook.add(d); result.daysOff++; }
    const skipped = new Set(settings.outlook_skipped ?? []);
    for (const k of body.skip ?? []) if (typeof k === 'string' && k.length < 400) { skipped.add(k); result.skipped++; }
    for (const m of body.create ?? []) skipped.delete(m.key); // imported after all
    await db.rest('PATCH', `user_settings?user_id=eq.${uid}`, {
      days_off: [...daysOff].sort(), outlook_days_off: [...fromOutlook].sort(), outlook_skipped: [...skipped].sort().slice(-500), updated_at: nowIso(),
    });
  }
  return result;
}

/** Only João may call these: the app sends his sign-in token, checked against Supabase. */
async function signedInUserId(request, env) {
  const auth = request.headers.get('authorization') ?? '';
  if (!/^Bearer\s+\S+/.test(auth)) return null;
  const res = await fetch(`${env.SUPABASE_URL}/auth/v1/user`, { headers: { apikey: env.SUPABASE_ANON_KEY, authorization: auth } });
  if (!res.ok) return null;
  return (await res.json())?.id ?? null;
}

export async function handleOutlookApi(request, env, now = new Date()) {
  const path = new URL(request.url).pathname;
  try {
    if (!env.OUTLOOK_ICS_URL) return json({ error: 'not_configured' }, 503);
    const caller = await signedInUserId(request, env);
    const db = await openDb(env);
    const uid = await db.userId();
    if (!caller || caller !== uid) return json({ error: 'sign_in' }, 401);
    if (path === '/api/outlook/proposals' && request.method === 'GET') return json(await buildProposals(env, db, uid, now));
    if (path === '/api/outlook/import' && request.method === 'POST') return json(await applyImport(db, uid, await request.json()));
    return json({ error: 'not_found' }, 404);
  } catch (err) {
    console.error('outlook api failed:', err.message);
    return json({ error: 'failed', message: String(err.message).slice(0, 200) }, 502);
  }
}
