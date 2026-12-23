// GENERATED from lib/planEmail.ts (npx esbuild lib/planEmail.ts --format=esm --outfile=mcp/planEmail.mjs). Do not edit by hand.
const DAY_NAMES = ["Segunda", "Ter\xE7a", "Quarta", "Quinta", "Sexta"];
const CATEGORY_PT = {
  configuration: "configura\xE7\xE3o",
  specification: "especifica\xE7\xE3o",
  development: "desenvolvimento",
  testing: "testes",
  support: "suporte",
  "meeting prep": "prepara\xE7\xE3o de reuni\xE3o",
  minutes: "atas"
};
const STATUS_LABEL_PT = {
  achieved: "Conclu\xEDdo",
  in_progress: "Em curso",
  blocked: "Bloqueado"
};
const EMOJI = { achieved: "\u{1F7E2}", in_progress: "\u{1F7E1}", blocked: "\u{1F534}" };
const HIGHLIGHT = { achieved: "#00FF00", in_progress: "#FFFF00", blocked: "#FF0000" };
function addDays(key, n) {
  const d = /* @__PURE__ */ new Date(key + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function isoWeek(key) {
  const d = /* @__PURE__ */ new Date(key + "T12:00:00Z");
  const day = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - day + 3);
  const firstThursday = new Date(Date.UTC(d.getUTCFullYear(), 0, 4));
  firstThursday.setUTCDate(firstThursday.getUTCDate() - (firstThursday.getUTCDay() + 6) % 7 + 3);
  return 1 + Math.round((d.getTime() - firstThursday.getTime()) / (7 * 864e5));
}
const ddmm = (key) => `${key.slice(8, 10)}/${key.slice(5, 7)}`;
function categoryPt(category) {
  if (!category) return "tarefas";
  return CATEGORY_PT[category.trim().toLowerCase()] ?? category.trim().toLowerCase();
}
function dayHighlight(day, input) {
  const hours = /* @__PURE__ */ new Map();
  for (const item of day.items ?? []) {
    if (item.meeting || item.excluded) continue;
    const t = input.task(item.task_id);
    if (!t || t.meeting || !input.isWorkProject(t.project_id)) continue;
    const label = `${input.projectName(t.project_id) ?? ""} ${categoryPt(t.category)}`.trim();
    hours.set(label, (hours.get(label) ?? 0) + item.hours);
  }
  return [...hours.entries()].sort((a, b) => b[1] - a[1]).map(([label]) => label).join(", ");
}
function buildModel(input) {
  const sorted = [...input.objectives].sort(
    (a, b) => a.week_start.localeCompare(b.week_start) || a.sort - b.sort || a.created_at.localeCompare(b.created_at)
  );
  const label = (o, withPhase = true) => {
    const p = input.projectName(o.project_id);
    const ph = withPhase ? input.phaseName?.(o.phase_id) : null;
    return `${p ? `${p}: ` : ""}${o.title}${ph ? ` (fase: ${ph})` : ""}`;
  };
  const nextWeeks = [addDays(input.weekStart, 7), addDays(input.weekStart, 14)];
  return {
    pastWeek: isoWeek(input.weekStart),
    past: sorted.filter((o) => o.week_start === input.weekStart).map((o) => ({ color: o.status, label: label(o), reason: o.status && o.status !== "achieved" ? o.reason?.trim() || null : null })),
    next: nextWeeks.map((w) => ({ week: isoWeek(w), labels: sorted.filter((o) => o.week_start === w).map((o) => label(o, false)) })),
    days: nextWeeks.map((w) => {
      const plan = input.plans[w];
      const byDate = new Map((plan ?? []).map((d) => [d.date, d]));
      const lines = DAY_NAMES.map((name, i) => {
        const date = addDays(w, i);
        const d = byDate.get(date);
        let text = d ? dayHighlight(d, input) : "";
        if (!text && d && d.capacity === 0 && d.reason && d.reason !== "Not a work day") {
          text = d.reason === "Day off" ? "F\xE9rias" : d.reason === "Past" ? "" : `Feriado (${d.reason})`;
        }
        return `${name} (${ddmm(date)}): ${text || "\u2014"}`;
      });
      return { week: isoWeek(w), planned: !!plan, lines };
    })
  };
}
function planEmailText(input) {
  const m = buildModel(input);
  const out = [`Plano da semana ${m.pastWeek}`];
  if (!m.past.length) out.push("- Sem objetivos definidos para esta semana.");
  for (const o of m.past) {
    out.push(`${o.color ? EMOJI[o.color] : "\u26AA"} ${o.label}${o.reason ? ` \u2013 ${o.reason}` : ""}${o.color ? "" : " (por rever)"}`);
  }
  out.push("", "Plano para as pr\xF3ximas 2 semanas");
  for (const w of m.next) {
    out.push(`Semana ${w.week}`);
    if (!w.labels.length) out.push("- (sem objetivos ainda)");
    for (const l of w.labels) out.push(`- ${l}`);
  }
  out.push("", "Planeamento di\xE1rio");
  for (const w of m.days) {
    out.push(`Semana ${w.week}${w.planned ? "" : " (plano ainda por fazer)"}`);
    if (w.planned) out.push(...w.lines);
  }
  return out.join("\n");
}
const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
function planEmailHtml(input) {
  const m = buildModel(input);
  const h = [`<p><b>Plano da semana ${m.pastWeek}</b></p>`, "<ul>"];
  if (!m.past.length) h.push("<li>Sem objetivos definidos para esta semana.</li>");
  for (const o of m.past) {
    const text = esc(o.label);
    const lit = o.color ? `<span style="background-color:${HIGHLIGHT[o.color]}">${text}</span>` : `${text} (por rever)`;
    h.push(`<li>${lit}${o.reason ? ` \u2013 ${esc(o.reason)}` : ""}</li>`);
  }
  h.push("</ul>", "<p><b>Plano para as pr\xF3ximas 2 semanas</b></p>");
  for (const w of m.next) {
    h.push(`<p>Semana ${w.week}</p><ul>`);
    if (!w.labels.length) h.push("<li>(sem objetivos ainda)</li>");
    for (const l of w.labels) h.push(`<li>${esc(l)}</li>`);
    h.push("</ul>");
  }
  h.push("<p><b>Planeamento di\xE1rio</b></p>");
  for (const w of m.days) {
    h.push(`<p>Semana ${w.week}${w.planned ? "" : " (plano ainda por fazer)"}</p>`);
    if (w.planned) h.push("<ul>", ...w.lines.map((l) => `<li>${esc(l)}</li>`), "</ul>");
  }
  return h.join("\n");
}
export {
  STATUS_LABEL_PT,
  isoWeek,
  planEmailHtml,
  planEmailText
};
