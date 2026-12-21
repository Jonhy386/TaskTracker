// Gantt: every managed project's phases on one week-by-week chart.
// A phase only has an end week (target_date, the Friday of its week), so its
// bar starts the week after the previous phase at the same level ends; the
// first phase at a level starts with its parent (top level: the week the phase
// was created). Bars are coloured by deadline risk; top-level bars fill up to
// the client % (the one that gets paid). Tap a project to fold it, a phase to
// open its sub-phases, the name to open the project's plan.
import { useFocusEffect, useRouter } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { isManaged, loadPhases, phaseStatuses, projectProgress, type PhaseRiskLevel, type PhaseStatus, type ProjectPhase } from '../lib/projectPlan';
import { isoWeek } from '../lib/planEmail';
import { listProjects, listTasks } from '../lib/queries';
import { useRemoteRefresh } from '../lib/remoteChanges';
import { useThemeColors, type ThemeColors } from '../lib/theme';
import type { Project, Task } from '../lib/types';
import { useSession } from '../lib/useSession';
import { fromDateKey, toDateKey, type WorkSettings } from '../lib/workCalendar';
import { getCachedWorkSettings, loadWorkSettings } from '../lib/workSettings';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEK_W = 46;
const ROW_PROJECT = 40;
const ROW_TOP = 36;
const ROW_SUB = 30;

const LEVEL_COLOR: Record<PhaseRiskLevel, string> = {
  ok: '#059669',
  tight: '#D97706',
  at_risk: '#DC2626',
  overdue: '#DC2626',
  no_tasks: '#A8B3C2',
  done: '#94A3B8',
};

function addDays(key: string, n: number) {
  const d = fromDateKey(key);
  d.setDate(d.getDate() + n);
  return toDateKey(d);
}
function mondayOf(key: string) {
  const d = fromDateKey(key);
  const isoDay = d.getDay() === 0 ? 7 : d.getDay();
  return addDays(key, 1 - isoDay);
}
const weeksBetween = (fromMon: string, toMon: string) => Math.round((fromDateKey(toMon).getTime() - fromDateKey(fromMon).getTime()) / (7 * 86_400_000));

interface Row {
  kind: 'project' | 'phase';
  id: string;
  depth: number;
  project: Project;
  phase?: ProjectPhase;
  status?: PhaseStatus;
  startMon?: string;
  endMon?: string;
  hasSubs?: boolean;
  pct?: number | null;
}

/** First Monday of each phase's bar (see top of file). */
function barStarts(phases: ProjectPhase[]): Map<string, string> {
  const out = new Map<string, string>();
  const kids = new Map<string | null, ProjectPhase[]>();
  for (const p of phases) kids.set(p.parent_id, [...(kids.get(p.parent_id) ?? []), p]);
  const walk = (parentId: string | null, parentStart: string | null) => {
    const list = [...(kids.get(parentId) ?? [])].sort((a, b) => a.target_date.localeCompare(b.target_date));
    for (const p of list) {
      const end = mondayOf(p.target_date);
      const before = list.filter((x) => x.target_date < p.target_date).pop();
      let start = before ? addDays(mondayOf(before.target_date), 7) : parentStart ?? mondayOf((p.created_at || p.target_date).slice(0, 10));
      if (start > end) start = end;
      out.set(p.id, start);
      walk(p.id, start);
    }
  };
  walk(null, null);
  return out;
}

