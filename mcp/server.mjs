// TaskTracker connector for Claude (MCP server, stdio).
// Lets Claude read, create and update João's TaskTracker data in Supabase.
// Rules (see ../docs/spec-claude-connector.md): no deleting; anything Claude
// creates is tagged created_by = 'claude'; ideas become tasks only after
// João approves.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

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

const headers = {
  apikey: SERVICE_KEY,
  Authorization: `Bearer ${SERVICE_KEY}`,
  'Content-Type': 'application/json',
};

async function rest(method, pathAndQuery, body) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${pathAndQuery}`, {
    method,
    headers: { ...headers, Prefer: 'return=representation' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) throw new Error(`Supabase ${method} ${pathAndQuery.split('?')[0]} failed (${res.status}): ${data?.message ?? text}`);
  return data;
}

let cachedUserId = env.TASKTRACKER_USER_ID || null;
async function userId() {
  if (cachedUserId) return cachedUserId;
  const res = await fetch(`${SUPABASE_URL}/auth/v1/admin/users`, { headers });
  const data = await res.json();
  const users = data.users ?? [];
  if (users.length !== 1) throw new Error(`Expected exactly 1 TaskTracker user, found ${users.length}. Set TASKTRACKER_USER_ID.`);
  cachedUserId = users[0].id;
  return cachedUserId;
}

const enc = encodeURIComponent;
const uuid = () => crypto.randomUUID();
const nowIso = () => new Date().toISOString();
const STATUSES = ['not_started', 'in_progress', 'done', 'cancelled'];
const COLORS = ['#4F46E5', '#059669', '#DC2626', '#D97706', '#0891B2', '#7C3AED', '#DB2777', '#65A30D'];

async function listProjects() {
  return rest('GET', `projects?user_id=eq.${await userId()}&select=*&order=name`);
}

const aliasList = (p) => String(p.aliases ?? '').split(',').map((a) => a.trim()).filter(Boolean);
const cleanAliases = (list) => {
  const out = [...new Map(list.map((a) => a.trim()).filter(Boolean).map((a) => [a.toLowerCase(), a])).values()];
  return out.length ? out.join(', ') : null;
};

// Accepts a project id, its name, an alias, or its workspace folder (case-insensitive).
async function resolveProject(ref) {
  const projects = await listProjects();
  const r = String(ref).trim().toLowerCase();
  const hit =
    projects.find((p) => p.id === ref) ||
    projects.find((p) => p.name.toLowerCase() === r) ||
    projects.find((p) => aliasList(p).some((a) => a.toLowerCase() === r)) ||
    projects.find((p) => p.workspace_folder && (p.workspace_folder.toLowerCase() === r || p.workspace_folder.toLowerCase().endsWith('/' + r)));
  if (!hit) throw new Error(`No project matches "${ref}". Known: ${projects.map((p) => (aliasList(p).length ? `${p.name} (${aliasList(p).join(', ')})` : p.name)).join(', ')}`);
  return hit;
}

async function getOne(table, id) {
  const rows = await rest('GET', `${table}?id=eq.${enc(id)}&user_id=eq.${await userId()}&select=*`);
  if (!rows?.length) throw new Error(`No ${table.slice(0, -1)} with id ${id}`);
  return rows[0];
}

const ok = (data) => ({ content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] });
const fail = (err) => ({ content: [{ type: 'text', text: `Error: ${err.message}` }], isError: true });
const safe = (fn) => async (args) => {
  try {
    return ok(await fn(args ?? {}));
  } catch (err) {
    return fail(err);
  }
};

const server = new McpServer({ name: 'tasktracker', version: '1.0.0' });
const readOnly = { readOnlyHint: true, destructiveHint: false };
const write = { readOnlyHint: false, destructiveHint: false };

server.registerTool(
  'list_projects',
  {
    description:
      "List João's TaskTracker projects. kind is 'work' (counts toward weekly work capacity) or 'personal'. workspace_folder links a project to a folder in his Claude workspace (e.g. projects/watchlog). aliases are other names João uses for it (e.g. AQS = Aquinos); any tool's `project` argument accepts them.",
    inputSchema: { include_closed: z.boolean().optional().describe('Include closed projects (default false)') },
    annotations: readOnly,
  },
  safe(async ({ include_closed }) => {
    const projects = await listProjects();
    return projects
      .filter((p) => include_closed || !p.is_closed)
      .map(({ id, name, color, is_closed, kind, priority, workspace_folder, aliases }) => ({ id, name, aliases: aliasList({ aliases }), color, is_closed, kind, priority, workspace_folder }));
  })
);

server.registerTool(
  'create_project',
  {
    description: 'Create a TaskTracker project, optionally linked to a workspace folder.',
    inputSchema: {
      name: z.string().min(1),
      workspace_folder: z.string().optional().describe('Workspace-relative folder, e.g. projects/receitas'),
      color: z.string().optional().describe('Hex color; picked automatically if omitted'),
      kind: z.enum(['work', 'personal']).optional().describe("Default 'work'"),
      aliases: z.array(z.string()).optional().describe('Other names for the project, e.g. ["Aquinos"]'),
    },
    annotations: write,
  },
  safe(async ({ name, workspace_folder, color, kind, aliases }) => {
    const existing = await listProjects();
    if (existing.some((p) => p.name.toLowerCase() === name.toLowerCase())) throw new Error(`Project "${name}" already exists`);
    const [row] = await rest('POST', 'projects', {
      id: uuid(),
      user_id: await userId(),
      name,
      color: color ?? COLORS[existing.length % COLORS.length],
      is_closed: false,
      workspace_folder: workspace_folder ?? null,
      kind: kind ?? 'work',
      aliases: cleanAliases(aliases ?? []),
      updated_at: nowIso(),
    });
    return row;
  })
);

server.registerTool(
  'update_project',
  {
    description: 'Rename a project, set its aliases (other names), link it to a workspace folder, set it as work/personal, set its planning priority, or close/reopen it.',
    inputSchema: {
      project: z.string().describe('Project id, name, alias or workspace folder'),
      name: z.string().optional(),
      workspace_folder: z.string().nullable().optional(),
      is_closed: z.boolean().optional(),
      kind: z.enum(['work', 'personal']).optional(),
      priority: z.enum(['high', 'medium', 'low']).optional().describe('Planning priority (work projects)'),
      aliases: z.array(z.string()).optional().describe('Replaces the full alias list; [] clears it'),
    },
    annotations: write,
  },
  safe(async ({ project, aliases, ...changes }) => {
    const p = await resolveProject(project);
    const patch = Object.fromEntries(Object.entries(changes).filter(([, v]) => v !== undefined));
    if (aliases !== undefined) patch.aliases = cleanAliases(aliases);
    const [row] = await rest('PATCH', `projects?id=eq.${enc(p.id)}&user_id=eq.${await userId()}`, { ...patch, updated_at: nowIso() });
    return row;
  })
);

server.registerTool(
  'list_tasks',
  {
    description: 'List tasks, newest first. By default only open tasks (not_started / in_progress).',
    inputSchema: {
      project: z.string().optional().describe('Project id, name, alias or workspace folder'),
      status: z.enum(STATUSES).optional(),
      include_finished: z.boolean().optional().describe('Also include done and cancelled (default false)'),
    },
    annotations: readOnly,
  },
  safe(async ({ project, status, include_finished }) => {
    let q = `tasks?user_id=eq.${await userId()}&select=*&order=created_at.desc`;
    if (project) q += `&project_id=eq.${enc((await resolveProject(project)).id)}`;
    if (status) q += `&status=eq.${status}`;
    else if (!include_finished) q += `&status=in.(not_started,in_progress)`;
    const [tasks, projects] = await Promise.all([rest('GET', q), listProjects()]);
    const names = Object.fromEntries(projects.map((p) => [p.id, p.name]));
    return tasks.map(({ user_id, ...t }) => ({ ...t, project: names[t.project_id] ?? null }));
  })
);

server.registerTool(
  'create_task',
  {
    description:
      'Create a task or a meeting. It is tagged as created by Claude in the app. Meetings (task_type meeting) need due_date + start_time + end_time. Tasks and meetings can repeat weekly (repeat_days, from due_date); a repeating task is ONE task, each week done via done_dates. Tasks may have a start_date (not before).',
    inputSchema: {
      title: z.string().min(1),
      project: z.string().describe('Project id, name, alias or workspace folder'),
      description: z.string().optional().describe('Details, ideally with a "Done when…" acceptance criterion'),
      due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('YYYY-MM-DD'),
      estimate_hours: z.number().positive().max(1000).optional().describe('Estimated hours, e.g. 1.5 (not for meetings)'),
      task_type: z.enum(['task', 'meeting']).optional().describe("'meeting' = fixed time slot on due_date (planned first, on its day)"),
      start_time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullable().optional().describe('Meetings: HH:MM'),
      end_time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullable().optional().describe('Meetings: HH:MM'),
      repeat_days: z.string().regex(/^[1-7](,[1-7])*$/).nullable().optional().describe("Weekly repeat on ISO weekdays, e.g. '5' = every Friday, starting at due_date (meetings and tasks); null = one-off"),
      start_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional().describe('Tasks: optional "not before" date (YYYY-MM-DD); the planner won\'t schedule it earlier'),
      lead_days: z.number().int().min(0).max(6).nullable().optional().describe('Repeating tasks: can be planned from N days before each due weekday; null = any day that week'),
    },
    annotations: write,
  },
  safe(async ({ title, project, description, due_date, estimate_hours, task_type, start_time, end_time, repeat_days, start_date, lead_days }) => {
    if (repeat_days && !due_date) throw new Error('A repeating task needs due_date (its first due date).');
    if (task_type === 'meeting' && (!due_date || !start_time || !end_time || end_time <= start_time)) {
      throw new Error('A meeting needs due_date (its date, or first date if repeating), start_time and end_time (after start).');
    }
    const p = await resolveProject(project);
    const now = nowIso();
    const [row] = await rest('POST', 'tasks', {
      id: uuid(),
      user_id: await userId(),
      title,
      description: description ?? null,
      project_id: p.id,
      due_date: due_date ?? null,
      status: 'not_started',
      created_at: now,
      updated_at: now,
      total_time_seconds: 0,
      estimate_hours: task_type === 'meeting' ? null : estimate_hours ?? null,
      task_type: task_type ?? 'task',
      start_time: task_type === 'meeting' ? start_time : null,
      end_time: task_type === 'meeting' ? end_time : null,
      repeat_days: repeat_days ?? null,
      start_date: task_type === 'meeting' || repeat_days ? null : start_date ?? null,
      lead_days: task_type === 'meeting' || !repeat_days ? null : lead_days ?? null,
      created_by: 'claude',
    });
    return row;
  })
);

server.registerTool(
  'update_task',
  {
    description: 'Update a task: title, description, status, due date, estimate, week pin or project. Tasks cannot be deleted; use status "cancelled" instead.',
    inputSchema: {
      task_id: z.string(),
      title: z.string().optional(),
      description: z.string().nullable().optional(),
      status: z.enum(STATUSES).optional(),
      due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional().describe('YYYY-MM-DD, or null to clear'),
      project: z.string().optional().describe('Move to this project (id, name, alias or workspace folder)'),
      estimate_hours: z.number().positive().max(1000).nullable().optional().describe('Estimated hours, or null to clear'),
      task_type: z.enum(['task', 'meeting']).optional(),
      start_time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullable().optional().describe('Meetings: HH:MM'),
      end_time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullable().optional().describe('Meetings: HH:MM'),
      repeat_days: z.string().regex(/^[1-7](,[1-7])*$/).nullable().optional().describe("Weekly repeat on ISO weekdays '1,3' (meetings and tasks), or null for one-off"),
      start_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional().describe('Tasks: optional "not before" date (YYYY-MM-DD); the planner won\'t schedule it earlier'),
      lead_days: z.number().int().min(0).max(6).nullable().optional().describe('Repeating tasks: can be planned from N days before each due weekday; null = any day that week'),
      done_dates: z.string().nullable().optional().describe("Repeating tasks: occurrence dates done, 'YYYY-MM-DD,YYYY-MM-DD'"),
      pinned_week: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional().describe('Monday (YYYY-MM-DD) of the week this task must be planned in, or null to unpin'),
    },
    annotations: write,
  },
  safe(async ({ task_id, project, ...changes }) => {
    await getOne('tasks', task_id);
    const patch = Object.fromEntries(Object.entries(changes).filter(([, v]) => v !== undefined));
    if (project) patch.project_id = (await resolveProject(project)).id;
    const [row] = await rest('PATCH', `tasks?id=eq.${enc(task_id)}&user_id=eq.${await userId()}`, { ...patch, updated_at: nowIso() });
    return row;
  })
);

server.registerTool(
  'list_ideas',
  {
    description: "List João's ideas (things captured but not yet planned as tasks), newest first.",
    inputSchema: { project: z.string().optional().describe('Project id, name, alias or workspace folder') },
    annotations: readOnly,
  },
  safe(async ({ project }) => {
    let q = `ideas?user_id=eq.${await userId()}&select=*&order=created_at.desc`;
    if (project) q += `&project_id=eq.${enc((await resolveProject(project)).id)}`;
    const [ideas, projects] = await Promise.all([rest('GET', q), listProjects()]);
    const names = Object.fromEntries(projects.map((p) => [p.id, p.name]));
    return ideas.map(({ user_id, ...i }) => ({ ...i, project: i.project_id ? names[i.project_id] ?? null : null }));
  })
);

server.registerTool(
  'create_idea',
  {
    description: 'Save an idea. It is tagged as created by Claude in the app.',
    inputSchema: {
      title: z.string().min(1),
      body: z.string().default(''),
      project: z.string().optional().describe('Project id, name, alias or workspace folder'),
    },
    annotations: write,
  },
  safe(async ({ title, body, project }) => {
    const [row] = await rest('POST', 'ideas', {
      id: uuid(),
      user_id: await userId(),
      title,
      body: body ?? '',
      project_id: project ? (await resolveProject(project)).id : null,
      created_at: nowIso(),
      created_by: 'claude',
    });
    return row;
  })
);

server.registerTool(
  'promote_idea_to_task',
  {
    description:
      'Turn an idea into a task, like the app\'s "Promote to Task" button: creates the task (tagged as Claude) and removes the idea. ' +
      'ONLY call this after João has explicitly approved promoting this specific idea in the conversation. Never on your own initiative.',
    inputSchema: {
      idea_id: z.string(),
      title: z.string().optional().describe("Task title (defaults to the idea's title)"),
      description: z.string().optional().describe("Task details (defaults to the idea's body)"),
      project: z.string().optional().describe("Required if the idea has no project"),
      due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  safe(async ({ idea_id, title, description, project, due_date }) => {
    const idea = await getOne('ideas', idea_id);
    const projectId = project ? (await resolveProject(project)).id : idea.project_id;
    if (!projectId) throw new Error('This idea has no project; pass `project`.');
    const now = nowIso();
    const [task] = await rest('POST', 'tasks', {
      id: uuid(),
      user_id: await userId(),
      title: title ?? idea.title,
      description: description ?? (idea.body || null),
      project_id: projectId,
      due_date: due_date ?? null,
      status: 'not_started',
      created_at: now,
      updated_at: now,
      total_time_seconds: 0,
      created_by: 'claude',
    });
    // Same as the app: a promoted idea moves into the task.
    await rest('DELETE', `ideas?id=eq.${enc(idea_id)}&user_id=eq.${await userId()}`);
    return { task, removed_idea: idea.title };
  })
);

server.registerTool(
  'log_time',
  {
    description: 'Log time worked, against a task (preferred) or a whole project. Use at the end of a work session.',
    inputSchema: {
      minutes: z.number().positive(),
      task_id: z.string().optional(),
      project: z.string().optional().describe('Project id, name, alias or workspace folder; used when there is no task'),
      ended_at: z.string().optional().describe('ISO time the work ended (default: now)'),
    },
    annotations: write,
  },
  safe(async ({ minutes, task_id, project, ended_at }) => {
    if (!task_id && !project) throw new Error('Pass task_id or project.');
    const task = task_id ? await getOne('tasks', task_id) : null;
    const projectId = task ? task.project_id : (await resolveProject(project)).id;
    const end = ended_at ? new Date(ended_at) : new Date();
    if (isNaN(end.getTime())) throw new Error('ended_at is not a valid date');
    const seconds = Math.round(minutes * 60);
    const start = new Date(end.getTime() - seconds * 1000);
    const uid = await userId();
    const [session] = await rest('POST', 'time_sessions', {
      id: uuid(),
      user_id: uid,
      task_id: task?.id ?? null,
      project_id: projectId,
      start_time: start.toISOString(),
      end_time: end.toISOString(),
      duration_seconds: seconds,
    });
    if (task) {
      const sessions = await rest('GET', `time_sessions?task_id=eq.${enc(task.id)}&user_id=eq.${uid}&select=duration_seconds`);
      const total = sessions.reduce((s, r) => s + (r.duration_seconds ?? 0), 0);
      await rest('PATCH', `tasks?id=eq.${enc(task.id)}&user_id=eq.${uid}`, { total_time_seconds: total, updated_at: nowIso() });
    }
    return session;
  })
);

server.registerTool(
  'get_week_plan',
  {
    description:
      "Read João's saved work plan for a week (from the app's Plan my week screen): per day, which tasks and how many hours, plus what didn't fit. Default: the current week.",
    inputSchema: {
      week_start: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('Any date in the week (YYYY-MM-DD); default today'),
    },
    annotations: { readOnlyHint: true },
  },
  safe(async ({ week_start }) => {
    const d = week_start ? new Date(week_start + 'T12:00:00') : new Date();
    d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
    const monday = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const uid = await userId();
    const [plan] = await rest('GET', `week_plans?user_id=eq.${uid}&week_start=eq.${monday}&select=*`);
    if (!plan) return { week_start: monday, saved: false, message: 'No saved plan for this week.' };
    const ids = [...new Set([...plan.days.flatMap((x) => x.items.map((i) => i.task_id)), ...plan.overflow.map((i) => i.task_id)])];
    const tasks = ids.length ? await rest('GET', `tasks?id=in.(${ids.map(enc).join(',')})&select=id,title,status,due_date`) : [];
    const byId = new Map(tasks.map((t) => [t.id, t]));
    const named = (i) => ({ ...i, title: byId.get(i.task_id)?.title ?? '(deleted)', status: byId.get(i.task_id)?.status });
    return {
      week_start: monday,
      saved: true,
      updated_at: plan.updated_at,
      rules: plan.rules,
      days: plan.days.map((x) => ({ ...x, items: x.items.map(named) })),
      overflow: plan.overflow.map(named),
    };
  })
);

await server.connect(new StdioServerTransport());
