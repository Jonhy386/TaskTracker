// TaskTracker tools, shared by the local connector (server.mjs, stdio) and the
// online one (remote.mjs, in the Cloudflare Worker). Rules (see ../docs/spec-claude-connector.md):
// no deleting; anything Claude creates is tagged created_by = 'claude'; ideas become
// tasks only after João approves.
import { z } from 'zod';
import { planEmailHtml, planEmailText } from './planEmail.mjs';

// Supabase REST helpers using the service key. userId: optional fixed user id.
export function createDb({ url, key, userId: fixedUserId }) {
  const headers = { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' };
  async function rest(method, pathAndQuery, body) {
    const res = await fetch(`${url}/rest/v1/${pathAndQuery}`, {
      method,
      headers: { ...headers, Prefer: 'return=representation' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    const data = text ? JSON.parse(text) : null;
    if (!res.ok) throw new Error(`Supabase ${method} ${pathAndQuery.split('?')[0]} failed (${res.status}): ${data?.message ?? text}`);
    return data;
  }
  let cached = fixedUserId || null;
  async function userId() {
    if (cached) return cached;
    const res = await fetch(`${url}/auth/v1/admin/users`, { headers });
    const data = await res.json();
    const users = data.users ?? [];
    if (users.length !== 1) throw new Error(`Expected exactly 1 TaskTracker user, found ${users.length}. Set TASKTRACKER_USER_ID.`);
    cached = users[0].id;
    return cached;
  }
  return { rest, userId };
}

export function registerTools(server, { rest, userId }) {
  const enc = encodeURIComponent;
  const uuid = () => crypto.randomUUID();
  const nowIso = () => new Date().toISOString();
  const STATUSES = ['not_started', 'in_progress', 'done', 'cancelled'];
  // Personal-project tasks in a version also have 'in_tests' (made, being checked on João's PC). It is stored as
  // status 'in_progress' + in_tests = true, so every work screen, planner and report still sees an open, in-progress task.
  const STATUSES_P = [...STATUSES, 'in_tests'];
  const STATE_HELP = "Personal-project tasks use four board states: not_started = nothing made yet; in_progress = being made; in_tests = made, being checked on João's PC; done = in a version he can play. (cancelled = dropped.) 'in_tests' is for personal-project tasks only.";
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

  // Checklists are stored as JSON text: [{"text": "...", "done": false}].
  const parseChecklist = (raw) => {
    try {
      const list = raw ? JSON.parse(raw) : [];
      return Array.isArray(list) ? list.filter((i) => i && String(i.text ?? '').trim()).map((i) => ({ text: String(i.text), done: !!i.done })) : [];
    } catch {
      return [];
    }
  };
  const toChecklist = (items) => {
    const list = items.map((i) => (typeof i === 'string' ? { text: i, done: false } : { text: i.text, done: !!i.done })).filter((i) => i.text.trim());
    return list.length ? JSON.stringify(list.map((i) => ({ text: i.text.trim(), done: i.done }))) : null;
  };
  const checklistSchema = z
    .array(z.union([z.string(), z.object({ text: z.string(), done: z.boolean().optional() })]))
    .nullable()
    .optional()
    .describe('Checklist items inside the task (strings, or {text, done}). Replaces the whole list; [] or null clears it.');
  // Same as lib/estimate.ts: estimate_hours is the first estimate, fixed once time is logged;
  // revised_estimate_hours is the updated one typed after that (planning uses it).
  const currentEstimate = (t) => (t.revised_estimate_hours ?? t.estimate_hours) == null ? null : Number(t.revised_estimate_hours ?? t.estimate_hours);
  const estimateFields = (t, hours) => {
    const locked = (t.total_time_seconds ?? 0) > 0 && !(t.task_type !== 'meeting' && t.repeat_days);
    if (!locked || t.estimate_hours == null) return { estimate_hours: hours, revised_estimate_hours: null };
    return { revised_estimate_hours: hours === Number(t.estimate_hours) ? null : hours };
  };
  // in_tests only counts while the task is in_progress (see STATUSES_P above).
  const showTask = ({ user_id, in_tests, ...t }, names) => ({ ...t, status: in_tests && t.status === 'in_progress' ? 'in_tests' : t.status, checklist: parseChecklist(t.checklist), ...(names ? { project: names[t.project_id] ?? null } : {}) });

  // Task categories: optional type of work (e.g. 'Configuration'). The categories are their own
  // list (user_settings.categories, managed in the app's Settings > Categories or with add_category /
  // rename_category / remove_category); a task holds the name of one of them.
  const categorySchema = z
    .string()
    .max(60)
    .nullable()
    .optional()
    .describe("Optional type of work. Must be one of the categories from list_categories (case doesn't matter); add a new one first with add_category. null clears it.");
  const cleanCategory = (text) => {
    const t = String(text ?? '').trim().replace(/\s+/g, ' ');
    return t ? t.charAt(0).toUpperCase() + t.slice(1) : null;
  };
  // Same as effectiveCategory in lib/categories.ts.
  const effectiveCategory = (t) =>
    (t.category && t.category.trim()) || (t.link_kind === 'minutes' ? 'Minutes' : t.link_kind === 'prep' ? 'Meeting prep' : t.task_type === 'meeting' ? 'Meeting' : null);
  const DEFAULT_CATEGORIES = ['Configuration', 'Specification', 'Development', 'Testing', 'Support', 'Meeting prep', 'Minutes'];
  const sameCategory = (a, b) => !!a && !!b && cleanCategory(a).toLowerCase() === cleanCategory(b).toLowerCase();

  // The category list, as in lib/categories.ts listCategories.
  async function categoryList() {
    const uid = await userId();
    const [row] = await rest('GET', `user_settings?user_id=eq.${uid}&select=categories`);
    if (Array.isArray(row?.categories)) return row.categories;
    const used = await rest('GET', `tasks?user_id=eq.${uid}&category=not.is.null&select=category`);
    const out = [...DEFAULT_CATEGORIES];
    for (const t of used) if (t.category.trim() && !out.some((c) => sameCategory(c, t.category))) out.push(t.category.trim());
    return out;
  }
  async function saveCategoryList(list) {
    const uid = await userId();
    const rows = await rest('PATCH', `user_settings?user_id=eq.${uid}`, { categories: list, updated_at: nowIso() });
    if (!rows?.length) await rest('POST', 'user_settings', { user_id: uid, categories: list });
  }
  // A task's category must be on the list; returns it spelled as listed.
  async function resolveCategory(text) {
    if (text === null || text === undefined) return text;
    if (!cleanCategory(text)) return null;
    const list = await categoryList();
    const hit = list.find((c) => sameCategory(c, text));
    if (!hit) throw new Error(`"${text}" isn't in the category list (${list.join(', ')}). Use one of these, or add it first with add_category.`);
    return hit;
  }
  // Sets every task in category `from` to `to` (null = unclassified). Returns how many changed.
  async function retagTasks(from, to) {
    const uid = await userId();
    const tasks = await rest('GET', `tasks?user_id=eq.${uid}&category=not.is.null&select=id,category`);
    const ids = tasks.filter((t) => sameCategory(t.category, from)).map((t) => t.id);
    if (ids.length) await rest('PATCH', `tasks?user_id=eq.${uid}&id=in.(${ids.map(enc).join(',')})`, { category: to, updated_at: nowIso() });
    return ids.length;
  }

  // Personal projects take no due date, except meetings, repeating tasks and meeting follow-ups.
  const checkDueDate = (project, t) => {
    if (t.due_date && project.kind === 'personal' && t.task_type !== 'meeting' && !t.repeat_days && !t.linked_meeting_id) {
      throw new Error(`"${project.name}" is a personal project: personal tasks don't get due dates (only meetings and repeating tasks do). Leave due_date out.`);
    }
  };

  // Categories are for work tasks only: personal tasks don't get one.
  const checkCategory = (project, category) => {
    if (category && project.kind === 'personal') {
      throw new Error(`"${project.name}" is a personal project: categories are for work tasks only. Leave category out.`);
    }
  };

  // Versions (personal projects only): a version is a name + one expected delivery date; its tasks carry no
  // dates or estimates. Tasks reference it with version_id; no version = the project's backlog.
  const versionSchema = z
    .string()
    .nullable()
    .optional()
    .describe("Personal projects only: the version this task belongs to (version id or name, see list_versions); null = back to the backlog. Tasks in a version take no dates or estimates.");
  async function resolveVersion(ref, project) {
    if (project.kind !== 'personal') throw new Error(`"${project.name}" is a work project: versions are only for personal projects.`);
    const rows = await rest('GET', `project_versions?user_id=eq.${await userId()}&project_id=eq.${enc(project.id)}&select=*`);
    const r = String(ref).trim().toLowerCase();
    const hit = rows.find((v) => v.id === ref) || rows.find((v) => v.name.toLowerCase() === r);
    if (!hit) throw new Error(`No version "${ref}" in ${project.name}. Known: ${rows.map((v) => v.name).join(', ') || '(none, create one with create_version)'}`);
    return hit;
  }
  const checkVersionTask = (t) => {
    if (t.task_type === 'meeting' || t.repeat_days || t.due_date || t.estimate_hours != null) {
      throw new Error('A task in a version takes no dates, repeats or estimates, and is not a meeting. Leave those out.');
    }
  };

  // Ideas: effort tag and priority order (1 = do first).
  const ideaEffortSchema = z
    .enum(['quick_win', 'long_view'])
    .nullable()
    .optional()
    .describe("'quick_win' (can be done in a free hour) or 'long_view' (bigger, needs thought); null clears it");
  const ideaPrioritySchema = z
    .number()
    .int()
    .min(1)
    .max(999)
    .nullable()
    .optional()
    .describe('Order to do the ideas in: 1 = first. Several ideas may share a number. null clears it.');

  const readOnly = { readOnlyHint: true, destructiveHint: false };
  const write = { readOnlyHint: false, destructiveHint: false };

  server.registerTool(
    'list_projects',
    {
      description:
        "List João's TaskTracker projects. kind is 'work' (counts toward weekly work capacity) or 'personal'. workspace_folder links a project to a folder in his Claude workspace (e.g. projects/watchlog). aliases are other names João uses for it (e.g. AQS = Aquinos); any tool's `project` argument accepts them. managed = \"I'm managing a project here\" (João is the project manager and there's a project to manage; see get_project_plan), next_action_task_id = its next action.",
      inputSchema: { include_closed: z.boolean().optional().describe('Include closed projects (default false)') },
      annotations: readOnly,
    },
    safe(async ({ include_closed }) => {
      const projects = await listProjects();
      return projects
        .filter((p) => include_closed || !p.is_closed)
        .map(({ id, name, color, is_closed, kind, priority, workspace_folder, aliases, managed, next_action_task_id }) => ({
          id, name, aliases: aliasList({ aliases }), color, is_closed, kind, priority, workspace_folder, managed: !!managed, next_action_task_id: next_action_task_id ?? null,
        }));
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
      description: "Rename a project, set its aliases (other names), link it to a workspace folder, set it as work/personal, set its planning priority, close/reopen it, or switch \"I'm managing a project here\" (managed) on or off. managed means João is the project manager AND there is an active project to manage (not just support and meetings); the macro plan (phases), phase risk warning and next action only apply when it's on. Set the next action with set_next_action.",
      inputSchema: {
        project: z.string().describe('Project id, name, alias or workspace folder'),
        name: z.string().optional(),
        workspace_folder: z.string().nullable().optional(),
        is_closed: z.boolean().optional(),
        kind: z.enum(['work', 'personal']).optional(),
        priority: z.enum(['high', 'medium', 'low']).optional().describe('Planning priority (work projects)'),
        aliases: z.array(z.string()).optional().describe('Replaces the full alias list; [] clears it'),
        managed: z.boolean().optional().describe("\"I'm managing a project here\" (work projects)"),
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
      description:
        "List tasks, newest first. By default only open tasks (not_started / in_progress) of WORK projects: the app is mainly for work and personal tasks stay out of view unless looked up on purpose. To see personal tasks, name the project or pass include_personal. Tasks someone else does (assignee) are left out unless include_others: they're project-management reminders only (no time, planning, estimates or category) and never count anywhere. " + STATE_HELP + " Rows show status 'in_tests' for such tasks; the default open list includes them.",
      inputSchema: {
        project: z.string().optional().describe('Project id, name, alias or workspace folder'),
        status: z.enum(STATUSES_P).optional().describe("Only this state. 'in_progress' leaves out in_tests tasks; 'in_tests' = personal-project tasks being checked"),
        include_finished: z.boolean().optional().describe('Also include done and cancelled (default false)'),
        category: z.string().optional().describe("Only tasks in this category (case-insensitive), e.g. 'Configuration'"),
        unclassified: z.boolean().optional().describe('Only work tasks with no category yet (personal tasks never get a category; meetings and meeting follow-ups excluded, they count as Meeting / Minutes / Meeting prep)'),
        include_personal: z.boolean().optional().describe('Also include tasks of personal projects (default false; ignored with unclassified). Naming a personal project in `project` shows its tasks anyway.'),
        include_others: z.boolean().optional().describe("Also include tasks someone else does (assignee set; default false, ignored with unclassified or category). They're reminders for project management only and never count anywhere."),
      },
      annotations: readOnly,
    },
    safe(async ({ project, status, include_finished, category, unclassified, include_personal, include_others }) => {
      let q = `tasks?user_id=eq.${await userId()}&select=*&order=created_at.desc`;
      if (!include_others || unclassified || category) q += `&assignee=is.null`;
      if (project) q += `&project_id=eq.${enc((await resolveProject(project)).id)}`;
      else if (!include_personal || unclassified) {
        const personal = (await listProjects()).filter((p) => p.kind === 'personal').map((p) => enc(p.id));
        if (personal.length) q += `&project_id=not.in.(${personal.join(',')})`;
      }
      if (status === 'in_tests') q += `&status=eq.in_progress&in_tests=eq.true`;
      else if (status) q += `&status=eq.${status}`;
      else if (!include_finished) q += `&status=in.(not_started,in_progress)`;
      if (category) q += `&category=ilike.${enc(category.trim().replace(/[%_*]/g, ''))}`;
      if (unclassified) q += `&or=(category.is.null,category.eq.)&task_type=neq.meeting&link_kind=is.null&status=neq.cancelled`;
      const [rows, projects] = await Promise.all([rest('GET', q), listProjects()]);
      const kinds = Object.fromEntries(projects.map((p) => [p.id, p.kind]));
      // Categories are work-only: a personal task is never "unclassified".
      let tasks = unclassified ? rows.filter((t) => kinds[t.project_id] !== 'personal') : rows;
      if (status === 'in_progress') tasks = tasks.filter((t) => !t.in_tests);
      const names = Object.fromEntries(projects.map((p) => [p.id, p.name]));
      return tasks.map((t) => showTask(t, names));
    })
  );

  server.registerTool(
    'create_task',
    {
      description:
        'Create a task or a meeting. It is tagged as created by Claude in the app. Meetings (task_type meeting) need due_date + start_time + end_time. Tasks and meetings can repeat weekly (repeat_days, from due_date); a repeating task is ONE task, each week done via done_dates. To move or skip just one week, use move_meeting_week. Tasks may have a start_date (not before).',
      inputSchema: {
        title: z.string().min(1),
        project: z.string().describe('Project id, name, alias or workspace folder'),
        description: z.string().optional().describe('Details, ideally with a "Done when…" acceptance criterion'),
        due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('YYYY-MM-DD'),
        estimate_hours: z.number().positive().max(1000).optional().describe('Estimated hours, e.g. 1.5 (not for meetings)'),
        category: categorySchema,
        task_type: z.enum(['task', 'meeting']).optional().describe("'meeting' = fixed time slot on due_date (planned first, on its day)"),
        start_time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullable().optional().describe('Meetings: HH:MM'),
        end_time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullable().optional().describe('Meetings: HH:MM'),
        repeat_days: z.string().regex(/^[1-7](,[1-7])*$/).nullable().optional().describe("Weekly repeat on ISO weekdays, e.g. '5' = every Friday, starting at due_date (meetings and tasks); null = one-off"),
        start_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional().describe('Tasks: optional "not before" date (YYYY-MM-DD); the planner won\'t schedule it earlier'),
        lead_days: z.number().int().min(0).max(6).nullable().optional().describe('Repeating tasks: can be planned from N days before each due weekday; null = any day that week'),
        checklist: checklistSchema,
        waiting_on: z.string().nullable().optional().describe('Tasks: blocked on someone else (who / what, e.g. "Client: email configuration"). Not planned while set.'),
        waiting_until: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional().describe('Tasks: date it should arrive by; after it, the app flags it to chase'),
        needs_minutes: z.boolean().nullable().optional().describe("Meetings: a 'Send minutes' follow-up after it (null = project default)"),
        prep_hours: z.number().min(0).max(40).nullable().optional().describe('Meetings: hours of preparation needed beforehand (null/0 = none); the app creates a linked "Prepare" task'),
        phase_id: z.string().nullable().optional().describe('Managed projects: the macro-plan phase this task moves forward (id from get_project_plan)'),
        assignee: z.string().max(80).nullable().optional().describe("Someone else does this task (their name); omit/null = the user does it. Someone else's tasks are reminders only: never planned, timed or estimated; the app shows them only in Project plans (👤 Others section at the bottom)."),
        version: versionSchema,
        status: z.enum(['not_started', 'in_progress', 'in_tests']).optional().describe('Starting state, default not_started. ' + STATE_HELP),
      },
      annotations: write,
    },
    safe(async ({ title, project, description, due_date, estimate_hours, category, task_type, start_time, end_time, repeat_days, start_date, lead_days, checklist, waiting_on, waiting_until, needs_minutes, prep_hours, phase_id, assignee, version, status }) => {
      if (repeat_days && !due_date) throw new Error('A repeating task needs due_date (its first due date).');
      if (task_type === 'meeting' && (!due_date || !start_time || !end_time || end_time <= start_time)) {
        throw new Error('A meeting needs due_date (its date, or first date if repeating), start_time and end_time (after start).');
      }
      const p = await resolveProject(project);
      checkDueDate(p, { due_date, task_type, repeat_days });
      checkCategory(p, category);
      if (status === 'in_tests' && p.kind !== 'personal') throw new Error(`"${p.name}" is a work project: 'in_tests' is only for personal-project tasks.`);
      if (status && status !== 'not_started' && task_type === 'meeting') throw new Error('A meeting has no status other than not_started.');
      const ver = version ? await resolveVersion(version, p) : null;
      if (ver) checkVersionTask({ task_type, repeat_days, due_date, estimate_hours });
      const isMtg = task_type === 'meeting';
      const who = isMtg ? null : assignee?.trim() || null;
      const now = nowIso();
      const [row] = await rest('POST', 'tasks', {
        id: uuid(),
        user_id: await userId(),
        title,
        description: description ?? null,
        project_id: p.id,
        due_date: due_date ?? null,
        status: status === 'in_tests' ? 'in_progress' : status ?? 'not_started',
        in_tests: status === 'in_tests',
        created_at: now,
        updated_at: now,
        total_time_seconds: 0,
        estimate_hours: task_type === 'meeting' || who ? null : estimate_hours ?? null,
        category: task_type === 'meeting' || who ? null : await resolveCategory(category ?? null),
        assignee: who,
        task_type: task_type ?? 'task',
        start_time: task_type === 'meeting' ? start_time : null,
        end_time: task_type === 'meeting' ? end_time : null,
        repeat_days: repeat_days ?? null,
        start_date: task_type === 'meeting' || repeat_days ? null : start_date ?? null,
        lead_days: task_type === 'meeting' || !repeat_days ? null : lead_days ?? null,
        checklist: checklist ? toChecklist(checklist) : null,
        waiting_on: isMtg ? null : waiting_on || null,
        waiting_until: isMtg || !waiting_on ? null : waiting_until ?? null,
        needs_minutes: isMtg ? needs_minutes ?? null : null,
        prep_hours: isMtg && prep_hours ? prep_hours : null,
        phase_id: !isMtg && phase_id ? (await checkPhase(phase_id, p.id)).id : null,
        version_id: ver?.id ?? null,
        created_by: 'claude',
      });
      return showTask(row);
    })
  );

  server.registerTool(
    'update_task',
    {
      description: 'Update a task: title, description, status, due date, estimate, category, week pin, project, checklist (whole list), waiting-on, meeting minutes/preparation, or its phase (managed projects). Tasks cannot be deleted; use status "cancelled" instead. To tick or add single checklist items use edit_checklist.',
      inputSchema: {
        task_id: z.string(),
        title: z.string().optional(),
        description: z.string().nullable().optional(),
        status: z.enum(STATUSES_P).optional().describe(STATE_HELP),
        due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional().describe('YYYY-MM-DD, or null to clear'),
        project: z.string().optional().describe('Move to this project (id, name, alias or workspace folder)'),
        estimate_hours: z
          .number()
          .positive()
          .max(1000)
          .nullable()
          .optional()
          .describe(
            'Estimated hours (total), or null to clear. Same as the app: before any time is logged this sets the first estimate; once time is logged it sets revised_estimate_hours (the updated estimate used for planning) and the first estimate stays for Estimates vs actual.'
          ),
        category: categorySchema,
        task_type: z.enum(['task', 'meeting']).optional(),
        start_time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullable().optional().describe('Meetings: HH:MM'),
        end_time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullable().optional().describe('Meetings: HH:MM'),
        repeat_days: z.string().regex(/^[1-7](,[1-7])*$/).nullable().optional().describe("Weekly repeat on ISO weekdays '1,3' (meetings and tasks), or null for one-off"),
        start_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional().describe('Tasks: optional "not before" date (YYYY-MM-DD); the planner won\'t schedule it earlier'),
        lead_days: z.number().int().min(0).max(6).nullable().optional().describe('Repeating tasks: can be planned from N days before each due weekday; null = any day that week'),
        done_dates: z.string().nullable().optional().describe("Repeating tasks: occurrence dates done, 'YYYY-MM-DD,YYYY-MM-DD'"),
        pinned_week: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional().describe('Monday (YYYY-MM-DD) of the week this task must be planned in, or null to unpin'),
        checklist: checklistSchema,
        waiting_on: z.string().nullable().optional().describe('Blocked on someone else (who / what); null = it arrived'),
        waiting_until: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional().describe('Date it should arrive by'),
        needs_minutes: z.boolean().nullable().optional().describe("Meetings: 'Send minutes' follow-up (null = project default)"),
        prep_hours: z.number().min(0).max(40).nullable().optional().describe('Meetings: preparation hours (null/0 = none)'),
        phase_id: z.string().nullable().optional().describe('Managed projects: macro-plan phase (id from get_project_plan), or null to unlink'),
        assignee: z.string().max(80).nullable().optional().describe("Someone else does it (their name); null = back to the user. Someone else's tasks are reminders only (no time, planning or estimates)."),
        waits_for: z.array(z.string()).nullable().optional().describe('Ids of the tasks (same phase, mine or someone else\'s, as in the app\'s Project plans) this task waits for; [] or null = none. While any is open the task is locked: kept out of Today and Plan my week.'),
        version: versionSchema,
      },
      annotations: write,
    },
    safe(async ({ task_id, project, checklist, version, status, ...changes }) => {
      const current = await getOne('tasks', task_id);
      const patch = Object.fromEntries(Object.entries(changes).filter(([, v]) => v !== undefined));
      if (checklist !== undefined) patch.checklist = checklist ? toChecklist(checklist) : null;
      if (patch.prep_hours === 0) patch.prep_hours = null;
      if (patch.estimate_hours !== undefined) {
        const fields = estimateFields(current, patch.estimate_hours);
        delete patch.estimate_hours;
        Object.assign(patch, fields);
      }
      if (patch.category !== undefined) patch.category = await resolveCategory(patch.category);
      if (patch.waiting_on === null || patch.waiting_on === '') Object.assign(patch, { waiting_on: null, waiting_until: null });
      if (patch.assignee !== undefined) patch.assignee = patch.assignee?.trim() || null;
      const others = patch.assignee !== undefined ? !!patch.assignee : !!current.assignee?.trim();
      if (others && (changes.category || changes.estimate_hours)) throw new Error("Someone else's task: it takes no category or estimate.");
      // Someone else's task: a reminder only, never planned, estimated or categorised.
      if (others) Object.assign(patch, { pinned_week: null, category: null, estimate_hours: null, revised_estimate_hours: null });
      if (patch.waits_for !== undefined) {
        const ids = [...new Set(patch.waits_for ?? [])].filter((x) => x !== task_id);
        for (const id of ids) {
          const dep = await getOne('tasks', id);
          if (dep.project_id !== current.project_id) throw new Error(`"${dep.title}" is in another project: a task can only wait for tasks of its own phase.`);
          // Same rule as the app (Project plans): only tasks of the same phase.
          if ((dep.phase_id ?? null) !== ((patch.phase_id !== undefined ? patch.phase_id : current.phase_id) ?? null)) throw new Error(`"${dep.title}" is in another phase: a task can only wait for tasks of its own phase.`);
        }
        patch.waits_for = ids.length ? ids.join(',') : null;
      }
      const target = project ? await resolveProject(project) : (await listProjects()).find((p) => p.id === current.project_id);
      if (project) patch.project_id = target.id;
      if (patch.due_date && target) checkDueDate(target, { ...current, ...patch });
      if (target) checkCategory(target, patch.category);
      // Moving a task into a personal project drops its category (categories are work-only).
      if (target?.kind === 'personal' && current.category) patch.category = null;
      if (status === 'in_tests') {
        if (target?.kind !== 'personal') throw new Error("'in_tests' is only for personal-project tasks.");
        if (current.task_type === 'meeting') throw new Error('A meeting cannot be in_tests.');
        Object.assign(patch, { status: 'in_progress', in_tests: true });
      } else if (status !== undefined) Object.assign(patch, { status, in_tests: false });
      else if (current.in_tests && target?.kind !== 'personal') patch.in_tests = false;
      if (version === null) patch.version_id = null;
      else if (version !== undefined) {
        const ver = await resolveVersion(version, target);
        checkVersionTask({ ...current, ...patch });
        patch.version_id = ver.id;
      } else if (project && target.id !== current.project_id && current.version_id) patch.version_id = null; // a version belongs to one project
      if (patch.phase_id) await checkPhase(patch.phase_id, target.id);
      else if (project && target.id !== current.project_id && patch.phase_id === undefined) patch.phase_id = null; // a phase belongs to one project
      const [row] = await rest('PATCH', `tasks?id=eq.${enc(task_id)}&user_id=eq.${await userId()}`, { ...patch, updated_at: nowIso() });
      return showTask(row);
    })
  );

  server.registerTool(
    'list_versions',
    {
      description:
        "List the versions of João's PERSONAL projects (e.g. Progresso) with their tasks. A version = name + one expected delivery date + who set it (delivery_source: 'me' = João, 'claude' = a prediction) + active (being worked on now: shown on the app's kanban board). tasks_open (not done), tasks_in_tests and tasks_done count its tasks; each version lists its task ids, titles and status. " + STATE_HELP + " backlog = the project's tasks not in any version yet.",
      inputSchema: {
        project: z.string().optional().describe('Personal project id, name, alias or workspace folder (default: all personal projects)'),
        active_only: z.boolean().optional().describe('Only active versions'),
      },
      annotations: readOnly,
    },
    safe(async ({ project, active_only }) => {
      const uid = await userId();
      const projects = (await listProjects()).filter((p) => p.kind === 'personal' && !p.is_closed);
      const chosen = project ? [await resolveProject(project)] : projects;
      const out = [];
      for (const p of chosen) {
        if (p.kind !== 'personal') throw new Error(`"${p.name}" is a work project: versions are only for personal projects.`);
        const [versions, tasks] = await Promise.all([
          rest('GET', `project_versions?user_id=eq.${uid}&project_id=eq.${enc(p.id)}&select=*&order=delivery_date.asc.nullslast,sort.asc`),
          rest('GET', `tasks?user_id=eq.${uid}&project_id=eq.${enc(p.id)}&task_type=eq.task&status=neq.cancelled&select=id,title,status,in_tests,version_id,created_by&order=created_at.asc`),
        ]);
        const state = (t) => (t.in_tests && t.status === 'in_progress' ? 'in_tests' : t.status);
        const brief = (t) => ({ id: t.id, title: t.title, status: state(t) });
        const ids = new Set(versions.map((v) => v.id));
        out.push({
          project: p.name,
          versions: versions
            .filter((v) => !active_only || v.active)
            .map(({ user_id, ...v }) => {
              const list = tasks.filter((t) => t.version_id === v.id);
              return { ...v, tasks_open: list.filter((t) => t.status !== 'done').length, tasks_in_tests: list.filter((t) => state(t) === 'in_tests').length, tasks_done: list.filter((t) => t.status === 'done').length, tasks: list.map(brief) };
            }),
          backlog: tasks.filter((t) => !t.version_id || !ids.has(t.version_id)).map(brief),
        });
      }
      return out;
    })
  );

  server.registerTool(
    'create_version',
    {
      description:
        "Create a version in a PERSONAL project (e.g. Progresso). Delivery date is optional: João sets it himself in the app, or you predict it from the workload (then delivery_source is 'claude'). Versions cannot be deleted; set active false to park one.",
      inputSchema: {
        project: z.string().describe('Personal project id, name, alias or workspace folder'),
        name: z.string().min(1).max(60).describe("e.g. 'v1.2'"),
        delivery_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional().describe('Expected delivery, YYYY-MM-DD'),
        delivery_source: z.enum(['me', 'claude']).optional().describe("Who set the date. Default 'claude' (you predicted it); use 'me' only when João told you the date."),
        active: z.boolean().optional().describe('Being worked on now (shown on the kanban board). Default true'),
      },
      annotations: write,
    },
    safe(async ({ project, name, delivery_date, delivery_source, active }) => {
      const p = await resolveProject(project);
      if (p.kind !== 'personal') throw new Error(`"${p.name}" is a work project: versions are only for personal projects.`);
      const uid = await userId();
      const existing = await rest('GET', `project_versions?user_id=eq.${uid}&project_id=eq.${enc(p.id)}&select=name`);
      if (existing.some((v) => v.name.toLowerCase() === name.trim().toLowerCase())) throw new Error(`Version "${name}" already exists in ${p.name}`);
      const now = nowIso();
      const [row] = await rest('POST', 'project_versions', {
        id: uuid(),
        user_id: uid,
        project_id: p.id,
        name: name.trim(),
        delivery_date: delivery_date ?? null,
        delivery_source: delivery_source ?? (delivery_date ? 'claude' : 'me'),
        active: active ?? true,
        sort: Date.now() % 1_000_000_000,
        created_by: 'claude',
        created_at: now,
        updated_at: now,
      });
      const { user_id, ...v } = row;
      return v;
    })
  );

  server.registerTool(
    'update_version',
    {
      description:
        "Update a version: rename it, set its expected delivery date (predicted from the workload; update it whenever João replans, and say which date you changed) or mark it active/inactive. Setting delivery_date marks delivery_source 'claude' unless you pass 'me' (only when João told you the date). Never overwrite a date João set himself (delivery_source 'me') unless he asked you to.",
      inputSchema: {
        version_id: z.string(),
        name: z.string().min(1).max(60).optional(),
        delivery_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional().describe('YYYY-MM-DD, or null to clear'),
        delivery_source: z.enum(['me', 'claude']).optional(),
        active: z.boolean().optional(),
      },
      annotations: write,
    },
    safe(async ({ version_id, name, delivery_date, delivery_source, active }) => {
      const current = await getOne('project_versions', version_id);
      const patch = {};
      if (name !== undefined) patch.name = name.trim();
      if (active !== undefined) patch.active = active;
      if (delivery_date !== undefined) {
        patch.delivery_date = delivery_date;
        patch.delivery_source = delivery_source ?? 'claude';
      } else if (delivery_source !== undefined) patch.delivery_source = delivery_source;
      if (!Object.keys(patch).length) return (({ user_id, ...v }) => v)(current);
      const [row] = await rest('PATCH', `project_versions?id=eq.${enc(version_id)}&user_id=eq.${await userId()}`, { ...patch, updated_at: nowIso() });
      const { user_id, ...v } = row;
      return v;
    })
  );

  server.registerTool(
    'move_meeting_week',
    {
      description:
        "Move ONE week's occurrence of a repeating meeting (or repeating task) to another day, or skip that week, without changing the rest of the series. Example: a Friday meeting moved to Wednesday this week. Its 'Send minutes' / 'Prepare' follow-ups move with it. Use to: 'back' to undo. The task's moved_dates field lists the changes as 'usual>new' pairs ('usual>' = skipped).",
      inputSchema: {
        task_id: z.string(),
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe("That week's usual date (e.g. the Friday), or the day it was already moved to"),
        to: z
          .string()
          .regex(/^(\d{4}-\d{2}-\d{2}|skip|back)$/)
          .describe("New day (YYYY-MM-DD), 'skip' to cancel just that week, or 'back' to put it back on its usual day"),
      },
      annotations: write,
    },
    safe(async ({ task_id, date, to }) => {
      const uid = await userId();
      const t = await getOne('tasks', task_id);
      if (!t.repeat_days || !t.due_date) throw new Error('This is not a repeating meeting or task. Change its due_date instead.');
      if (t.status === 'done' || t.status === 'cancelled') throw new Error(`This series is ${t.status}.`);
      const moves = parseMoves(t.moved_dates);
      const original = onUsualDay(t, date) ? date : [...moves].find(([from, d]) => d === date && onUsualDay(t, from))?.[0];
      if (!original) throw new Error(`${date} is not one of this series' days (${t.repeat_days} ISO weekdays from ${t.due_date}).`);
      if (to === 'back' || to === original) moves.delete(original);
      else moves.set(original, to === 'skip' ? '' : to);
      const moved_dates = formatMoves(moves);
      const [row] = await rest('PATCH', `tasks?id=eq.${enc(task_id)}&user_id=eq.${uid}`, { moved_dates, updated_at: nowIso() });
      if (t.task_type === 'meeting') {
        const ids = ['minutes', 'prep'].map((k) => enc(`${task_id}:${k}`)).join(',');
        await rest('PATCH', `tasks?id=in.(${ids})&user_id=eq.${uid}&repeat_days=not.is.null`, { moved_dates, updated_at: nowIso() });
      }
      const now = moves.has(original) ? moves.get(original) || 'skipped' : original;
      return { task: showTask(row), week_of: original, now_on: now };
    })
  );

  server.registerTool(
    'list_ideas',
    {
      description:
        "List João's ideas (things captured but not yet planned as tasks). By default only open ideas; ideas marked done (already built) are hidden unless status is 'done' or 'all'. Default order: by priority (1 = do first), then the unranked ones, newest first. Each idea has effort ('quick_win' / 'long_view' / null), priority (number or null) and done_at (null = open).",
      inputSchema: {
        project: z.string().optional().describe('Project id, name, alias or workspace folder'),
        effort: z.enum(['quick_win', 'long_view', 'none']).optional().describe("Only ideas with this effort tag ('none' = not tagged yet)"),
        order: z.enum(['priority', 'newest']).optional().describe('Default: priority'),
        status: z.enum(['open', 'done', 'all']).optional().describe("Default 'open'. 'done' = only ideas already marked done; 'all' = both"),
      },
      annotations: readOnly,
    },
    safe(async ({ project, effort, order, status }) => {
      let q = `ideas?user_id=eq.${await userId()}&select=*&order=${order === 'newest' ? 'created_at.desc' : 'priority.asc.nullslast,created_at.desc'}`;
      if ((status ?? 'open') === 'open') q += '&done_at=is.null';
      else if (status === 'done') q += '&done_at=not.is.null';
      if (project) q += `&project_id=eq.${enc((await resolveProject(project)).id)}`;
      if (effort) q += effort === 'none' ? '&effort=is.null' : `&effort=eq.${effort}`;
      const [ideas, projects] = await Promise.all([rest('GET', q), listProjects()]);
      const names = Object.fromEntries(projects.map((p) => [p.id, p.name]));
      return ideas.map(({ user_id, ...i }) => ({ ...i, project: i.project_id ? names[i.project_id] ?? null : null }));
    })
  );

  server.registerTool(
    'create_idea',
    {
      description: 'Save an idea. It is tagged as created by Claude in the app. Ask João for its effort and priority when it fits the conversation.',
      inputSchema: {
        title: z.string().min(1),
        body: z.string().default(''),
        project: z.string().optional().describe('Project id, name, alias or workspace folder'),
        effort: ideaEffortSchema,
        priority: ideaPrioritySchema,
      },
      annotations: write,
    },
    safe(async ({ title, body, project, effort, priority }) => {
      const [row] = await rest('POST', 'ideas', {
        id: uuid(),
        user_id: await userId(),
        title,
        body: body ?? '',
        project_id: project ? (await resolveProject(project)).id : null,
        created_at: nowIso(),
        created_by: 'claude',
        effort: effort ?? null,
        priority: priority ?? null,
      });
      return row;
    })
  );

  server.registerTool(
    'update_idea',
    {
      description:
        "Edit an idea: its title, body, project (null = no project), effort tag or priority, or mark it done. Use done: true once the idea is built (it is then hidden from the Ideas list, kept for the record); done: false reopens it. Ideas can't be deleted from here; João deletes them in the app.",
      inputSchema: {
        idea_id: z.string(),
        title: z.string().min(1).optional(),
        body: z.string().optional(),
        project: z.string().nullable().optional().describe('Project id, name, alias or workspace folder; null removes the project'),
        effort: ideaEffortSchema,
        priority: ideaPrioritySchema,
        done: z.boolean().optional().describe('true = mark done (already built; hidden from the list by default); false = reopen'),
      },
      annotations: write,
    },
    safe(async ({ idea_id, title, body, project, effort, priority, done }) => {
      const current = await getOne('ideas', idea_id);
      const patch = {};
      if (title !== undefined) patch.title = title;
      if (body !== undefined) patch.body = body;
      if (project !== undefined) patch.project_id = project === null ? null : (await resolveProject(project)).id;
      if (effort !== undefined) patch.effort = effort;
      if (priority !== undefined) patch.priority = priority;
      if (done !== undefined) patch.done_at = done ? current.done_at ?? nowIso() : null;
      if (!Object.keys(patch).length) throw new Error('Nothing to change: pass title, body, project, effort, priority or done.');
      const [row] = await rest('PATCH', `ideas?id=eq.${enc(idea_id)}&user_id=eq.${await userId()}`, patch);
      return row;
    })
  );

  server.registerTool(
    'edit_checklist',
    {
      description:
        "Change a task's checklist item by item: add new items, tick (check) or untick items, or remove them. Items are matched by their 1-based position or by text (case-insensitive, start of the text is enough). Returns the updated list.",
      inputSchema: {
        task_id: z.string(),
        add: z.array(z.string()).optional().describe('New items, added at the end'),
        check: z.array(z.union([z.number().int().positive(), z.string()])).optional().describe('Items to tick'),
        uncheck: z.array(z.union([z.number().int().positive(), z.string()])).optional().describe('Items to untick'),
        remove: z.array(z.union([z.number().int().positive(), z.string()])).optional().describe('Items to remove'),
      },
      annotations: write,
    },
    safe(async ({ task_id, add, check, uncheck, remove }) => {
      const task = await getOne('tasks', task_id);
      let items = parseChecklist(task.checklist);
      const find = (ref) => {
        if (typeof ref === 'number') {
          if (ref < 1 || ref > items.length) throw new Error(`No checklist item #${ref} (the list has ${items.length}).`);
          return ref - 1;
        }
        const r = ref.trim().toLowerCase();
        let i = items.findIndex((x) => x.text.toLowerCase() === r);
        if (i < 0) i = items.findIndex((x) => x.text.toLowerCase().startsWith(r));
        if (i < 0) throw new Error(`No checklist item matches "${ref}". Items: ${items.map((x, n) => `${n + 1}. ${x.text}`).join('; ') || '(none)'}`);
        return i;
      };
      for (const ref of check ?? []) items[find(ref)].done = true;
      for (const ref of uncheck ?? []) items[find(ref)].done = false;
      if (remove?.length) {
        const drop = new Set(remove.map(find));
        items = items.filter((_, i) => !drop.has(i));
      }
      for (const text of add ?? []) if (text.trim()) items.push({ text: text.trim(), done: false });
      await rest('PATCH', `tasks?id=eq.${enc(task_id)}&user_id=eq.${await userId()}`, { checklist: toChecklist(items), updated_at: nowIso() });
      return { task: task.title, checklist: items.map((x, n) => ({ n: n + 1, ...x })) };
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
      if (task?.assignee?.trim()) throw new Error(`${task.assignee} does this task: it is a reminder only, no time is logged on it.`);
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
    'list_categories',
    {
      description:
        "List the task category list (the categories tasks can pick from, in order) with how many tasks each has, and how many work tasks are still unclassified (categories are for work tasks only; personal tasks never count). Meetings count as 'Meeting' and meeting follow-ups as 'Minutes' / 'Meeting prep' without being classified. A category marked not_in_list is used on tasks but missing from the list (tidy it with rename_category or add_category).",
      inputSchema: {},
      annotations: readOnly,
    },
    safe(async () => {
      const [all, list, projects] = await Promise.all([
        rest('GET', `tasks?user_id=eq.${await userId()}&status=neq.cancelled&assignee=is.null&select=category,task_type,link_kind,project_id`),
        categoryList(),
        listProjects(),
      ]);
      const personal = new Set(projects.filter((p) => p.kind === 'personal').map((p) => p.id));
      const tasks = all.filter((t) => !personal.has(t.project_id));
      const counts = new Map(list.map((c) => [c.toLowerCase(), { category: c, tasks: 0 }]));
      let unclassified = 0;
      for (const t of tasks) {
        const c = effectiveCategory(t);
        if (!c) {
          unclassified++;
          continue;
        }
        const k = c.toLowerCase();
        if (!counts.has(k)) counts.set(k, { category: c, tasks: 0, ...(c === 'Meeting' && !t.category ? {} : { not_in_list: true }) });
        counts.get(k).tasks++;
      }
      return { categories: [...counts.values()], unclassified_tasks: unclassified };
    })
  );

  server.registerTool(
    'add_category',
    {
      description: 'Add a category to the task category list (no-op if it is already there, ignoring case).',
      inputSchema: { name: z.string().min(1).max(60) },
      annotations: write,
    },
    safe(async ({ name }) => {
      const clean = cleanCategory(name);
      if (!clean) throw new Error('Pass a name.');
      const list = await categoryList();
      const existing = list.find((c) => sameCategory(c, clean));
      if (existing) return { category: existing, added: false, categories: list };
      const next = [...list, clean];
      await saveCategoryList(next);
      return { category: clean, added: true, categories: next };
    })
  );

  server.registerTool(
    'rename_category',
    {
      description:
        'Rename a category everywhere: in the category list and on every task that has it. Renaming to a name that already exists merges the two categories. Also works for a category used on tasks but missing from the list (it gets added under the new name). Returns how many tasks changed.',
      inputSchema: { from: z.string().min(1), to: z.string().min(1).max(60) },
      annotations: write,
    },
    safe(async ({ from, to }) => {
      const clean = cleanCategory(to);
      if (!clean) throw new Error('Pass the new name in `to`.');
      const list = await categoryList();
      const target = list.find((c) => sameCategory(c, clean) && !sameCategory(c, from)) ?? clean;
      const next = [];
      for (const c of list) {
        const name = sameCategory(c, from) ? target : c;
        if (!next.some((x) => sameCategory(x, name))) next.push(name);
      }
      if (!next.some((x) => sameCategory(x, target))) next.push(target);
      await saveCategoryList(next);
      const tasks_changed = await retagTasks(from, target);
      return { renamed: from, to: target, merged: target !== clean || list.some((c) => sameCategory(c, clean) && !sameCategory(c, from)), tasks_changed, categories: next };
    })
  );

  server.registerTool(
    'remove_category',
    {
      description:
        "Remove a category from the list. Tasks that had it become unclassified (to move them to another category instead, use rename_category onto that one). Only do this when João asks.",
      inputSchema: { name: z.string().min(1) },
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
    safe(async ({ name }) => {
      const list = await categoryList();
      const next = list.filter((c) => !sameCategory(c, name));
      await saveCategoryList(next);
      const tasks_unclassified = await retagTasks(name, null);
      return { removed: name, was_in_list: next.length !== list.length, tasks_unclassified, categories: next };
    })
  );

  server.registerTool(
    'get_estimate_accuracy',
    {
      description:
        "How far João's estimates are from the time he actually logged, per category and per project, over done one-off work tasks with an estimate (meetings, repeating tasks and personal projects left out, unless a personal project is named). ratio = logged / estimated (1.4 = takes 40% longer). Use it to make planning more realistic, e.g. scale a Configuration estimate by its ratio.",
      inputSchema: {
        since: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('Only tasks finished on or after this date (YYYY-MM-DD); default 90 days ago'),
        project: z.string().optional().describe('Only this project (id, name, alias or workspace folder)'),
      },
      annotations: readOnly,
    },
    safe(async ({ since, project }) => {
      const uid = await userId();
      const from = since ?? new Date(Date.now() - 90 * 86400000).toISOString().slice(0, 10);
      let q = `tasks?user_id=eq.${uid}&status=eq.done&estimate_hours=gt.0&total_time_seconds=gt.0&task_type=neq.meeting&assignee=is.null&select=id,title,project_id,category,task_type,link_kind,repeat_days,estimate_hours,total_time_seconds,updated_at`;
      if (project) q += `&project_id=eq.${enc((await resolveProject(project)).id)}`;
      const [rows, projects] = await Promise.all([rest('GET', q), listProjects()]);
      const personal = new Set(projects.filter((p) => p.kind === 'personal').map((p) => p.id));
      const oneOff = rows.filter((t) => !t.repeat_days && (project || !personal.has(t.project_id)));
      // Finished = last time logged on the task, else its last update.
      const last = new Map();
      for (let i = 0; i < oneOff.length; i += 100) {
        const ids = oneOff.slice(i, i + 100).map((t) => enc(t.id));
        const sessions = await rest('GET', `time_sessions?user_id=eq.${uid}&task_id=in.(${ids.join(',')})&select=task_id,start_time,end_time`);
        for (const s of sessions) {
          const end = s.end_time ?? s.start_time;
          if (!last.has(s.task_id) || end > last.get(s.task_id)) last.set(s.task_id, end);
        }
      }
      const names = Object.fromEntries(projects.map((p) => [p.id, p.name]));
      const tasks = oneOff
        .map((t) => ({ ...t, finished: String(last.get(t.id) ?? t.updated_at).slice(0, 10), category: effectiveCategory(t) }))
        .filter((t) => t.finished >= from);
      const round = (n) => Math.round(n * 100) / 100;
      const group = (keyOf) => {
        const m = new Map();
        for (const t of tasks) {
          const k = keyOf(t);
          const g = m.get(k) ?? { name: k, tasks: 0, estimated_hours: 0, logged_hours: 0 };
          g.tasks++;
          g.estimated_hours += Number(t.estimate_hours);
          g.logged_hours += t.total_time_seconds / 3600;
          m.set(k, g);
        }
        return [...m.values()]
          .map((g) => ({ ...g, estimated_hours: round(g.estimated_hours), logged_hours: round(g.logged_hours), ratio: round(g.logged_hours / g.estimated_hours) }))
          .sort((a, b) => b.estimated_hours - a.estimated_hours);
      };
      return {
        since: from,
        overall: group(() => 'All')[0] ?? null,
        by_category: group((t) => t.category ?? 'Not classified'),
        by_project: group((t) => names[t.project_id] ?? t.project_id),
        tasks: tasks
          .sort((a, b) => b.finished.localeCompare(a.finished))
          .map((t) => ({ id: t.id, title: t.title, project: names[t.project_id] ?? null, category: t.category, estimate_hours: Number(t.estimate_hours), logged_hours: round(t.total_time_seconds / 3600), finished: t.finished })),
      };
    })
  );

  server.registerTool(
    'set_daily_buffer',
    {
      description:
        "Set the daily buffer of Plan my week: minutes kept free each work day for unplanned work. The app's auto planner won't fill them (João can still plan into them by hand). 0 = no buffer. Takes effect the next time a plan is generated in the app.",
      inputSchema: { minutes: z.number().int().min(0).max(600) },
      annotations: write,
    },
    safe(async ({ minutes }) => {
      const uid = await userId();
      const rows = await rest('PATCH', `user_settings?user_id=eq.${uid}`, { daily_buffer_minutes: minutes, updated_at: nowIso() });
      if (!rows?.length) await rest('POST', 'user_settings', { user_id: uid, daily_buffer_minutes: minutes });
      return { daily_buffer_minutes: minutes };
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
      const tasks = ids.length
        ? await rest(
            'GET',
            `tasks?id=in.(${ids.map(enc).join(',')})&select=id,title,status,due_date,estimate_hours,revised_estimate_hours,total_time_seconds,task_type,repeat_days,moved_dates,done_dates`
          )
        : [];
      const byId = new Map(tasks.map((t) => [t.id, t]));
      // A repeating task's occurrence ticked done (done_dates) shows as done, even while the series stays open.
      const occDone = (i) =>
        !!i.occurrence && String(byId.get(i.task_id)?.done_dates ?? '').split(',').map((x) => x.trim()).includes(i.occurrence);
      const named = (i) => ({
        ...i,
        title: byId.get(i.task_id)?.title ?? '(deleted)',
        status: occDone(i) ? 'done' : byId.get(i.task_id)?.status,
      });
      // Repeating meetings moved / skipped for one week after the plan was saved.
      const moved = await rest(
        'GET',
        `tasks?user_id=eq.${uid}&task_type=eq.meeting&moved_dates=not.is.null&repeat_days=not.is.null&status=in.(not_started,in_progress)&select=id,title,status,due_date,task_type,repeat_days,moved_dates,start_time,end_time`
      );
      for (const m of moved) if (!byId.has(m.id)) byId.set(m.id, m);
      const live = withRemainingHours(withMovedMeetings(plan, moved), byId, lisbonToday());
      const [settings] = await rest('GET', `user_settings?user_id=eq.${uid}&select=daily_buffer_minutes`);
      return {
        week_start: monday,
        saved: true,
        updated_at: plan.updated_at,
        rules: plan.rules,
        daily_buffer_minutes: settings?.daily_buffer_minutes ?? null,
        note: 'Hours from today on are what is left of each task (estimate minus time logged), not the hours planned when the plan was saved.',
        days: live.days.map((x) => ({ ...x, items: x.items.map(named) })),
        overflow: live.overflow.map(named),
      };
    })
  );

  // ---------- Friday review: weekly objectives, frozen plan vs done, stale tasks ----------
  // Same logic as lib/fridayReview.ts. Objectives are free-standing for a week (Monday),
  // optionally linked to a project and to tasks; status/reason are written in the Friday review.
  const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
  const OBJ_STATUSES = ['achieved', 'in_progress', 'blocked'];

  async function objectivesBetween(fromWeek, toWeek) {
    const uid = await userId();
    const rows = await rest(
      'GET',
      `weekly_objectives?user_id=eq.${uid}&week_start=gte.${fromWeek}&week_start=lte.${toWeek}&select=*&order=week_start,sort,created_at`
    );
    return rows.map(({ user_id, ...o }) => ({ ...o, task_ids: o.task_ids ?? [] }));
  }
  async function showObjectives(list) {
    const ids = [...new Set(list.flatMap((o) => o.task_ids))];
    const [projects, tasks] = await Promise.all([
      listProjects(),
      ids.length ? rest('GET', `tasks?id=in.(${ids.map(enc).join(',')})&select=id,title,status`) : [],
    ]);
    const names = Object.fromEntries(projects.map((p) => [p.id, p.name]));
    const byId = new Map(tasks.map((t) => [t.id, t]));
    const phaseIds = [...new Set(list.map((o) => o.phase_id).filter(Boolean))];
    const phaseRows = phaseIds.length ? await rest('GET', `project_phases?id=in.(${phaseIds.map(enc).join(',')})&select=id,name`) : [];
    const phaseNames = Object.fromEntries(phaseRows.map((p) => [p.id, p.name]));
    return list.map(({ user_id, ...o }) => {
      const linked = o.task_ids.map((id) => byId.get(id) ?? { id, title: '(deleted task)', status: null });
      const counted = linked.filter((t) => t.status && t.status !== 'cancelled');
      return {
        ...o,
        project: names[o.project_id] ?? null,
        phase: phaseNames[o.phase_id] ?? null,
        tasks: linked,
        progress: { done: counted.filter((t) => t.status === 'done').length, total: counted.length },
      };
    });
  }
  async function checkTaskIds(ids) {
    if (!ids?.length) return [];
    const uniq = [...new Set(ids)];
    const found = await rest('GET', `tasks?id=in.(${uniq.map(enc).join(',')})&user_id=eq.${await userId()}&select=id`);
    const missing = uniq.filter((id) => !found.some((t) => t.id === id));
    if (missing.length) throw new Error(`No task with id ${missing.join(', ')}`);
    return uniq;
  }

  server.registerTool(
    'list_objectives',
    {
      description:
        "List João's weekly objectives (set in the app's Friday review), with their project, linked tasks, progress (linked tasks done of total, cancelled not counted), and the Friday review colour (status 'achieved' = green / 'in_progress' = yellow, under way with a reason / 'blocked' = red, blocked or not started / null = not reviewed) and reason. Default: this week and the next two.",
      inputSchema: {
        week_start: dateSchema.optional().describe('Any date in the first week (YYYY-MM-DD); default today'),
        weeks: z.number().int().min(1).max(8).optional().describe('How many weeks from there (default 3)'),
      },
      annotations: readOnly,
    },
    safe(async ({ week_start, weeks = 3 }) => {
      const from = mondayOf(week_start ?? lisbonToday());
      return { from_week: from, weeks, objectives: await showObjectives(await objectivesBetween(from, addDays(from, 7 * (weeks - 1)))) };
    })
  );

  server.registerTool(
    'create_objective',
    {
      description:
        'Add a weekly objective (e.g. "Close the traceability issue") for a week. Objectives are what the Friday plan email talks about, not single tasks. Optionally link it to a project and to tasks (ids from list_tasks).',
      inputSchema: {
        week_start: dateSchema.describe('Any date in the week (YYYY-MM-DD)'),
        title: z.string().min(1).max(200),
        project: z.string().optional().describe('Project id, name, alias or workspace folder'),
        phase_id: z.string().optional().describe("Managed projects: the macro-plan phase this objective advances (from get_project_plan); shown in the plan email"),
        task_ids: z.array(z.string()).optional(),
      },
      annotations: write,
    },
    safe(async ({ week_start, title, project, phase_id, task_ids }) => {
      const uid = await userId();
      const ph = phase_id ? await checkPhase(phase_id) : null;
      const p = project ? await resolveProject(project) : ph ? await getOne('projects', ph.project_id) : null;
      if (ph && ph.project_id !== p.id) throw new Error(`Phase "${ph.name}" belongs to another project.`);
      const now = nowIso();
      const [row] = await rest('POST', 'weekly_objectives', {
        id: uuid(),
        user_id: uid,
        week_start: mondayOf(week_start),
        title: title.trim(),
        project_id: p?.id ?? null,
        phase_id: ph?.id ?? null,
        task_ids: await checkTaskIds(task_ids),
        sort: Date.now() % 1_000_000_000,
        created_by: 'claude',
        created_at: now,
        updated_at: now,
      });
      return (await showObjectives([row]))[0];
    })
  );

  server.registerTool(
    'update_objective',
    {
      description:
        "Change a weekly objective: title, week, project, linked tasks, or its Friday review colour (status 'achieved' = green, 'in_progress' = yellow, 'blocked' = red, or null) and the reason for yellow/red, which goes in the email. Objectives can't be deleted from here (João can in the app).",
      inputSchema: {
        id: z.string(),
        title: z.string().min(1).max(200).optional(),
        week_start: dateSchema.optional().describe('Move it to the week of this date'),
        project: z.string().nullable().optional().describe('Project id/name/alias, or null to unlink'),
        phase_id: z.string().nullable().optional().describe('Managed projects: phase it advances, or null to unlink'),
        task_ids: z.array(z.string()).optional().describe('Replaces the whole list of linked tasks'),
        add_task_ids: z.array(z.string()).optional(),
        remove_task_ids: z.array(z.string()).optional(),
        status: z.enum(OBJ_STATUSES).nullable().optional(),
        reason: z.string().max(500).nullable().optional(),
      },
      annotations: write,
    },
    safe(async ({ id, title, week_start, project, phase_id, task_ids, add_task_ids, remove_task_ids, status, reason }) => {
      const current = await getOne('weekly_objectives', id);
      const patch = {};
      if (title !== undefined) patch.title = title.trim();
      if (week_start !== undefined) patch.week_start = mondayOf(week_start);
      if (project !== undefined) patch.project_id = project === null ? null : (await resolveProject(project)).id;
      if (task_ids !== undefined || add_task_ids || remove_task_ids) {
        let list = task_ids ?? current.task_ids ?? [];
        list = [...list, ...(add_task_ids ?? [])].filter((x) => !(remove_task_ids ?? []).includes(x));
        patch.task_ids = await checkTaskIds(list);
      }
      if (status !== undefined) patch.status = status;
      if (reason !== undefined) patch.reason = reason?.trim() || null;
      if (status === 'achieved' && reason === undefined) patch.reason = null;
      const [row] = await rest('PATCH', `weekly_objectives?id=eq.${enc(id)}&user_id=eq.${await userId()}`, { ...patch, updated_at: nowIso() });
      return (await showObjectives([row]))[0];
    })
  );

  // Builds the input for lib/planEmail.ts (shared as ./planEmail.mjs).
  async function planEmailInput(week) {
    const uid = await userId();
    const nextWeeks = [addDays(week, 7), addDays(week, 14)];
    const [list, projects, phases, plans] = await Promise.all([
      objectivesBetween(week, addDays(week, 14)),
      listProjects(),
      rest('GET', `project_phases?user_id=eq.${uid}&select=id,name`),
      rest('GET', `week_plans?user_id=eq.${uid}&week_start=in.(${nextWeeks.join(',')})&select=week_start,days`),
    ]);
    const ids = [...new Set(plans.flatMap((p) => p.days.flatMap((d) => d.items.map((i) => i.task_id))))];
    const tasks = ids.length
      ? await rest('GET', `tasks?id=in.(${ids.map(enc).join(',')})&select=id,project_id,category,task_type,link_kind`)
      : [];
    const proj = new Map(projects.map((p) => [p.id, p]));
    const phaseNames = Object.fromEntries(phases.map((p) => [p.id, p.name]));
    const byId = new Map(tasks.map((t) => [t.id, t]));
    return {
      weekStart: week,
      objectives: list,
      plans: Object.fromEntries(plans.map((p) => [p.week_start, p.days])),
      projectName: (id) => (id ? proj.get(id)?.name ?? null : null),
      phaseName: (id) => (id ? phaseNames[id] ?? null : null),
      isWorkProject: (id) => proj.get(id)?.kind !== 'personal',
      task: (id) => {
        const t = byId.get(id);
        return t ? { project_id: t.project_id, category: effectiveCategory(t), meeting: t.task_type === 'meeting' } : undefined;
      },
    };
  }

  server.registerTool(
    'get_plan_email',
    {
      description:
        "The Friday plan email body in Portuguese, as the app's Friday review builds it: 'Plano da semana N' with each objective lit 🟢 done / 🟡 in progress / 🔴 blocked (plus the reason), then the objectives for the next 2 weeks by ISO week number, then a Monday-Friday highlight per day for those 2 weeks from the saved week plans (project + type of work, e.g. 'AQS testes'). text uses emoji for the colours; html uses Outlook highlights. Nothing is sent.",
      inputSchema: { week_start: dateSchema.optional().describe('Any date in the week being reviewed; default this week') },
      annotations: readOnly,
    },
    safe(async ({ week_start }) => {
      const week = mondayOf(week_start ?? lisbonToday());
      const input = await planEmailInput(week);
      return { week_start: week, text: planEmailText(input), html: planEmailHtml(input) };
    })
  );

  server.registerTool(
    'get_plan_vs_done',
    {
      description:
        "Compare a week's frozen plan (the baseline: the plan as it stood when the week started, or as first saved if made during the week) with what was really done: planned and done, planned and not done, done but not planned (work tasks finished that week). Meetings are left out. Includes hours planned and logged that week per task.",
      inputSchema: { week_start: dateSchema.optional().describe('Any date in the week; default this week') },
      annotations: readOnly,
    },
    safe(async ({ week_start }) => {
      const uid = await userId();
      const week = mondayOf(week_start ?? lisbonToday());
      const [base] = await rest('GET', `week_plan_baselines?user_id=eq.${uid}&week_start=eq.${week}&select=*`);
      if (!base) return { week_start: week, baseline: false, message: 'No plan was saved for this week, so there is nothing to compare.' };
      const fromIso = lisbonMidnightIso(week);
      const toIso = lisbonMidnightIso(addDays(week, 7));
      const planned = new Map();
      for (const item of [...base.days.flatMap((d) => d.items ?? []), ...(base.overflow ?? [])]) {
        if (item.meeting || item.excluded) continue;
        const p = planned.get(item.task_id) ?? { hours: 0, occurrences: [] };
        p.hours += item.hours;
        if (item.occurrence) p.occurrences.push(item.occurrence);
        planned.set(item.task_id, p);
      }
      const ids = [...planned.keys()];
      const [plannedTasks, finished, sessions, projects] = await Promise.all([
        ids.length ? rest('GET', `tasks?id=in.(${ids.map(enc).join(',')})&select=id,title,status,project_id,task_type,repeat_days,done_dates,completed_at`) : [],
        rest('GET', `tasks?user_id=eq.${uid}&completed_at=gte.${enc(fromIso)}&completed_at=lt.${enc(toIso)}&select=id,title,status,project_id,task_type,repeat_days,done_dates,completed_at`),
        rest('GET', `time_sessions?user_id=eq.${uid}&start_time=gte.${enc(fromIso)}&start_time=lt.${enc(toIso)}&task_id=not.is.null&select=task_id,duration_seconds`),
        listProjects(),
      ]);
      const proj = new Map(projects.map((p) => [p.id, p]));
      const byId = new Map([...plannedTasks, ...finished].map((t) => [t.id, t]));
      const logged = new Map();
      for (const s of sessions) logged.set(s.task_id, (logged.get(s.task_id) ?? 0) + (s.duration_seconds ?? 0));
      const round = (h) => Math.round(h * 100) / 100;
      const row = (id, hours) => {
        const t = byId.get(id);
        return { task_id: id, title: t?.title ?? '(deleted task)', project: proj.get(t?.project_id)?.name ?? null, status: t?.status ?? null, planned_hours: round(hours), logged_hours: round((logged.get(id) ?? 0) / 3600) };
      };
      const out = { planned_and_done: [], planned_not_done: [], done_not_planned: [] };
      for (const [id, p] of planned) {
        const t = byId.get(id);
        if (t?.task_type === 'meeting') continue;
        let done;
        if (t?.repeat_days && p.occurrences.length) {
          const ticked = new Set(String(t.done_dates ?? '').split(',').map((x) => x.trim()).filter(Boolean));
          done = p.occurrences.every((d) => ticked.has(d));
        } else done = !!t?.completed_at && new Date(t.completed_at) < new Date(toIso);
        (done ? out.planned_and_done : out.planned_not_done).push(row(id, p.hours));
      }
      for (const t of finished) {
        if (planned.has(t.id) || t.task_type === 'meeting' || proj.get(t.project_id)?.kind === 'personal') continue;
        out.done_not_planned.push(row(t.id, 0));
      }
      return {
        week_start: week,
        baseline: true,
        frozen_at: base.frozen_at,
        summary: `${out.planned_and_done.length} of ${out.planned_and_done.length + out.planned_not_done.length} planned tasks done; ${out.done_not_planned.length} done but not planned`,
        ...out,
      };
    })
  );

  async function staleTasks() {
    const uid = await userId();
    const [settings] = await rest('GET', `user_settings?user_id=eq.${uid}&select=stale_after_days`);
    const days = settings?.stale_after_days ?? 14;
    const today = lisbonToday();
    const thisWeek = mondayOf(today);
    const cutoff = Date.now() - days * 86_400_000;
    const cutoffIso = new Date(cutoff).toISOString();
    const [projects, open, plans, openIds] = await Promise.all([
      listProjects(),
      rest('GET', `tasks?user_id=eq.${uid}&status=in.(not_started,in_progress)&task_type=eq.task&repeat_days=is.null&assignee=is.null&created_at=lt.${enc(cutoffIso)}&updated_at=lt.${enc(cutoffIso)}&select=*`),
      rest('GET', `week_plans?user_id=eq.${uid}&week_start=gte.${thisWeek}&select=days`),
      rest('GET', `tasks?user_id=eq.${uid}&status=in.(not_started,in_progress)&select=id`),
    ]);
    const work = new Map(projects.filter((p) => p.kind !== 'personal' && !p.is_closed).map((p) => [p.id, p]));
    // Locked = waits for another task that is still open (same as the app): not stale.
    const stillOpen = new Set(openIds.map((r) => r.id));
    const locked = (t) => (t.waits_for ?? '').split(',').some((id) => stillOpen.has(id.trim()));
    const plannedIds = new Set(plans.flatMap((p) => p.days.flatMap((d) => d.items.filter((i) => !i.excluded && !i.meeting).map((i) => i.task_id))));
    const candidates = open.filter(
      (t) =>
        work.has(t.project_id) &&
        !(t.due_date && t.due_date >= today) &&
        !(t.pinned_week && t.pinned_week >= thisWeek) &&
        !(t.waiting_on && t.waiting_until && t.waiting_until >= today) &&
        !t.assignee?.trim() &&
        !locked(t) &&
        !plannedIds.has(t.id)
    );
    const sessions = candidates.length
      ? await rest('GET', `time_sessions?task_id=in.(${candidates.map((t) => enc(t.id)).join(',')})&select=task_id,start_time,end_time`)
      : [];
    const lastSession = new Map();
    for (const s of sessions) {
      const at = s.end_time ?? s.start_time;
      if (!lastSession.has(s.task_id) || new Date(at) > new Date(lastSession.get(s.task_id))) lastSession.set(s.task_id, at);
    }
    const stale = candidates
      .map((t) => {
        const s = lastSession.get(t.id);
        const lastTouched = s && new Date(s) > new Date(t.updated_at) ? s : t.updated_at;
        return { t, lastTouched };
      })
      .filter(({ lastTouched }) => new Date(lastTouched).getTime() <= cutoff)
      .sort((a, b) => new Date(a.lastTouched) - new Date(b.lastTouched))
      .map(({ t, lastTouched }) => ({
        id: t.id,
        title: t.title,
        project: work.get(t.project_id)?.name ?? null,
        status: t.status,
        due_date: t.due_date,
        created_at: t.created_at,
        last_touched: lastTouched,
        days_untouched: Math.floor((Date.now() - new Date(lastTouched).getTime()) / 86_400_000),
      }));
    return { stale_after_days: days, stale };
  }

  server.registerTool(
    'list_stale_tasks',
    {
      description:
        "Stale tasks, as in the app's Friday review: open tasks in work projects (never personal), created and last touched (changed or time logged) more than stale_after_days ago (default 14), with no due date or one already passed. Left out: meetings, repeating tasks, tasks pinned to this week or later, waiting on someone with a future date, and tasks in a saved plan of this week or later. João decides on each with review_stale_task, ideally before planning next week.",
      inputSchema: {},
      annotations: readOnly,
    },
    safe(async () => staleTasks())
  );

  server.registerTool(
    'review_stale_task',
    {
      description:
        "Record João's decision on a stale task: 'keep' (stays as is; its clock restarts), 'plan_next_week' (pinned to next week), 'due_date' (give it a date, pass due_date), or 'drop' (cancelled). To break it down, create the smaller tasks with create_task and then drop or keep this one.",
      inputSchema: {
        task_id: z.string(),
        decision: z.enum(['keep', 'plan_next_week', 'due_date', 'drop']),
        due_date: dateSchema.optional().describe("Needed for 'due_date'"),
      },
      annotations: write,
    },
    safe(async ({ task_id, decision, due_date }) => {
      const t = await getOne('tasks', task_id);
      const patch = {};
      if (decision === 'plan_next_week') patch.pinned_week = addDays(mondayOf(lisbonToday()), 7);
      if (decision === 'drop') patch.status = 'cancelled';
      if (decision === 'due_date') {
        if (!due_date) throw new Error("Pass due_date (YYYY-MM-DD) with decision 'due_date'.");
        patch.due_date = due_date;
      }
      const [row] = await rest('PATCH', `tasks?id=eq.${enc(task_id)}&user_id=eq.${await userId()}`, { ...patch, updated_at: nowIso() });
      return { decision, task: { id: row.id, title: row.title, status: row.status, due_date: row.due_date, pinned_week: row.pinned_week }, was: { status: t.status, due_date: t.due_date } };
    })
  );

  server.registerTool(
    'set_stale_threshold',
    {
      description: 'Set after how many days untouched a work task counts as stale in the Friday review (default 14).',
      inputSchema: { days: z.number().int().min(1).max(365) },
      annotations: write,
    },
    safe(async ({ days }) => {
      const uid = await userId();
      const rows = await rest('PATCH', `user_settings?user_id=eq.${uid}`, { stale_after_days: days, updated_at: nowIso() });
      if (!rows?.length) await rest('POST', 'user_settings', { user_id: uid, stale_after_days: days });
      return { stale_after_days: days };
    })
  );

  // ---------- Project management: managed projects, phases, risk, next action ----------
  // Same logic as lib/projectPlan.ts. A project is "managed" when João is its project manager
  // and there is a project to manage; phases (project_phases) have a required target date and
  // aren't ordered; tasks and objectives link to a phase with phase_id.
  const isOpenTask = (t) => t.status === 'not_started' || t.status === 'in_progress';
  const round2 = (h) => Math.round(h * 100) / 100;

  async function checkPhase(id, projectId) {
    const ph = await getOne('project_phases', id);
    if (projectId && ph.project_id !== projectId) throw new Error(`Phase "${ph.name}" belongs to another project.`);
    return ph;
  }

  async function workSettings() {
    const [row] = await rest('GET', `user_settings?user_id=eq.${await userId()}&select=work_hours_per_day,work_days,days_off,daily_buffer_minutes`);
    return {
      hoursPerDay: row?.work_hours_per_day == null ? 7.5 : Number(row.work_hours_per_day),
      workDays: row?.work_days ?? [1, 2, 3, 4, 5],
      daysOff: new Set(row?.days_off ?? []),
      bufferMinutes: row?.daily_buffer_minutes == null ? 30 : Number(row.daily_buffer_minutes),
    };
  }

  // Same as capacityBetween in lib/projectPlan.ts.
  function capacityBetween(settings, meetings, fromKey, toKey) {
    if (toKey < fromKey) return 0;
    const buffer = Math.max(0, settings.bufferMinutes / 60);
    let total = 0;
    for (let key = fromKey, i = 0; key <= toKey && i < 800; key = addDays(key, 1), i++) {
      const js = new Date(key + 'T12:00:00Z').getUTCDay();
      if (!settings.workDays.includes(js === 0 ? 7 : js) || isHoliday(key) || settings.daysOff.has(key)) continue;
      let hours = settings.hoursPerDay - Math.min(buffer, settings.hoursPerDay);
      for (const m of meetings) {
        const on = m.repeat_days ? m.status !== 'done' && meetingOn(m, key) : m.due_date === key;
        if (on) hours -= hoursBetween(m.start_time, m.end_time);
      }
      total += Math.max(0, hours);
    }
    return round2(total);
  }

  const hoursLeftOf = (t) => (currentEstimate(t) == null ? null : Math.max(0, round2(currentEstimate(t) - (t.total_time_seconds ?? 0) / 3600)));
  const RISK_TEXT = { done: 'done', ok: 'on track', tight: 'tight', at_risk: 'at risk', overdue: 'date passed', no_tasks: 'no tasks linked' };

  // Everything get_project_plan needs, read once.
  async function planContext() {
    const uid = await userId();
    const [projects, phases, tasks, settings] = await Promise.all([
      listProjects(),
      rest('GET', `project_phases?user_id=eq.${uid}&select=*&order=target_date,sort`),
      rest('GET', `tasks?user_id=eq.${uid}&status=neq.cancelled&select=id,title,project_id,status,task_type,repeat_days,due_date,start_time,end_time,moved_dates,estimate_hours,revised_estimate_hours,total_time_seconds,waiting_on,waiting_until,phase_id,assignee,waits_for`),
      workSettings(),
    ]);
    return { projects, phases: applyPmSpan(phases), tasks, settings };
  }

  // Same as isPmPhase / applyPmPhaseSpan in lib/projectPlan.ts (flip PM_SPANS_PROJECT to give it its own date).
  const PM_SPANS_PROJECT = true;
  const isPmPhase = (p) => !p.parent_id && String(p.name).trim().toLowerCase() === 'project management';
  function applyPmSpan(list) {
    if (!PM_SPANS_PROJECT) return list;
    return list.map((p) => {
      if (!isPmPhase(p)) return p;
      const last = list.filter((x) => x.project_id === p.project_id && x.id !== p.id).reduce((m, x) => (x.target_date > m ? x.target_date : m), '');
      return last && last > p.target_date ? { ...p, target_date: last } : p;
    });
  }

  // Same as phaseStatuses in lib/projectPlan.ts.
  function phaseStatus(ph, ctx, today) {
    const projectsById = new Map(ctx.projects.map((p) => [p.id, p]));
    const phasesById = new Map(ctx.phases.map((p) => [p.id, p]));
    const isWork = (pid) => projectsById.get(pid)?.kind === 'work' && !projectsById.get(pid)?.is_closed;
    const meetings = ctx.tasks.filter((t) => t.task_type === 'meeting' && isWork(t.project_id));
    const work = ctx.tasks.filter((t) => t.task_type !== 'meeting' && !t.repeat_days && !t.assignee?.trim());
    // A phase's work includes the tasks of the phases inside it (any depth).
    const ids = new Set([ph.id]);
    for (let grew = true; grew; ) {
      grew = false;
      for (const p of ctx.phases) if (p.parent_id && ids.has(p.parent_id) && !ids.has(p.id)) (ids.add(p.id), (grew = true));
    }
    const linked = work.filter((t) => ids.has(t.phase_id));
    const open = linked.filter(isOpenTask);
    const remaining = round2(open.reduce((s, t) => s + (hoursLeftOf(t) ?? 0), 0));
    const capacity = capacityBetween(ctx.settings, meetings, today, ph.target_date);
    let committed = 0;
    for (const t of work) {
      if (!isOpenTask(t) || !isWork(t.project_id)) continue;
      const tp = t.phase_id ? phasesById.get(t.phase_id) : null;
      const by = tp && !tp.done && projectsById.get(tp.project_id)?.managed ? tp.target_date : t.due_date;
      if (by && by <= ph.target_date) committed += hoursLeftOf(t) ?? 0;
    }
    committed = round2(committed);
    const level = ph.done ? 'done' : (isPmPhase(ph) && PM_SPANS_PROJECT) || (Number(ph.weight) === 0 && ph.weight != null && (ph.target_date < today || linked.length === 0)) ? 'ok' : ph.target_date < today ? 'overdue' : linked.length === 0 ? 'no_tasks' : remaining > capacity ? 'at_risk' : committed > capacity ? 'tight' : 'ok';
    return {
      id: ph.id,
      parent_id: ph.parent_id ?? null,
      name: ph.name,
      target_date: ph.target_date,
      start_date: ph.start_date ?? null,
      done: !!ph.done,
      weight: ph.weight == null ? null : Number(ph.weight),
      client_pct: ph.client_pct == null ? null : Number(ph.client_pct),
      my_pct: ph.my_pct == null ? null : Number(ph.my_pct),
      risk: level,
      risk_text: RISK_TEXT[level],
      progress: { done: linked.filter((t) => t.status === 'done').length, total: linked.length },
      hours_left: remaining,
      open_tasks_without_estimate: open.filter((t) => currentEstimate(t) == null).length,
      work_hours_until_target: capacity,
      hours_due_by_target_overall: committed,
      tasks: linked.map((t) => ({ id: t.id, title: t.title, status: t.status, estimate_hours: currentEstimate(t), hours_left: hoursLeftOf(t) })),
    };
  }

  // Same as projectProgress in lib/projectPlan.ts: phases without a weight share
  // what's left of 100% evenly; % done is always typed in by João, never computed.
  function projectProgressOf(all) {
    const phases = all.filter((p) => !p.parent_id); // weights and %s live on top-level phases only
    const set = phases.filter((p) => p.weight != null);
    const unset = phases.filter((p) => p.weight == null);
    const left = Math.max(0, 100 - set.reduce((s, p) => s + Number(p.weight), 0));
    const wt = (p) => (p.weight != null ? Number(p.weight) : unset.length ? left / unset.length : 0);
    const sum = (key) => Math.round(phases.reduce((s, p) => s + (wt(p) * Number(p[key] ?? 0)) / 100, 0) * 10) / 10;
    return { client_pct: sum('client_pct'), my_pct: sum('my_pct'), weights_total: Math.round(phases.reduce((s, p) => s + wt(p), 0) * 10) / 10 };
  }

  // Same as nextActionProblem in lib/projectPlan.ts.
  function nextActionOf(p, tasks) {
    const t = p.next_action_task_id ? tasks.find((x) => x.id === p.next_action_task_id && x.project_id === p.id) : null;
    // locked = waits for another task that is still open (Project plans dependencies)
    const locked = !!t && (t.waits_for ?? '').split(',').some((id) => tasks.some((x) => x.id === id.trim() && isOpenTask(x)));
    const problem = !t ? 'missing' : !isOpenTask(t) ? 'finished' : t.waiting_on ? 'waiting' : locked ? 'locked' : null;
    return {
      task: t ? { id: t.id, title: t.title, status: t.status, waiting_on: t.waiting_on ?? null } : null,
      problem,
      flag: problem ? `${p.name} ${problem === 'missing' ? 'has nothing to do next' : problem === 'finished' ? 'next action is finished' : 'next action is waiting on someone'}` : null,
    };
  }

  server.registerTool(
    'get_project_plan',
    {
      description:
        "Project management view of the projects João manages (managed = \"I'm managing a project here\"): each one's next action (flagged when missing, finished or waiting on someone, as in the Friday review) and its macro plan: phases with target dates (not ordered), progress of linked tasks, and the deadline risk: hours left on the phase's open tasks (estimate minus logged) vs João's work hours from today to the target date (work days minus holidays, days off, meetings and the daily buffer). risk: ok / tight (everything due by that date together doesn't fit) / at_risk (the phase alone doesn't fit) / overdue / done / no_tasks. Phases can sit inside other phases (parent_id, any depth); a phase's tasks, progress and risk include its sub-phases. Top-level phases also have a weight (% of the project; unset phases share what's left evenly), client_pct (% done as the client sees it, the one that gets paid) and my_pct (João's own view), all typed in by João, never computed from tasks; progress gives the project totals (sum of weight x %). Pass project for one project (also works if it isn't managed yet, to see its phases).",
      inputSchema: { project: z.string().optional().describe('Project id, name, alias or workspace folder; default all managed projects') },
      annotations: readOnly,
    },
    safe(async ({ project }) => {
      const ctx = await planContext();
      const today = lisbonToday();
      const list = project ? [await resolveProject(project)] : ctx.projects.filter((p) => p.managed && !p.is_closed && p.kind === 'work');
      return {
        today,
        projects: list.map((p) => ({
          id: p.id,
          name: p.name,
          managed: !!p.managed,
          next_action: p.managed ? nextActionOf(p, ctx.tasks) : null,
          progress: projectProgressOf(ctx.phases.filter((ph) => ph.project_id === p.id)),
          phases: ctx.phases.filter((ph) => ph.project_id === p.id).map((ph) => phaseStatus(ph, ctx, today)),
          // Someone else's open tasks (reminders only; not in progress or risk).
          others: ctx.tasks
            .filter((t) => t.project_id === p.id && t.assignee?.trim() && isOpenTask(t))
            .map((t) => ({ id: t.id, title: t.title, assignee: t.assignee, due_date: t.due_date, phase_id: t.phase_id })),
        })),
      };
    })
  );

  server.registerTool(
    'create_phase',
    {
      description:
        "Add a phase to a project's macro plan, with its target date (required). Phases aren't ordered: several can run at once. The project should be managed (update_project managed: true); it's switched on if it isn't. Link tasks with update_phase add_task_ids or update_task phase_id.",
      inputSchema: {
        project: z.string().describe('Project id, name, alias or workspace folder'),
        name: z.string().min(1).max(120),
        target_date: dateSchema.describe('YYYY-MM-DD'),
        start_date: dateSchema.optional().describe('First week of the phase, for the Gantt (any date in that week)'),
        task_ids: z.array(z.string()).optional().describe("Tasks of this project to link to the phase"),
        parent_id: z.string().optional().describe('Put this phase inside another phase of the same project (sub-phase, any depth); omit for a top-level phase'),
      },
      annotations: write,
    },
    safe(async ({ project, name, target_date, start_date, task_ids, parent_id }) => {
      const p = await resolveProject(project);
      if (parent_id && (await checkPhase(parent_id)).project_id !== p.id) throw new Error('The parent phase is in another project.');
      if (p.kind !== 'work') throw new Error(`${p.name} is a personal project; macro plans are for work projects.`);
      const uid = await userId();
      if (!p.managed) await rest('PATCH', `projects?id=eq.${enc(p.id)}&user_id=eq.${uid}`, { managed: true, updated_at: nowIso() });
      const now = nowIso();
      const [row] = await rest('POST', 'project_phases', {
        id: uuid(),
        user_id: uid,
        project_id: p.id,
        name: name.trim(),
        target_date,
        start_date: start_date ? (mondayOf(start_date) > target_date ? mondayOf(target_date) : mondayOf(start_date)) : null,
        parent_id: parent_id ?? null,
        done: false,
        sort: Date.now() % 1_000_000_000,
        created_by: 'claude',
        created_at: now,
        updated_at: now,
      });
      if (task_ids?.length) await linkTasksToPhase(row, task_ids);
      const ctx = await planContext();
      return { ...phaseStatus(row, ctx, lisbonToday()), project: p.name, project_was_switched_to_managed: !p.managed };
    })
  );

  async function linkTasksToPhase(ph, ids, unlink = false) {
    const uid = await userId();
    const uniq = [...new Set(ids)];
    const found = await rest('GET', `tasks?id=in.(${uniq.map(enc).join(',')})&user_id=eq.${uid}&select=id,project_id,title,phase_id`);
    for (const id of uniq) {
      const t = found.find((x) => x.id === id);
      if (!t) throw new Error(`No task with id ${id}`);
      if (!unlink && t.project_id !== ph.project_id) throw new Error(`"${t.title}" is in another project than phase "${ph.name}".`);
    }
    for (const t of found) {
      if (unlink && t.phase_id !== ph.id) continue;
      await rest('PATCH', `tasks?id=eq.${enc(t.id)}&user_id=eq.${uid}`, { phase_id: unlink ? null : ph.id, updated_at: nowIso() });
    }
  }

  server.registerTool(
    'update_phase',
    {
      description: "Change a phase of a project's macro plan: name, target date, done, weight / client % / my % (manual progress), or which tasks belong to it. Phases can't be deleted from here (João can in the app). Only set the percentages when João gives them.",
      inputSchema: {
        id: z.string(),
        name: z.string().min(1).max(120).optional(),
        target_date: dateSchema.optional(),
        start_date: dateSchema.nullable().optional().describe('First week of the phase, for the Gantt (any date in that week); null = guessed from the phase before it'),
        done: z.boolean().optional().describe('Phase finished'),
        weight: z.number().min(0).max(100).nullable().optional().describe('% of the whole project this phase is worth; null = share what is left evenly'),
        client_pct: z.number().min(0).max(100).nullable().optional().describe("% done as the client sees it (the one that gets paid)"),
        my_pct: z.number().min(0).max(100).nullable().optional().describe("% done in João's own view"),
        add_task_ids: z.array(z.string()).optional().describe('Link these tasks (same project) to the phase'),
        remove_task_ids: z.array(z.string()).optional().describe('Unlink these tasks from the phase'),
      },
      annotations: write,
    },
    safe(async ({ id, name, target_date, start_date, done, weight, client_pct, my_pct, add_task_ids, remove_task_ids }) => {
      const ph = await checkPhase(id);
      const patch = {};
      if (name !== undefined) patch.name = name.trim();
      if (target_date !== undefined) patch.target_date = target_date;
      // start snaps to Monday and is never after the end (a nearer end pulls it back)
      const endKey = target_date ?? ph.target_date;
      if (start_date !== undefined) patch.start_date = start_date === null ? null : mondayOf(start_date);
      const startKey = patch.start_date !== undefined ? patch.start_date : ph.start_date;
      if (startKey && startKey > endKey) patch.start_date = mondayOf(endKey);
      if (done !== undefined) patch.done = done;
      if (weight !== undefined) patch.weight = weight;
      if (client_pct !== undefined) patch.client_pct = client_pct;
      if (my_pct !== undefined) patch.my_pct = my_pct;
      let row = ph;
      if (Object.keys(patch).length) [row] = await rest('PATCH', `project_phases?id=eq.${enc(id)}&user_id=eq.${await userId()}`, { ...patch, updated_at: nowIso() });
      if (add_task_ids?.length) await linkTasksToPhase(row, add_task_ids);
      if (remove_task_ids?.length) await linkTasksToPhase(row, remove_task_ids, true);
      return phaseStatus(row, await planContext(), lisbonToday());
    })
  );

  server.registerTool(
    'set_next_action',
    {
      description:
        "Set a managed project's next action: the one open task that moves it forward. If there's none (e.g. its only open task is waiting on the client), create one first with create_task (e.g. \"Chase client for the data\") and set it here. null clears it.",
      inputSchema: {
        project: z.string().describe('Project id, name, alias or workspace folder'),
        task_id: z.string().nullable(),
      },
      annotations: write,
    },
    safe(async ({ project, task_id }) => {
      const p = await resolveProject(project);
      if (task_id) {
        const t = await getOne('tasks', task_id);
        if (t.project_id !== p.id) throw new Error(`"${t.title}" isn't in ${p.name}.`);
        if (!isOpenTask(t)) throw new Error(`"${t.title}" is ${t.status}; pick an open task.`);
      }
      const [row] = await rest('PATCH', `projects?id=eq.${enc(p.id)}&user_id=eq.${await userId()}`, { next_action_task_id: task_id, updated_at: nowIso() });
      const tasks = task_id ? [await getOne('tasks', task_id)] : [];
      return { project: p.name, managed: !!row.managed, next_action: nextActionOf(row, tasks) };
    })
  );
}

// Today in João's time zone (the Worker runs in UTC).

// Monday of the week containing a 'YYYY-MM-DD' date.
function mondayOf(key) {
  const d = new Date(key + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}
function addDays(key, n) {
  const d = new Date(key + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
// Midnight in Lisbon of a 'YYYY-MM-DD' day, as an ISO instant.
function lisbonMidnightIso(key) {
  const utc = new Date(key + 'T00:00:00Z');
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Lisbon', hour: '2-digit', hour12: false }).format(utc)) % 24;
  return new Date(utc.getTime() - hour * 3_600_000).toISOString();
}
function lisbonToday() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Lisbon' }).format(new Date());
}

// Same as withRemainingHours in lib/planner.ts: a saved plan is a snapshot, so
// time logged since saving is taken off today's and later days, earliest first.
function withRemainingHours(plan, byId, todayKey) {
  const round = (h) => Math.round(h * 100) / 100;
  const trims = (item) => {
    if (item.meeting || item.occurrence) return null;
    const t = byId.get(item.task_id);
    if (!t || (t.revised_estimate_hours ?? t.estimate_hours) == null || t.task_type === 'meeting' || t.repeat_days) return null;
    if (t.status !== 'not_started' && t.status !== 'in_progress') return null;
    return t;
  };
  const planned = new Map();
  for (const item of [...plan.days.filter((d) => d.date >= todayKey).flatMap((d) => d.items), ...plan.overflow]) {
    if (!item.excluded && trims(item)) planned.set(item.task_id, (planned.get(item.task_id) ?? 0) + item.hours);
  }
  const cut = new Map();
  for (const [id, hours] of planned) {
    const t = byId.get(id);
    const left = Math.max(0, round(Number(t.revised_estimate_hours ?? t.estimate_hours) - (t.total_time_seconds ?? 0) / 3600));
    const extra = round(hours - left);
    if (extra > 0.001) cut.set(id, extra);
  }
  if (cut.size === 0) return plan;
  const trimList = (items) =>
    items.flatMap((item) => {
      const c = cut.get(item.task_id);
      if (!c || item.excluded || !trims(item)) return [item];
      const take = Math.min(c, item.hours);
      cut.set(item.task_id, round(c - take));
      const hours = round(item.hours - take);
      return [{ ...item, hours: Math.max(0, hours) }];
    });
  return {
    ...plan,
    days: plan.days.map((d) => (d.date < todayKey ? d : { ...d, items: trimList(d.items) })),
    overflow: trimList(plan.overflow),
  };
}

// One-week changes to repeating meetings / tasks (same as lib/meetings.ts).
// moved_dates: 'usual>new' pairs, comma-separated; 'usual>' = skipped.
function parseMoves(raw) {
  const map = new Map();
  for (const pair of String(raw ?? '').split(',')) {
    const [from, to = ''] = pair.split('>');
    if (/^\d{4}-\d{2}-\d{2}$/.test(from ?? '') && (to === '' || /^\d{4}-\d{2}-\d{2}$/.test(to))) map.set(from, to);
  }
  return map;
}

function formatMoves(map) {
  const list = [...map].sort(([a], [b]) => a.localeCompare(b)).map(([from, to]) => `${from}>${to}`);
  return list.length ? list.join(',') : null;
}

function onUsualDay(t, date) {
  if (!t.repeat_days || !t.due_date || date < t.due_date) return false;
  const js = new Date(date + 'T12:00:00Z').getUTCDay();
  return t.repeat_days.split(',').map(Number).includes(js === 0 ? 7 : js);
}

function movedFrom(t, date) {
  for (const [from, to] of parseMoves(t.moved_dates)) if (to === date && onUsualDay(t, from)) return from;
  return null;
}

function meetingOn(t, date) {
  return !!movedFrom(t, date) || (onUsualDay(t, date) && !parseMoves(t.moved_dates).has(date));
}

const hoursBetween = (a, b) => {
  const m = (x) => Number(x.slice(0, 2)) * 60 + Number(x.slice(3, 5));
  return a && b ? Math.max(0, Math.round(((m(b) - m(a)) / 60) * 100) / 100) : 0;
};

// Same as withMovedMeetings in lib/planner.ts: a saved plan is a snapshot, so
// a meeting moved for one week leaves its usual day and lands on the new one.
function withMovedMeetings(plan, meetings) {
  if (!meetings.length) return plan;
  const byId = new Map(meetings.map((m) => [m.id, m]));
  const excluded = new Set(plan.excluded ?? []);
  return {
    ...plan,
    days: plan.days.map((day) => {
      const items = day.items.filter((i) => {
        const m = i.meeting ? byId.get(i.task_id) : undefined;
        return !(m && parseMoves(m.moved_dates).has(day.date) && !meetingOn(m, day.date));
      });
      const arriving = meetings
        .filter((m) => movedFrom(m, day.date) && !items.some((i) => i.meeting && i.task_id === m.id))
        .map((m) => ({
          task_id: m.id,
          hours: hoursBetween(m.start_time, m.end_time),
          meeting: true,
          moved_from: movedFrom(m, day.date),
          ...(excluded.has(`${m.id}@${day.date}`) ? { excluded: true } : {}),
        }));
      return { ...day, items: [...arriving, ...items] };
    }),
  };
}

// Portuguese national holidays plus São João (Porto). Same as holidaysForYear in lib/workCalendar.ts.
const holidayYears = new Map();
function isHoliday(key) {
  const year = Number(key.slice(0, 4));
  if (!holidayYears.has(year)) {
    const a = year % 19, b = Math.floor(year / 100), c = year % 100, d = Math.floor(b / 4), e = b % 4;
    const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
    const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
    const month = Math.floor((h + l - 7 * m + 114) / 31);
    const day = ((h + l - 7 * m + 114) % 31) + 1;
    const easter = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    const fixed = ['01-01', '04-25', '05-01', '06-10', '06-24', '08-15', '10-05', '11-01', '12-01', '12-08', '12-25'].map((md) => `${year}-${md}`);
    holidayYears.set(year, new Set([...fixed, addDays(easter, -2), easter, addDays(easter, 60)]));
  }
  return holidayYears.get(year).has(key);
}
