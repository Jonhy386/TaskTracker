// Tasks: Now & Next. Reads João's running timer, next item and today's plan from his
// TaskTracker Worker (read-only). It has no links: the only control is the refresh button.
const APP = "https://tasktracker-pwa.joaomlopes1995.workers.dev";
const FEED = APP + "/api/now";

const FULL = { maxWidth: "infinity", maxHeight: "infinity" };
const system = ({ ground, well, ink, gray, accent, muted }) => {
  const t = (s, font, weight, o = {}) => Text(String(s), { font, weight, color: ink, lineLimit: 1, ...o });
  return { ground, well, ink, gray, accent, muted, t, second: (s, font = 15, o = {}) => t(s, font, "regular", { color: gray, ...o }),
    round: (icon, label, action, args, o = {}) => Button({ action, args }, Icon(icon, { label, font: 17, color: gray, width: 32, height: 32, ...o })),
    box: (o, ...kids) => VStack({ align: "leading", spacing: 6, padding: 12, background: well, cornerRadius: 16, ...o }, kids),
    root: { containerBackground: { linear: [ground, ground] }, tint: accent, color: ink, design: "rounded", lineGap: 3, padding: 4, ...FULL } }; };

// Soft sky ground, a white card for what is running now, a deeper sky well for what is next.
const S = system({ ground: { light: "#A9DAF7", dark: "#0B2F45" }, well: { light: "#8AC9EE", dark: "#10405B" }, ink: { light: "#0A2B3F", dark: "#EAF6FF" }, gray: { light: "#0A2B3FC4", dark: "#EAF6FFC0" }, accent: { light: "#0B5F8F", dark: "#8ED8FF" }, muted: { light: "#0A2B3FB0", dark: "#EAF6FF9E" } });
const { t, second, round, box, root, accent, muted } = S;
const PAPER = { light: "#FFFFFF", dark: "#164F70" };
const live = Circle({ fill: accent, width: 8, height: 8 });

const startOf = r => Date.parse(r.started_at);
const atMs = (hhmm, now) => { const [h, m] = String(hhmm).split(":").map(Number), d = new Date(now); d.setHours(h, m, 0, 0); return d.getTime(); };
const estMin = n => { const v = n?.estimate_minutes ?? n?.estimated_minutes ?? n?.expected_minutes ?? n?.estimate ?? n?.estimated ?? n?.expected ?? n?.duration_minutes ?? n?.duration; const x = Number(v); return Number.isFinite(x) && x > 0 ? Math.round(x) : null; };
const fmtMin = m => (m < 60 ? m + " min" : Math.floor(m / 60) + "h" + (m % 60 ? " " + (m % 60) + "m" : ""));
const nextHead = n => (n.kind === "meeting" && n.at ? "Next · " + n.at : "Next");
const clock = (r, font, o = {}) => Text({ date: startOf(r), style: "timer", font, weight: "bold", monospacedDigit: true, lineLimit: 1, minScale: 0.7, color: accent, accentable: true, ...o });