export default function GanttScreen() {
  const db = useSQLiteContext();
  const router = useRouter();
  const c = useThemeColors();
  const styles = useMemo(() => createStyles(c), [c]);
  const { session } = useSession();
  const userId = session?.user.id;
  const { width: screenW } = useWindowDimensions();
  // Phones: a narrower name column so the bars get the room.
  const NAME_W = screenW < 600 ? 128 : 190;
  const chartRef = useRef<ScrollView>(null);
  const scrolled = useRef(false);

  const [loading, setLoading] = useState(true);
  const [projects, setProjects] = useState<Project[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [phases, setPhases] = useState<ProjectPhase[]>([]);
  const [settings, setSettings] = useState<WorkSettings>(getCachedWorkSettings());
  const [folded, setFolded] = useState<Set<string>>(new Set());
  const [openIds, setOpenIds] = useState<Set<string>>(new Set());
  const [hideDone, setHideDone] = useState(false);

  const reload = useCallback(async () => {
    if (!userId) return;
    const [p, t, ph, s] = await Promise.all([listProjects(db), listTasks(db), loadPhases(userId), loadWorkSettings(userId)]);
    setProjects(p);
    setTasks(t);
    setPhases(ph);
    setSettings(s);
    setLoading(false);
  }, [db, userId]);
  useRemoteRefresh(reload);
  useFocusEffect(
    useCallback(() => {
      reload();
    }, [reload])
  );

  const toggle = (set: Set<string>, setter: (s: Set<string>) => void, id: string) => {
    const next = new Set(set);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setter(next);
  };

  const today = toDateKey(new Date());
  const thisMon = mondayOf(today);
  const statuses = useMemo(() => phaseStatuses({ phases, tasks, projects, settings }), [phases, tasks, projects, settings]);
  const starts = useMemo(() => barStarts(phases), [phases]);
  const managed = projects.filter((p) => p.kind === 'work' && !p.is_closed && isManaged(p));

  const rows: Row[] = [];
  for (const project of managed) {
    const own = phases.filter((p) => p.project_id === project.id);
    const prog = projectProgress(own);
    rows.push({ kind: 'project', id: project.id, depth: 0, project, pct: own.length ? prog.client : null });
    if (folded.has(project.id)) continue;
    const add = (parentId: string | null, depth: number) => {
      const list = own
        .filter((p) => p.parent_id === parentId && (!hideDone || !p.done))
        .sort((a, b) => a.target_date.localeCompare(b.target_date) || a.name.localeCompare(b.name));
      for (const ph of list) {
        const hasSubs = own.some((x) => x.parent_id === ph.id);
        rows.push({
          kind: 'phase',
          id: ph.id,
          depth,
          project,
          phase: ph,
          status: statuses.get(ph.id),
          startMon: starts.get(ph.id) ?? mondayOf(ph.target_date),
          endMon: mondayOf(ph.target_date),
          hasSubs,
          pct: depth === 0 && ph.weight !== 0 ? ph.client_pct : null,
        });
        if (hasSubs && openIds.has(ph.id)) add(ph.id, depth + 1);
      }
    };
    add(null, 0);
  }

  // Weeks shown: two before the earliest bar (or this week) to two after the last.
  const phaseRows = rows.filter((r) => r.kind === 'phase');
  let first = phaseRows.reduce((m, r) => (r.startMon! < m ? r.startMon! : m), thisMon);
  let last = phaseRows.reduce((m, r) => (r.endMon! > m ? r.endMon! : m), addDays(thisMon, 28));
  first = addDays(first, -14);
  last = addDays(last, 14);
  const nWeeks = weeksBetween(first, last) + 1;
  const weeks = Array.from({ length: nWeeks }, (_, i) => addDays(first, i * 7));
  const todayX = weeksBetween(first, thisMon) * WEEK_W + ((fromDateKey(today).getDay() + 6) % 7) * (WEEK_W / 7);

  const rowH = (r: Row) => (r.kind === 'project' ? ROW_PROJECT : r.depth === 0 ? ROW_TOP : ROW_SUB);

  function openPlan(project: Project) {
    if (Platform.OS === 'web') {
      try {
        window.localStorage.setItem('project_plans_selected', project.id);
      } catch {
        // ignore
      }
    }
    router.push('/project-plans');
  }

  if (loading) {
    return (
      <View style={[styles.container, { justifyContent: 'center' }]}>
        <ActivityIndicator />
      </View>
    );
  }

  if (managed.length === 0) {
    return (
      <View style={[styles.container, { alignItems: 'center', justifyContent: 'center', padding: 24 }]}>
        <Text style={{ fontSize: 40 }}>📐</Text>
        <Pressable onPress={() => router.push('/project-plans')} style={{ marginTop: 12 }}>
          <Text style={styles.link}>Project plans →</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <View style={styles.topBar}>
        <View style={styles.legend}>
          {(['ok', 'tight', 'at_risk', 'done'] as PhaseRiskLevel[]).map((l) => (
            <View key={l} style={styles.legendItem}>
              <View style={[styles.legendDot, { backgroundColor: LEVEL_COLOR[l] }]} />
              <Text style={styles.legendText}>{l === 'ok' ? 'On track' : l === 'tight' ? 'Tight' : l === 'at_risk' ? 'At risk / late' : 'Done'}</Text>
            </View>
          ))}
        </View>
        <Pressable style={[styles.chip, hideDone && styles.chipOn]} onPress={() => setHideDone(!hideDone)}>
          <Text style={[styles.chipText, hideDone && styles.chipOnText]}>Hide done</Text>
        </Pressable>
      </View>

      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: 48 }}>
        <View style={{ flexDirection: 'row' }}>
          {/* names */}
          <View style={{ width: NAME_W, zIndex: 2, backgroundColor: c.background }}>
            <View style={[styles.headerCell, { height: 34 }]} />
            {rows.map((r) =>
              r.kind === 'project' ? (
                <Pressable key={r.id} style={[styles.projectName, { height: ROW_PROJECT }]} onPress={() => toggle(folded, setFolded, r.id)}>
                  <Text style={styles.fold}>{folded.has(r.id) ? '▸' : '▾'}</Text>
                  <View style={[styles.projDot, { backgroundColor: r.project.color }]} />
                  <Text style={styles.projectText} numberOfLines={1} onPress={() => openPlan(r.project)}>
                    {r.project.name}
                  </Text>
                  {r.pct != null && <Text style={styles.projectPct}>{Math.round(r.pct)}%</Text>}
                </Pressable>
              ) : (
                <Pressable
                  key={r.id}
                  style={[styles.phaseName, { height: rowH(r), paddingLeft: 10 + r.depth * 14 }]}
                  onPress={() => r.hasSubs && toggle(openIds, setOpenIds, r.id)}
                >
                  <Text style={styles.fold}>{r.hasSubs ? (openIds.has(r.id) ? '▾' : '▸') : ' '}</Text>
                  <Text style={[r.depth === 0 ? styles.phaseText : styles.subText, r.phase!.done && styles.doneText]} numberOfLines={1}>
                    {r.phase!.name}
                  </Text>
                </Pressable>
              )
            )}
          </View>

          {/* chart */}
          <ScrollView
            horizontal
            ref={chartRef}
            style={{ flex: 1, overflow: 'hidden' }}
            onContentSizeChange={() => {
              // Open on this week (one week of the past still visible).
              if (scrolled.current) return;
              scrolled.current = true;
              chartRef.current?.scrollTo({ x: Math.max(0, todayX - 1.5 * WEEK_W), animated: false });
            }}
          >
            <View style={{ width: nWeeks * WEEK_W }}>
              {/* week header */}
              <View style={[styles.headerCell, { flexDirection: 'row', height: 34 }]}>
                {weeks.map((w) => {
                  const fri = addDays(w, 4);
                  const newMonth = Number(w.slice(8, 10)) <= 7;
                  return (
                    <View key={w} style={[styles.weekHead, { width: WEEK_W }, w === thisMon && styles.weekNow]}>
                      <Text style={[styles.weekNum, w === thisMon && styles.weekNumNow]}>W{isoWeek(fri)}</Text>
                      <Text style={styles.weekMonth}>{newMonth ? MONTHS[Number(w.slice(5, 7)) - 1] : ' '}</Text>
                    </View>
                  );
                })}
              </View>
              {/* rows */}
              {rows.map((r) => {
                if (r.kind === 'project') {
                  return <View key={r.id} style={[styles.projectRow, { height: ROW_PROJECT }]} />;
                }
                const level = r.status?.level ?? 'no_tasks';
                const color = LEVEL_COLOR[level];
                const x = weeksBetween(first, r.startMon!) * WEEK_W + 3;
                const w = (weeksBetween(r.startMon!, r.endMon!) + 1) * WEEK_W - 6;
                const h = r.depth === 0 ? 20 : 12;
                const fill = r.phase!.done ? 1 : r.depth === 0 ? (r.pct ?? 0) / 100 : r.status && r.status.total ? r.status.done / r.status.total : 0;
                return (
                  <View key={r.id} style={[styles.row, { height: rowH(r) }]}>
                    <View style={[styles.bar, { left: x, width: w, height: h, borderRadius: h / 2, backgroundColor: color + '33', borderColor: color }]}>
                      <View style={{ width: `${Math.min(100, Math.max(0, fill * 100))}%`, height: '100%', backgroundColor: color, borderRadius: h / 2 }} />
                    </View>
                    {r.depth === 0 && r.pct != null && !r.phase!.done && <Text style={[styles.barPct, { left: x + w + 6, color }]}>{Math.round(r.pct)}%</Text>}
                  </View>
                );
              })}
              {/* week lines */}
              {weeks.map((wk, i) => (
                <View key={wk} pointerEvents="none" style={[styles.gridLine, { left: i * WEEK_W, top: 34 }]} />
              ))}
              {/* today */}
              <View pointerEvents="none" style={[styles.todayLine, { left: todayX }]} />
            </View>
          </ScrollView>
        </View>
      </ScrollView>
    </View>
  );
}

