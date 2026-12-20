// Local backup of all TaskTracker data (every table in the public schema).
// Writes backups/tasktracker-YYYY-MM-DD.json and keeps the newest 2.
// Uses SUPABASE_ACCESS_TOKEN from .env.local (same as run-sql.mjs).
// Usage: node scripts/backup.mjs   (scheduled weekly via Windows Task Scheduler)
// The backups/ folder ignores itself (backups/.gitignore = *), so nothing in it is ever committed.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const KEEP = 2;
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(root, 'backups');
const logFile = path.join(dir, 'backup.log');

const env = Object.fromEntries(
  fs
    .readFileSync(path.join(root, '.env.local'), 'utf8')
    .split(/\r?\n/)
    .map((l) => l.match(/^([A-Z0-9_]+)=(.*)$/))
    .filter(Boolean)
    .map((m) => [m[1], m[2].trim()])
);
const token = env.SUPABASE_ACCESS_TOKEN;
const ref = env.EXPO_PUBLIC_SUPABASE_URL?.match(/https:\/\/([^.]+)\./)?.[1];

fs.mkdirSync(dir, { recursive: true });
const ignore = path.join(dir, '.gitignore');
if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, '*\n');

const log = (msg) => {
  const line = `${new Date().toISOString()} ${msg}`;
  console.log(line);
  fs.appendFileSync(logFile, line + '\n');
};

async function sql(query) {
  const res = await fetch(`https://api.supabase.com/v1/projects/${ref}/database/query`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query }),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 300)}`);
  return JSON.parse(text);
}

try {
  if (!token || !ref) throw new Error('SUPABASE_ACCESS_TOKEN or EXPO_PUBLIC_SUPABASE_URL missing from .env.local');

  const tables = (
    await sql(
      `select table_name from information_schema.tables
       where table_schema = 'public' and table_type = 'BASE TABLE' order by table_name`
    )
  ).map((r) => r.table_name);

  const data = {};
  const counts = {};
  for (const t of tables) {
    const ident = '"' + t.replace(/"/g, '""') + '"';
    const [row] = await sql(`select coalesce(json_agg(x), '[]'::json) as rows from public.${ident} x`);
    data[t] = row.rows;
    counts[t] = row.rows.length;
  }

  const stamp = new Date().toISOString().slice(0, 10);
  const file = path.join(dir, `tasktracker-${stamp}.json`);
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify({ created_at: new Date().toISOString(), project: ref, counts, tables: data }, null, 1));
  fs.renameSync(tmp, file);

  const old = fs
    .readdirSync(dir)
    .filter((f) => /^tasktracker-\d{4}-\d{2}-\d{2}\.json$/.test(f))
    .sort()
    .reverse()
    .slice(KEEP);
  for (const f of old) fs.unlinkSync(path.join(dir, f));

  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  log(`OK ${path.basename(file)}: ${tables.length} tables, ${total} rows${old.length ? `, removed ${old.length} old` : ''}`);
} catch (e) {
  log(`FAILED ${e.message}`);
  process.exitCode = 1;
}
