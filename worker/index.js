// Serves the PWA, plus:
// GET /api/now -> running timer and next item for the iPhone widget (see supabase/migrations/2026-12-widget-now.sql,
//                 updated by 2026-12-widget-estimate.sql: the next task carries estimate_minutes).
// scheduled    -> every 5 minutes: Outlook calendar -> meetings (outlookSync.mjs; secret OUTLOOK_ICS_URL).
// /mcp         -> the TaskTracker connector for Claude on the phone, behind OAuth (see mcp/remote.mjs).
import { withConnector } from '../mcp/remote.mjs';
import { syncOutlook } from './outlookSync.mjs';

const app = {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/api/now') return widgetNow(request, env);
    return env.ASSETS.fetch(request);
  },
};

// One provider per origin, so the same code works on workers.dev and in local dev.
const providers = new Map();
export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(
      syncOutlook(env).catch((err) => {
        console.error('outlook sync failed:', err.message);
      })
    );
  },
  fetch(request, env, ctx) {
    const origin = new URL(request.url).origin;
    if (!providers.has(origin)) providers.set(origin, withConnector(app, origin));
    return providers.get(origin).fetch(request, env, ctx);
  },
};

async function widgetNow(request, env) {
  const headers = { 'content-type': 'application/json', 'cache-control': 'no-store', 'access-control-allow-origin': '*' };
  if (request.method !== 'GET') return new Response('{"error":"GET only"}', { status: 405, headers });
  const res = await fetch(`${env.SUPABASE_URL}/rest/v1/rpc/widget_now`, {
    method: 'POST',
    headers: {
      apikey: env.SUPABASE_ANON_KEY,
      authorization: `Bearer ${env.SUPABASE_ANON_KEY}`,
      'content-type': 'application/json',
    },
    body: '{}',
  });
  if (!res.ok) return new Response('{"error":"upstream"}', { status: 502, headers });
  return new Response(await res.text(), { headers });
}
