# Spec: Claude connector for TaskTracker (v1)

## Goal
Claude reads, creates and updates TaskTracker data, so that TaskTracker becomes the backlog for all workspace projects.

## Decisions (João, Dec 2026)
- **Permissions:** read, create and update. **No delete.**
- **Mapping:** each TaskTracker project matches a workspace project folder (Receitas, Watchlog, …).
- **Ideas → tasks:** Claude proposes, and João approves before anything is created.
- **Marking:** tasks Claude creates show a small tag or icon in the app.

## Scope v1
- A local connector (MCP server) that runs on João's PC and is used from Claude Code.
- Actions: list tasks/ideas, create task/idea, update task (status, due date, details), log time. Ideas can be marked done (`update_idea` done: true) once built: hidden from the Ideas list by default, kept for the record (`list_ideas` status: done|all to see them). Still no delete.
- The private key is kept in a local env file and never committed.

## Out of scope v1
- Claude acting on a schedule or in the background.

## Test on iPhone
1. Claude creates a task → it appears in the app with the Claude tag.
2. Claude marks a task done → the app shows it as done.
3. Claude can't delete anything.

## v2: online connector (Dec 2026)
Same tools, also served online so Claude on the iPhone and claude.ai can use them.

- **URL:** https://tasktracker-pwa.joaomlopes1995.workers.dev/mcp (part of the app's Worker).
- **Login:** OAuth. On first connect a TaskTracker page asks for the connector password
  (`CONNECTOR_PASSWORD` in `.env.local`). Claude then stays signed in (tokens renew; a grant
  expires after 90 days unused).
- **Add it:** claude.ai → Settings → Connectors → Add custom connector → name TaskTracker, paste the URL.
  It then appears in the iPhone app. Switch it on in a chat if it isn't.
- **Code:** tools in `mcp/tools.mjs` (shared); `mcp/server.mjs` = PC (stdio); `mcp/remote.mjs` = online.
- **Worker secrets:** SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY, CONNECTOR_PASSWORD.
  KV namespace OAUTH_KV holds tokens (hashed).
- **Change the password:** edit it in `.env.local` and `.dev.vars`, then `npx wrangler secret put CONNECTOR_PASSWORD`.
  Existing connections keep working until revoked or expired.
- **Local test:** launch config `task-tracker-worker` (wrangler dev on port 8799).

### Test on iPhone
1. In the Claude app: "Add a task 'Buy filters' to Personal" → it appears in TaskTracker with the Claude tag.
2. "What's open in Receitas?" → lists the open tasks.
