// The Friday plan email, in João's company format (Portuguese):
//   Plano da semana 51       -> each objective lit green / yellow / red
//   Plano para as próximas 2 semanas -> objectives per week number, no colours
//   Planeamento diário       -> Monday to Friday of the next 2 weeks, a short
//                               highlight per day from the saved week plans
//                               (project + type of work, e.g. "AQS testes").
// Pure functions. Mirrored in mcp/tools.mjs (get_plan_email): keep them in step.

export type ObjectiveColor = 'achieved' | 'in_progress' | 'blocked';

export interface EmailObjective {
  week_start: string;
  title: string;
  project_id: string | null;
  phase_id?: string | null;
  status: ObjectiveColor | null;
  reason: string | null;
  sort: number;
  created_at: string;
}

export interface EmailPlanDay {
  date: string;
  capacity: number;
  reason?: string;
  items: { task_id: string; hours: number; meeting?: boolean; excluded?: boolean }[];
}

export interface EmailTaskInfo {
  project_id: string;
  /** Effective category (e.g. 'Testing'), or null. */
  category: string | null;
  meeting: boolean;
}

export interface PlanEmailInput {
  weekStart: string;
  objectives: EmailObjective[];
  /** Saved plan days per week start (Monday); missing = no plan saved yet. */
  plans: Record<string, EmailPlanDay[] | undefined>;
  projectName: (id: string | null) => string | null;
  /** Personal projects are left out of the daily overview. */
  isWorkProject: (id: string) => boolean;
  phaseName?: (id: string | null | undefined) => string | null;
  task: (id: string) => EmailTaskInfo | undefined;
}

const DAY_NAMES = ['Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta'];

const CATEGORY_PT: Record<string, string> = {
  configuration: 'configuração',
  specification: 'especificação',
  development: 'desenvolvimento',
  testing: 'testes',
  support: 'suporte',
  'meeting prep': 'preparação de reunião',
  minutes: 'atas',
};

export const STATUS_LABEL_PT: Record<ObjectiveColor, string> = {
  achieved: 'Concluído',
  in_progress: 'Em curso',
  blocked: 'Bloqueado',
};

const EMOJI: Record<ObjectiveColor, string> = { achieved: '🟢', in_progress: '🟡', blocked: '🔴' };
// Outlook's highlight colours.
const HIGHLIGHT: Record<ObjectiveColor, string> = { achieved: '#00FF00', in_progress: '#FFFF00', blocked: '#FF0000' };

