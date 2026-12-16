// TaskTracker connector for Claude on the PC (MCP server, stdio).
// The tools live in tools.mjs; remote.mjs serves the same tools online for Claude on the phone.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createDb, registerTools } from './tools.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

function loadEnv(file) {
  if (!fs.existsSync(file)) return {};
  const out = {};
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m) out[m[1]] = m[2].trim().replace(/^["']|["']$/g, '');
  }
  return out;
}

// Reuses the app's own .env.local (git-ignored), so the key lives in one place.
const env = { ...loadEnv(path.join(here, '..', '.env.local')), ...process.env };
const SUPABASE_URL = env.EXPO_PUBLIC_SUPABASE_URL;
const SERVICE_KEY = env.SUPABASE_SERVICE_ROLE_KEY;
if (!SUPABASE_URL || !SERVICE_KEY) {
  console.error('[tasktracker-mcp] Missing EXPO_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY in task-tracker/.env.local');
  process.exit(1);
}

const server = new McpServer({ name: 'tasktracker', version: '1.0.0' });
registerTools(server, createDb({ url: SUPABASE_URL, key: SERVICE_KEY, userId: env.TASKTRACKER_USER_ID }));
await server.connect(new StdioServerTransport());
