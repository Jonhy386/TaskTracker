// Runs SQL against the TaskTracker Supabase project via the Management API.
// Needs SUPABASE_ACCESS_TOKEN (Account -> Access Tokens) in .env.local.
// Usage: node scripts/run-sql.mjs "select 1"      or      node scripts/run-sql.mjs path/to/file.sql
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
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
if (!token) {
  console.error('SUPABASE_ACCESS_TOKEN missing from .env.local');
  process.exit(1);
}

const arg = process.argv[2];
if (!arg) {
  console.error('Usage: node scripts/run-sql.mjs "<sql>" | <file.sql>');
  process.exit(1);
}
const query = fs.existsSync(arg) ? fs.readFileSync(arg, 'utf8') : arg;

const res = await fetch(`https://api.supabase.com/v1/projects/${ref}/database/query`, {
  method: 'POST',
  headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
  body: JSON.stringify({ query }),
});
const text = await res.text();
console.log(res.status, text.slice(0, 2000));
process.exitCode = res.ok ? 0 : 1;
