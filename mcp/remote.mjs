// TaskTracker connector online, for Claude on the phone and on claude.ai.
// Runs inside the Cloudflare Worker (see ../worker/index.js) at /mcp, with the same tools as
// the local connector. Access is protected by OAuth: when João adds the connector in
// claude.ai, he signs in once on /authorize with CONNECTOR_PASSWORD (a Worker secret).
// Worker secrets used: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, CONNECTOR_PASSWORD.
// Binding used: OAUTH_KV (tokens and client registrations, stored hashed by the library).
import OAuthProvider, { AuthorizationError, CimdFetchError } from '@cloudflare/workers-oauth-provider';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { createDb, registerTools } from './tools.mjs';

const DAY = 24 * 60 * 60;

// Stateless MCP over HTTP: a fresh server per request (the tools keep no state).
const mcpApi = {
  async fetch(request, env) {
    const server = new McpServer({ name: 'tasktracker', version: '1.0.0' });
    registerTools(server, createDb({ url: env.SUPABASE_URL, key: env.SUPABASE_SERVICE_ROLE_KEY, userId: env.TASKTRACKER_USER_ID }));
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    await server.connect(transport);
    return transport.handleRequest(request);
  },
};

const escape = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function page(title, inner, status = 200, headers = new Headers()) {
  headers.set('Content-Type', 'text/html; charset=utf-8');
  headers.set('X-Frame-Options', 'DENY');
  headers.set('Cache-Control', 'no-store');
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escape(title)}</title>
<style>body{font-family:system-ui,-apple-system,sans-serif;max-width:420px;margin:48px auto;padding:0 20px;color:#111}
h1{font-size:22px}p{line-height:1.45;color:#333}.err{color:#b91c1c}.warn{background:#fef3c7;padding:8px 10px;border-radius:8px}
input{width:100%;box-sizing:border-box;font-size:17px;padding:12px;border:1px solid #ccc;border-radius:10px;margin:8px 0 16px}
button{font-size:17px;padding:12px 18px;border-radius:10px;border:0;background:#4F46E5;color:#fff;margin-right:8px}
button.secondary{background:#e5e7eb;color:#111}</style></head><body>${inner}</body></html>`;
  return new Response(html, { status, headers });
}

function consentForm(details, handle, error) {
  return `<h1>Connect ${escape(details.clientName)} to TaskTracker?</h1>
<p>It will be able to read, create and update your tasks, ideas and time (never delete).
Access goes to <strong>${escape(details.redirectHost)}</strong>.</p>
${details.redirectIsLoopback ? '<p class="warn">This sends access to an app on this computer. Continue only if you just started connecting from it.</p>' : ''}
${error ? `<p class="err">${escape(error)}</p>` : ''}
<form method="post">
  <input type="hidden" name="handle" value="${escape(handle)}">
  <label>Connector password<input type="password" name="password" autocomplete="current-password" autofocus></label>
  <button name="decision" value="approve">Allow</button><button class="secondary" name="decision" value="deny">Deny</button>
</form>`;
}

// Compares without leaking timing: hash both sides, then compare the hashes.
async function samePassword(given, expected) {
  if (!expected) return false;
  const h = async (s) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
  const [a, b] = await Promise.all([h(given), h(expected)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

async function authorize(request, env) {
  const oauth = env.OAUTH_PROVIDER;
  try {
    if (request.method === 'GET') {
      const authRequest = await oauth.parseAuthRequest(request);
      const details = await oauth.describeConsent(authRequest);
      const consent = await oauth.beginConsent(authRequest);
      return page('Connect to TaskTracker', consentForm(details, consent.handle), 200, consent.headers);
    }
    if (request.method !== 'POST') return new Response('Method not allowed', { status: 405 });

    const form = await request.formData();
    const handle = String(form.get('handle') ?? '');
    if (form.get('decision') !== 'approve') {
      const denied = await oauth.denyConsent(request, handle);
      return new Response(null, { status: 302, headers: denied.headers });
    }
    if (!(await samePassword(String(form.get('password') ?? ''), env.CONNECTOR_PASSWORD))) {
      // Slow down guessing, and show the form again (the handle is still unused).
      await new Promise((r) => setTimeout(r, 1500));
      const authRequest = await oauth.parseAuthRequest(request);
      const details = await oauth.describeConsent(authRequest);
      return page('Connect to TaskTracker', consentForm(details, handle, 'Wrong password.'), 401);
    }
    const approved = await oauth.approveConsent(request, handle);
    const { redirectTo } = await oauth.completeAuthorization({
      request: approved.request,
      userId: 'joao',
      metadata: { label: 'TaskTracker connector' },
      scope: approved.request.scope,
      props: { userId: 'joao' },
    });
    approved.headers.set('Location', redirectTo);
    return new Response(null, { status: 302, headers: approved.headers });
  } catch (error) {
    if (error instanceof AuthorizationError && error.redirectTo) return Response.redirect(error.redirectTo, 302);
    if (error instanceof AuthorizationError || error instanceof CimdFetchError) {
      const message = error instanceof AuthorizationError ? error.description : 'This app could not be verified.';
      return page('Connect to TaskTracker', `<h1>Couldn't connect</h1><p>${escape(message)}</p><p>Start again from Claude.</p>`, 400);
    }
    throw error;
  }
}

// Wraps the whole Worker: /mcp needs a token; /authorize is our sign-in page; the
// library serves /token, /register and the discovery documents; everything else falls
// through to `fallback` (the PWA and /api/now).
export function withConnector(fallback, origin) {
  return new OAuthProvider({
    apiRoute: '/mcp',
    apiHandler: mcpApi,
    defaultHandler: {
      fetch(request, env, ctx) {
        if (new URL(request.url).pathname === '/authorize') return authorize(request, env);
        return fallback.fetch(request, env, ctx);
      },
    },
    authorizeEndpoint: '/authorize',
    tokenEndpoint: '/token',
    clientRegistrationEndpoint: '/register',
    resourceMetadata: { resource: `${origin}/mcp`, authorization_servers: [origin], resource_name: 'TaskTracker' },
    accessTokenTTL: 60 * 60,
    refreshTokenTTL: 365 * DAY,
    refreshTokenIdleTTL: 90 * DAY,
    clientRegistrationTTL: undefined,
  });
}
