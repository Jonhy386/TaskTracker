// Tasks: Now & Next. Reads João's running timer, next item and today's plan from his
// TaskTracker Worker (read-only). A row opens that task in the Tasks web app.
const APP = "https://tasktracker-pwa.joaomlopes1995.workers.dev";
const FEED = APP + "/api/now";

const FULL = { maxWidth: "infinity", maxHeight: "infinity" };
const system = ({ ground = { light: "#FFFFFF", dark: "#1F1F1F" }, well = { light: "#F4F4F4", dark: "#2C2C2C" }, ink = { light: "#1A1A1A", dark: "#EFEFEF" }, gray = { light: "#1A1A1AB3", dark: "#EFEFEFB3" }, accent = ink, muted = { light: "#1A1A1A9E", dark: "#EFEFEF8C" } } = {}) => {
  const t = (s, font, weight, o = {}) => Text(String(s), { font, weight, color: ink, lineLimit: 1, ...o }), pill = (label, color, { icon, font = 15, ...o }) => HStack({ spacing: 6, clip: "capsule", ...o }, icon ? Icon(icon, { font: 17, weight: "semibold", color }) : null, t(label, font, "semibold", { color, padding: { trailing: icon ? 4 : 0 } }));
  return { ground, well, ink, gray, accent, muted, t, second: (s, font = 15, o = {}) => t(s, font, "regular", { color: gray, ...o }),
    main: (label, action, args, o = {}) => Button({ action, args }, pill(label, ground, { height: 40, padding: { horizontal: 16 }, background: ink, ...o })),
    quiet: (label, action, args, o = {}) => Button({ action, args }, pill(label, ink, { height: 32, padding: { horizontal: 12 }, border: { color: { color: ink, opacity: 0.2 }, width: 1 }, ...o })),
    round: (icon, label, action, args, o = {}) => Button({ action, args }, Icon(icon, { label, font: 17, color: gray, width: 32, height: 32, ...o })),
    tile: (name, o = {}) => Icon(name, { font: 20, color: accent, width: 36, height: 36, background: well, cornerRadius: 12, ...o }),
    hero: (label, value, font = 34, o = {}) => VStack({ align: "leading", spacing: 2 }, t(label, 15, "regular", { color: gray }), t(value, font, "bold", { contentTransition: "numericText", accentable: true, ...o })),
    pair: (title, line, font = 15, o = {}) => VStack({ align: "leading", spacing: font > 13 ? 6 : 4, maxWidth: "infinity", frameAlign: "leading" }, t(title, font, "semibold", o), line ? t(line, font, "regular", { color: gray, ...o }) : null),
    chip: (value, font = 15, o = {}) => t(value, font, "bold", { color: ground, background: accent, cornerRadius: 10, height: 36, padding: { horizontal: 8 }, ...o }),
    box: (o, ...kids) => VStack({ align: "leading", spacing: 6, padding: 12, background: well, cornerRadius: 16, ...o }, kids),
    root: { containerBackground: { linear: [ground, ground] }, tint: accent, color: ink, lineGap: 3, padding: 4, ...FULL } }; };

const S = system({ ground: { light: "#A5DDFE", dark: "#012A3E" }, well: { light: "#7DCFFE", dark: "#003A54" }, ink: { light: "#012333", dark: "#E5F4FE" }, gray: { light: "#012333BF", dark: "#E5F4FEB8" }, accent: { light: "#024E6E", dark: "#85D2FE" }, muted: { light: "#012333B8", dark: "#E5F4FE9E" } });
const { t, second, round, box, root, accent, muted } = S;

const taskUrl = id => (id ? APP + "/task/" + encodeURIComponent(id) : APP);
const startOf = r => Date.parse(r.started_at);
const atMs = (hhmm, now) => { const [h, m] = String(hhmm).split(":").map(Number), d = new Date(now); d.setHours(h, m, 0, 0); return d.getTime(); };
const nextHead = n => (n.kind === "meeting" && n.at ? "Next · " + n.at : "Next");
const clock = (r, font, o = {}) => Text({ date: startOf(r), style: "timer", font, weight: "bold", monospacedDigit: true, lineLimit: 1, minScale: 0.7, color: S.ink, accentable: true, ...o });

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

    if (f === "small") {
      return run
        ? VStack({ ...card, spacing: 4 }, second(run.project, 13), clock(run, 28, { height: 34, ...left }), t(run.task ?? "Project timer", 13, "semibold", { lineLimit: 3, ...left }), gap)
        : VStack({ ...card, spacing: 4 }, second(nextHead(next), 13), t(next.title, 15, "bold", { lineLimit: 4, accentable: true, ...left }), gap, second(next.project, 13));
    }

    if (f === "medium") {
      const slot = box({ width: 132, maxHeight: "infinity", spacing: 4, cornerRadius: "concentric", margin: { leading: -4, vertical: -4 } },
        run ? second("Timing", 13) : second(nextHead(next), 13),
        run ? clock(run, 28, { height: 34, ...left }) : t(next.project, 17, "bold", { accentable: true, ...left }), gap);
      const head = s => HStack({ spacing: 8, height: 32 }, second(s, 13, left), refresh);
      const side = run
        ? VStack({ align: "leading", spacing: 4, ...FULL, frameAlign: "topLeading" },
            head(run.project),
            Link(taskUrl(run.id), t(run.task ?? "Project timer", 13, "semibold", { lineLimit: 2, ...left })),
            gap,
            next ? Link(taskUrl(next.id), VStack({ align: "leading", spacing: 8, ...left }, second(nextHead(next), 13), t(next.title, 13, "semibold", { lineLimit: 1, ...left }))) : second(todayText(), 13))
        : VStack({ align: "leading", spacing: 4, ...FULL, frameAlign: "topLeading" },
            head(next.kind === "meeting" ? "Meeting" : "Task"), Link(taskUrl(next.id), t(next.title, 13, "semibold", { lineLimit: 3, ...left })), gap, second(todayText(), 13), ago);
      return HStack({ ...card, spacing: 16, align: "top" }, slot, side);
    }

    // large, extraLarge, extraWide
    const header = (withRefresh = true) => HStack({ spacing: 8, height: 32 }, t(run ? "Timing · " + run.project : nextHead(next), 17, "semibold", { ...left, minScale: 0.8 }), withRefresh ? refresh : null);
    const nowSlot = Link(taskUrl(run ? run.id : next.id),
      box({ ...left, spacing: 6, padding: 16, cornerRadius: 16, margin: { horizontal: -4 } },
        run ? clock(run, 48, { height: 58, ...left }) : t(next.title, 28, "bold", { lineLimit: 2, accentable: true, ...left }),
        t(run ? run.task ?? "Project timer" : next.project, run ? 17 : 15, run ? "semibold" : "regular", { lineLimit: 2, ...left, ...(run ? {} : { color: S.gray }) })));
    const nextBlock = run && next
      ? Link(taskUrl(next.id), VStack({ align: "leading", spacing: 4, ...left }, second(nextHead(next) + " · " + next.project, 15), t(next.title, 17, "semibold", { lineLimit: 2, ...left })))
      : null;
    const today = (big, cols = 4) => VStack({ align: "leading", spacing: 8, ...left },
      big ? VStack({ align: "leading", spacing: 2 }, second("Today's plan", 15), t(d.all ? d.done + " of " + d.all + " done" : "No plan", 34, "bold")) : second(todayText(), 15),
      dots(big ? big : 20, big ? cols : Math.max(d.all, 8)), ago);

    if (f === "large") return VStack({ ...card, spacing: 12 }, header(), nowSlot, nextBlock, gap, today(0));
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