widget = {
  layout: 2,
  initialState: { data: null, at: 0 },
  refreshMinutes: 15,
  async load(ctx) {
    const r = await fetch(FEED);
    if (!r.ok) throw new Error("HTTP " + r.status + " for now and next: " + (await r.text()).slice(0, 200));
    const data = await r.json();
    if (!data || typeof data !== "object" || !("next" in data)) throw new Error("Bad reply for now and next");
    // Today's plan: only the count and a done mark per item (titles are not shown).
    const list = Array.isArray(data.today) ? data.today : [];
    ctx.state.data = { running: data.running ?? null, next: data.next ?? null, done: list.filter(x => x.done).length, all: list.length, marks: list.slice(0, 24).map(x => !!x.done) };
    ctx.state.at = ctx.now;
  },
  actions: {
    async refresh(ctx) { await widget.load(ctx); },
  },
  leftOut: { small: ["refresh"] },
  timeline(ctx) {
    const n = ctx.state.data?.next;
    if (!n || n.kind !== "meeting" || !n.at) return [];
    const at = atMs(n.at, ctx.now);
    return [at - 15 * 60000, at + 5 * 60000].filter(x => x > ctx.now).map(x => ({ at: x, state: {} }));
  },
  relevantNow(ctx) {
    const d = ctx.state.data, n = d?.next;
    if (d?.running) return true;
    if (n?.kind === "meeting" && n.at) { const at = atMs(n.at, ctx.now); return ctx.now > at - 15 * 60000 && ctx.now < at + 5 * 60000; }
    return false;
  },

  render(ctx) {
    const f = ctx.family, d = ctx.state.data, run = d?.running, next = d?.next;
    const card = { ...root, spacing: 0, align: "leading" }, gap = Spacer({ minLength: 0 });
    const left = { maxWidth: "infinity", frameAlign: "leading" };
    const refresh = round("arrow-clockwise", "Refresh", "refresh", undefined, { frameAlign: "topTrailing" });
    const todayText = () => (d?.all ? "Today: " + d.done + " of " + d.all + " done" : "No plan for today");
    const stale = ctx.state.at && ctx.now - ctx.state.at > 30 * 60000;
    const ago = stale ? HStack({ spacing: 4 }, second("Checked", 13, { color: muted }), Text({ date: ctx.state.at, style: "relative", font: 13, color: muted, lineLimit: 1 })) : null;
    const tag = (label, font = 13) => HStack({ spacing: 6, ...left }, live, second(label, font, { minScale: 0.87, ...left }));

    if (!d || (!run && !next)) {
      return VStack({ ...card, align: "center", spacing: 8 }, gap,
        Icon(d ? "check-circle" : "timer", { font: 34, style: "duotone", color: accent, fill: S.well, label: d ? "All clear" : "Timer" }),
        t(d ? "Nothing next" : "Loading tasks", f === "small" ? 15 : 17, "semibold"), d ? second(todayText(), 13) : null, gap,
        f === "small" || !d ? null : refresh);
    }

    // Dots: one per item in today's plan, filled when done.
    const dots = (h, columns) => d.all
      ? Dots({ data: d.marks.map(m => (m ? 1 : 0)), columns, gap: 0.3, color: accent, height: h, maxWidth: "infinity", label: todayText() })
      : null;
    // Segments: one capsule per item in today's plan, filled when done.
    const segments = () => d.all
      ? HStack({ spacing: 4, height: 12, ...left }, d.marks.map(m => Capsule({ fill: m ? accent : { color: S.ink, opacity: 0.16 }, height: 10, maxWidth: "infinity" })))
      : null;

    if (f === "small") {
      return run
        ? VStack({ ...card, spacing: 4 }, tag(run.project, 15), clock(run, 34, { height: 40, ...left }), gap, t(run.task ?? "Project timer", 15, "semibold", { lineLimit: 3, minScale: 0.87, ...left }))
        : VStack({ ...card, spacing: 4 }, second(nextHead(next), 13), t(next.title, 15, "bold", { lineLimit: 4, accentable: true, ...left }), gap, second(next.project, 13));
    }

    if (f === "medium") {
      // Left: the running task and its elapsed time. Right: the next item and its expected time.
      const col = { maxWidth: "infinity", maxHeight: "infinity", spacing: 0, padding: { horizontal: 10, vertical: 8 }, cornerRadius: "concentric" };
      const titleOf = (s, o = {}) => t(s, 15, "semibold", { lineLimit: 2, minScale: 0.87, ...left, ...o });
      const val = (s, o = {}) => t(s, 28, "bold", { height: 34, minScale: 0.6, color: accent, ...left, ...o });
      const meeting = next && next.kind === "meeting" && next.at;
      const est = estMin(next);
      const nowCol = box({ ...col, background: PAPER, margin: { leading: -4, vertical: -4 } },
        HStack({ height: 32, ...left }, run ? tag(run.project, 15) : second("Now", 15, left)),
        run ? clock(run, 28, { height: 34, ...left }) : val("—"),
        titleOf(run ? run.task ?? "Project timer" : "Nothing running"), gap);
      const nextCol = box({ ...col, margin: { trailing: -4, vertical: -4 } },
        HStack({ spacing: 4, height: 32 }, second(next ? (meeting ? "Next · at" : "Next · est.") : "Next", 15, { minScale: 0.87, color: S.ink, ...left }), refresh),
        val(next ? (meeting ? next.at : est ? fmtMin(est) : "—") : "—", { contentTransition: "numericText", color: S.ink }),
        titleOf(next ? next.title : "Nothing next"), gap);
      return HStack({ ...card, spacing: 8, align: "top" }, nowCol, nextCol);
    }

    // large, extraLarge, extraWide
    const header = (withRefresh = true) => HStack({ spacing: 8, height: 32 }, run ? live : null, t(run ? "Timing · " + run.project : nextHead(next), 17, "semibold", { ...left, minScale: 0.8 }), withRefresh ? refresh : null);
    const nowSlot = box({ ...left, background: PAPER, spacing: 6, padding: 14, cornerRadius: 16, margin: { horizontal: -4 } },
      run ? clock(run, 48, { height: 58, ...left }) : t(next.title, 28, "bold", { lineLimit: 2, accentable: true, color: accent, ...left }),
      t(run ? run.task ?? "Project timer" : next.project, run ? 17 : 15, run ? "semibold" : "regular", { lineLimit: 2, ...left, ...(run ? {} : { color: S.gray }) }));
    const nextBlock = run && next
      ? box({ ...left, spacing: 4, padding: { horizontal: 14, vertical: 12 }, cornerRadius: 16, margin: { horizontal: -4 } },
        second(nextHead(next) + " · " + next.project, 13, { color: S.ink, ...left }), t(next.title, 15, "semibold", { lineLimit: 2, ...left }))
      : null;
    const today = (big, cols = 4) => VStack({ align: "leading", spacing: 8, ...left },
      big
        ? VStack({ align: "leading", spacing: 2 }, second("Today's plan", 15), t(d.all ? d.done + " of " + d.all + " done" : "No plan", 34, "bold", { color: accent }))
        : HStack({ spacing: 8, ...left }, second("Today's plan", 15, left), t(d.all ? d.done + " of " + d.all + " done" : "No plan", 15, "semibold")),
      big ? dots(big, cols) : segments(), ago);

    if (f === "large") return VStack({ ...card, spacing: 10 }, header(), nowSlot, nextBlock, gap, today(0));
    if (f === "extraWide") return HStack({ ...card, spacing: 32, align: "top" }, VStack({ ...card, padding: 0, spacing: 12 }, header(false), nowSlot, nextBlock, gap), ZStack({ align: "topTrailing", ...FULL }, VStack({ ...card, padding: 0 }, today(236, 3), gap), refresh));
    return VStack({ ...card, spacing: 12 }, header(), nowSlot, nextBlock, gap, today(150));
  },

  extraWide: ctx => widget.render(ctx),

  lockScreen: {
    circular: ctx => {
      const d = ctx.state.data, run = d?.running, next = d?.next;
      return VStack({ spacing: 0, ...FULL },
        Icon(run ? "timer" : "clock", { font: 15, label: run ? "Timer" : "Next" }),
        run ? Text({ date: startOf(run), style: "timer", font: 13, weight: "semibold", monospacedDigit: true, lineLimit: 1, minScale: 0.6, textAlign: "center" })
          : Text(next?.kind === "meeting" && next.at ? next.at : next ? "Next" : "Clear", { font: 15, weight: "semibold", lineLimit: 1, minScale: 0.6 }));
    },
    rectangular: ctx => {
      const d = ctx.state.data, run = d?.running, next = d?.next;
      const L = { maxWidth: "infinity", frameAlign: "leading" };
      if (!d) return VStack({ align: "leading", spacing: 0, ...L }, Text("Tasks", { font: 15, weight: "semibold" }), Text("Loading", { font: 15, color: "secondary" }));
      if (run) return VStack({ align: "leading", spacing: 0, ...L },
        Text({ date: startOf(run), style: "timer", font: 15, weight: "semibold", monospacedDigit: true, lineLimit: 1, minScale: 0.6 }),
        Text(run.task ?? run.project, { font: 15, lineLimit: 2, minScale: 0.75 }));
      if (next) return VStack({ align: "leading", spacing: 0, ...L }, Text(nextHead(next), { font: 15, weight: "semibold", lineLimit: 1 }), Text(next.title, { font: 15, lineLimit: 2, minScale: 0.75 }));
      return VStack({ align: "leading", spacing: 0, ...L }, Text("Tasks", { font: 15, weight: "semibold" }), Text("Nothing next", { font: 15, color: "secondary" }));
    },
    inline: ctx => {
      const d = ctx.state.data, run = d?.running, next = d?.next;
      if (run) return HStack(Text(run.project + " "), Text({ date: startOf(run), style: "timer" }));
      if (next && next.kind === "meeting" && next.at) return Text("Next " + next.at + " · " + next.project, { lineLimit: 1 });
      return Text(next ? "Next: " + next.project : "Tasks: nothing next", { lineLimit: 1 });
    },
  },
};