function createStyles(c: ThemeColors) {
  return StyleSheet.create({
    container: { flex: 1, backgroundColor: c.background },
    link: { fontSize: 15, color: c.link, fontWeight: '600' },
    topBar: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 12, paddingVertical: 10, flexWrap: 'wrap' },
    legend: { flexDirection: 'row', gap: 12, flex: 1, flexWrap: 'wrap' },
    legendItem: { flexDirection: 'row', alignItems: 'center', gap: 5 },
    legendDot: { width: 10, height: 10, borderRadius: 5 },
    legendText: { fontSize: 12, color: c.textMuted },
    chip: { borderWidth: 1, borderColor: c.border, borderRadius: 16, paddingHorizontal: 12, paddingVertical: 6 },
    chipOn: { backgroundColor: c.link, borderColor: c.link },
    chipText: { fontSize: 13, color: c.text },
    chipOnText: { color: '#fff', fontWeight: '600' },

    headerCell: { borderBottomWidth: 1, borderBottomColor: c.border },
    weekHead: { alignItems: 'center', justifyContent: 'center', borderLeftWidth: StyleSheet.hairlineWidth, borderLeftColor: c.border },
    weekNow: { backgroundColor: c.link + '18' },
    weekNum: { fontSize: 11, fontWeight: '600', color: c.textMuted },
    weekNumNow: { color: c.link },
    weekMonth: { fontSize: 10, color: c.textMuted },

    projectName: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 8, backgroundColor: c.surface, borderTopWidth: 1, borderTopColor: c.border },
    projectRow: { backgroundColor: c.surface, borderTopWidth: 1, borderTopColor: c.border },
    projDot: { width: 10, height: 10, borderRadius: 5 },
    projectText: { flex: 1, fontSize: 15, fontWeight: '700', color: c.text },
    projectPct: { fontSize: 13, fontWeight: '700', color: c.text },
    fold: { width: 12, fontSize: 12, color: c.textMuted },

    phaseName: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingRight: 8 },
    phaseText: { flex: 1, fontSize: 13, fontWeight: '600', color: c.text },
    subText: { flex: 1, fontSize: 12, color: c.textMuted },
    doneText: { color: c.textMuted, textDecorationLine: 'line-through' },

    row: { justifyContent: 'center' },
    bar: { position: 'absolute', borderWidth: 1, overflow: 'hidden', justifyContent: 'center' },
    barPct: { position: 'absolute', fontSize: 12, fontWeight: '700' },
    gridLine: { position: 'absolute', bottom: 0, width: StyleSheet.hairlineWidth, backgroundColor: c.border },
    todayLine: { position: 'absolute', top: 0, bottom: 0, width: 2, backgroundColor: c.link },
  });
}