function addDays(key: string, n: number): string {
  const d = new Date(key + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** ISO week number (1-53) of a 'YYYY-MM-DD' date. */
export function isoWeek(key: string): number {
  const d = new Date(key + 'T12:00:00Z');
  const day = (d.getUTCDay() + 6) % 7; // Monday = 0
  d.setUTCDate(d.getUTCDate() - day + 3); // Thursday of this week
  const firstThursday = new Date(Date.UTC(d.getUTCFullYear(), 0, 4));
  firstThursday.setUTCDate(firstThursday.getUTCDate() - ((firstThursday.getUTCDay() + 6) % 7) + 3);
  return 1 + Math.round((d.getTime() - firstThursday.getTime()) / (7 * 86_400_000));
}

const ddmm = (key: string) => `${key.slice(8, 10)}/${key.slice(5, 7)}`;

function categoryPt(category: string | null): string {
  if (!category) return 'tarefas';
  return CATEGORY_PT[category.trim().toLowerCase()] ?? category.trim().toLowerCase();
}

/** "AQS tarefas, Lactogal testes" for one planned day (biggest first). */
function dayHighlight(day: EmailPlanDay, input: PlanEmailInput): string {
  const hours = new Map<string, number>();
  for (const item of day.items ?? []) {
    if (item.meeting || item.excluded) continue;
    const t = input.task(item.task_id);
    if (!t || t.meeting || !input.isWorkProject(t.project_id)) continue;
    const label = `${input.projectName(t.project_id) ?? ''} ${categoryPt(t.category)}`.trim();
    hours.set(label, (hours.get(label) ?? 0) + item.hours);
  }
  return [...hours.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([label]) => label)
    .join(', ');
}

interface Model {
  pastWeek: number;
  past: { color: ObjectiveColor | null; label: string; reason: string | null }[];
  next: { week: number; labels: string[] }[];
  days: { week: number; planned: boolean; lines: string[] }[];
}

function buildModel(input: PlanEmailInput): Model {
  const sorted = [...input.objectives].sort(
    (a, b) => a.week_start.localeCompare(b.week_start) || a.sort - b.sort || a.created_at.localeCompare(b.created_at)
  );
  // The phase is shown in last week's list, not in the plan for the next 2 weeks.
  const label = (o: EmailObjective, withPhase = true) => {
    const p = input.projectName(o.project_id);
    const ph = withPhase ? input.phaseName?.(o.phase_id) : null;
    return `${p ? `${p}: ` : ''}${o.title}${ph ? ` (fase: ${ph})` : ''}`;
  };
  const nextWeeks = [addDays(input.weekStart, 7), addDays(input.weekStart, 14)];
  return {
    pastWeek: isoWeek(input.weekStart),
    past: sorted
      .filter((o) => o.week_start === input.weekStart)
      .map((o) => ({ color: o.status, label: label(o), reason: o.status && o.status !== 'achieved' ? o.reason?.trim() || null : null })),
    next: nextWeeks.map((w) => ({ week: isoWeek(w), labels: sorted.filter((o) => o.week_start === w).map((o) => label(o, false)) })),
    days: nextWeeks.map((w) => {
      const plan = input.plans[w];
      const byDate = new Map((plan ?? []).map((d) => [d.date, d]));
      const lines = DAY_NAMES.map((name, i) => {
        const date = addDays(w, i);
        const d = byDate.get(date);
        let text = d ? dayHighlight(d, input) : '';
        if (!text && d && d.capacity === 0 && d.reason && d.reason !== 'Not a work day') {
          text = d.reason === 'Day off' ? 'Férias' : d.reason === 'Past' ? '' : `Feriado (${d.reason})`;
        }
        return `${name} (${ddmm(date)}): ${text || '—'}`;
      });
      return { week: isoWeek(w), planned: !!plan, lines };
    }),
  };
}

/** Plain text (colours as 🟢🟡🔴). */
export function planEmailText(input: PlanEmailInput): string {
  const m = buildModel(input);
  const out: string[] = [`Plano da semana ${m.pastWeek}`];
  if (!m.past.length) out.push('- Sem objetivos definidos para esta semana.');
  for (const o of m.past) {
    out.push(`${o.color ? EMOJI[o.color] : '⚪'} ${o.label}${o.reason ? ` – ${o.reason}` : ''}${o.color ? '' : ' (por rever)'}`);
  }
  out.push('', 'Plano para as próximas 2 semanas');
  for (const w of m.next) {
    out.push(`Semana ${w.week}`);
    if (!w.labels.length) out.push('- (sem objetivos ainda)');
    for (const l of w.labels) out.push(`- ${l}`);
  }
  out.push('', 'Planeamento diário');
  for (const w of m.days) {
    out.push(`Semana ${w.week}${w.planned ? '' : ' (plano ainda por fazer)'}`);
    if (w.planned) out.push(...w.lines);
  }
  return out.join('\n');
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Same content as HTML, with each objective highlighted like in Outlook. */
export function planEmailHtml(input: PlanEmailInput): string {
  const m = buildModel(input);
  const h: string[] = [`<p><b>Plano da semana ${m.pastWeek}</b></p>`, '<ul>'];
  if (!m.past.length) h.push('<li>Sem objetivos definidos para esta semana.</li>');
  for (const o of m.past) {
    const text = esc(o.label);
    const lit = o.color ? `<span style="background-color:${HIGHLIGHT[o.color]}">${text}</span>` : `${text} (por rever)`;
    h.push(`<li>${lit}${o.reason ? ` – ${esc(o.reason)}` : ''}</li>`);
  }
  h.push('</ul>', '<p><b>Plano para as próximas 2 semanas</b></p>');
  for (const w of m.next) {
    h.push(`<p>Semana ${w.week}</p><ul>`);
    if (!w.labels.length) h.push('<li>(sem objetivos ainda)</li>');
    for (const l of w.labels) h.push(`<li>${esc(l)}</li>`);
    h.push('</ul>');
  }
  h.push('<p><b>Planeamento diário</b></p>');
  for (const w of m.days) {
    h.push(`<p>Semana ${w.week}${w.planned ? '' : ' (plano ainda por fazer)'}</p>`);
    if (w.planned) h.push('<ul>', ...w.lines.map((l) => `<li>${esc(l)}</li>`), '</ul>');
  }
  return h.join('\n');
}
