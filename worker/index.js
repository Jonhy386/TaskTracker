// Serves the PWA, plus one read-only JSON route for the iPhone widget:
// GET /api/now -> running timer and next item (see supabase/migrations/2026-12-widget-now.sql).
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/api/now') return widgetNow(request, env);
    return env.ASSETS.fetch(request);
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
