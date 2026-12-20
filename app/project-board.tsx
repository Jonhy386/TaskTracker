// Project board: a second take on Project plans, task-first instead of
// phase-first. One project at a time (same pick as Project plans). At the
// top: the project's % and a strip of phase tiles (tap one to filter the
// board to that phase and everything inside it). Below: the project's tasks
// in four lanes, This week / Later / Waiting / Done, each row with its phase
// and a small date. Lanes sit side by side on wide screens, stacked on phones.
import { useFocusEffect, useRouter } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { AssigneeChip } from '../components/OthersTasks';
import { phasePath } from '../components/PhasePicker';
import { isMeeting, isRepeatingTask } from '../lib/meetings';
import {
  isManaged,
  loadPhases,
  phaseAndDescendants,
  phaseStatuses,
  projectProgress,
  type PhaseRiskLevel,
  type ProjectPhase,
} from '../lib/projectPlan';
import { isoWeek } from '../lib/planEmail';
import { listOthersTasks, listProjects, listTasks, updateTask, waitsForIds } from '../lib/queries';
import { useRemoteRefresh } from '../lib/remoteChanges';
import { useThemeColors, type ThemeColors } from '../lib/theme';
import type { Project, Task } from '../lib/types';
import { useSession } from '../lib/useSession';
import { fromDateKey, startOfWeek, toDateKey, type WorkSettings } from '../lib/workCalendar';
import { getCachedWorkSettings, loadWorkSettings } from '../lib/workSettings';
import { getCachedWeekPlan, loadWeekPlan } from '../lib/weekPlans';
import { currentEstimate } from '../lib/estimate';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dateTag = (k: string) => `${Number(k.slice(8, 10))}/${MONTHS[Number(k.slice(5, 7)) - 1]}`;
const fmtH = (h: number) => `${Math.round(h * 10) / 10}h`;
const isOpen = (t: Task) => t.status === 'not_started' || t.status === 'in_progress';

const LEVEL: Record<PhaseRiskLevel, string> = {
  ok: '#059669',
  tight: '#D97706',
  at_risk: '#DC2626',
  overdue: '#DC2626',
  no_tasks: '#94A3B8',
  done: '#94A3B8',
};

// Same remembered project as Project plans.
const SELECTED_KEY = 'project_plans_selected';
function readSelected(): string | null {
  if (Platform.OS !== 'web') return null;
  try {
    return window.localStorage.getItem(SELECTED_KEY);
  } catch {
    return null;
  }
}
function writeSelected(id: string) {
  if (Platform.OS !== 'web') return;
  try {
    window.localStorage.setItem(SELECTED_KEY, id);
  } catch {
    // ignore
  }
}

type Lane = 'week' | 'later' | 'waiting' | 'done';
const LANES: { key: Lane; icon: string; label: string }[] = [
  { key: 'week', icon: '🔥', label: 'This week' },
  { key: 'later', icon: '⏭', label: 'Later' },
  { key: 'waiting', icon: '⏳', label: 'Waiting' },
  { key: 'done', icon: '✓', label: 'Done' },
];

export default function ProjectBoardScreen() {
  const db = useSQLiteContext();
  const router = useRouter();
  const c = useThemeColors();
  const styles = useMemo(() => createStyles(c), [c]);
  const { session } = useSession();
  const userId = session?.user.id;
  const { width } = useWindowDimensions();
  const wide = width >= 900;

  const [loading, setLoading] = useState(true);
  const [projects, setProjects] = useState<Project[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [others, setOthers] = useState<Task[]>([]);
  const [phases, setPhases] = useState<ProjectPhase[]>([]);
  const [settings, setSettings] = useState<WorkSettings>(getCachedWorkSettings());
  const [plannedIds, setPlannedIds] = useState<Set<string>>(new Set());
  const [selectedId, setSelectedId] = useState<string | null>(readSelected());
  const [phaseFilter, setPhaseFilter] = useState<string | null>(null);
  const [showDone, setShowDone] = useState(false);

  const reload = useCallback(async () => {
    if (!userId) return;
    const monday = toDateKey(startOfWeek(new Date()));
    const [p, t, o, ph, s, plan] = await Promise.all([
      listProjects(db),
      listTasks(db),
      listOthersTasks(db),
      loadPhases(userId),
      loadWorkSettings(userId),
      loadWeekPlan(userId, monday).catch(() => getCachedWeekPlan(monday)),
    ]);
    setProjects(p);
    setTasks(t);
    setOthers(o);
    setPhases(ph);
    setSettings(s);
    setPlannedIds(new Set((plan?.days ?? []).flatMap((d) => d.items.filter((i) => !i.meeting).map((i) => i.task_id))));
    setLoading(false);
  }, [db, userId]);
  useRemoteRefresh(reload);
  useFocusEffect(
    useCallback(() => {
      reload();
    }, [reload])
  );

  const today = toDateKey(new Date());
  const friday = toDateKey(new Date(startOfWeek(new Date()).getTime() + 4 * 86_400_000));
  const statuses = useMemo(() => phaseStatuses({ phases, tasks, projects, settings }), [phases, tasks, projects, settings]);
  const managed = projects.filter((p) => p.kind === 'work' && !p.is_closed && isManaged(p));
  const project = managed.find((p) => p.id === selectedId) ?? managed[0];

  if (loading) {
    return (
      <View style={[styles.container, { justifyContent: 'center' }]}>
        <ActivityIndicator />
      </View>
    );
  }
  if (!project) {
    return (
      <View style={[styles.container, { alignItems: 'center', justifyContent: 'center' }]}>
        <Pressable onPress={() => router.push('/project-plans')}>
          <Text style={styles.link}>Project plans →</Text>
        </Pressable>
      </View>
    );
  }

  const own = phases.filter((p) => p.project_id === project.id);
  const top = own.filter((p) => !p.parent_id).sort((a, b) => a.target_date.localeCompare(b.target_date) || a.name.localeCompare(b.name));
  const prog = projectProgress(own);
  const inFilter = phaseFilter ? phaseAndDescendants(own, phaseFilter) : null;
  const allById = new Map([...tasks, ...others].map((t) => [t.id, t]));
  const projectTasks = [...tasks, ...others].filter(
    (t) => t.project_id === project.id && !isMeeting(t) && !isRepeatingTask(t) && t.status !== 'cancelled' && (!inFilter || (!!t.phase_id && inFilter.has(t.phase_id)))
  );

  const laneOf = (t: Task): Lane => {
    if (!isOpen(t)) return 'done';
    const waitsOpen = waitsForIds(t).some((id) => {
      const d = allById.get(id);
      return !!d && isOpen(d);
    });
    if (t.assignee?.trim() || t.waiting_on || waitsOpen) return 'waiting';
    if (plannedIds.has(t.id) || t.status === 'in_progress' || (!!t.due_date && t.due_date <= friday)) return 'week';
    return 'later';
  };
  const byLane: Record<Lane, Task[]> = { week: [], later: [], waiting: [], done: [] };
  for (const t of projectTasks) byLane[laneOf(t)].push(t);
  const byDue = (a: Task, b: Task) => (a.due_date ?? '9999').localeCompare(b.due_date ?? '9999');
  (Object.keys(byLane) as Lane[]).forEach((k) => byLane[k].sort(byDue));
  const next = project.next_action_task_id ? allById.get(project.next_action_task_id) : undefined;

  function select(id: string) {
    setSelectedId(id);
    writeSelected(id);
    setPhaseFilter(null);
  }
  async function toggle(t: Task) {
    await updateTask(db, t.id, { status: isOpen(t) ? 'done' : 'not_started' });
    reload();
  }

  const row = (t: Task) => {
    const lane = laneOf(t);
    const blocker = waitsForIds(t)
      .map((id) => allById.get(id))
      .find((d) => !!d && isOpen(d));
    const est = currentEstimate(t);
    return (
      <View key={t.id} style={[styles.card, t.id === next?.id && styles.cardNext]}>
        <Pressable hitSlop={8} onPress={() => toggle(t)} style={[styles.check, !isOpen(t) && styles.checkOn]}>
          {!isOpen(t) && <Text style={styles.checkMark}>✓</Text>}
        </Pressable>
        <Pressable style={{ flex: 1 }} onPress={() => router.push(`/task/${t.id}`)}>
          <Text style={[styles.cardTitle, !isOpen(t) && styles.doneText]} numberOfLines={2}>
            {t.id === next?.id ? '⭐ ' : ''}
            {t.title}
          </Text>
          <View style={styles.cardMeta}>
            {!!t.phase_id && !phaseFilter && (
              <Text style={styles.phaseTag} numberOfLines={1}>
                {phasePath(own, t.phase_id)}
              </Text>
            )}
            {!!t.due_date && isOpen(t) && <Text style={[styles.meta, t.due_date < today && styles.late]}>{dateTag(t.due_date)}</Text>}
            {lane !== 'done' && !t.assignee?.trim() && est != null && <Text style={styles.meta}>{fmtH(est)}</Text>}
          </View>
          {lane === 'waiting' && (blocker || t.waiting_on) && (
            <Text style={styles.waitLine} numberOfLines={1}>
              🔒 {blocker ? blocker.title : t.waiting_on}
            </Text>
          )}
        </Pressable>
        {!!t.assignee?.trim() && <AssigneeChip name={t.assignee} />}
      </View>
    );
  };

  const lane = (k: Lane) => {
    const meta = LANES.find((l) => l.key === k)!;
    const list = byLane[k];
    const folded = k === 'done' && !showDone;
    return (
      <View key={k} style={[styles.lane, wide && styles.laneWide]}>
        <Pressable style={styles.laneHead} onPress={() => k === 'done' && setShowDone(!showDone)}>
          <Text style={styles.laneTitle}>
            {meta.icon} {meta.label}
          </Text>
          <View style={styles.countPill}>
            <Text style={styles.countText}>{list.length}</Text>
          </View>
        </Pressable>
        {!folded && list.map(row)}
        {!folded && list.length === 0 && <Text style={[styles.meta, { padding: 8 }]}>—</Text>}
      </View>
    );
  };

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      {/* project switcher */}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, paddingBottom: 4 }}>
        {managed.map((p) => {
          const on = p.id === project.id;
          return (
            <Pressable key={p.id} onPress={() => select(p.id)} style={[styles.pill, on && { backgroundColor: p.color, borderColor: p.color }]}>
              <Text style={[styles.pillText, on && { color: '#fff' }]}>{p.name}</Text>
            </Pressable>
          );
        })}
      </ScrollView>

      {/* hero: % + next action */}
      <View style={[styles.hero, wide && { flexDirection: 'row', alignItems: 'center' }]}>
        <View style={[styles.pctCard, wide && { width: 220 }]}>
          <Text style={styles.ringPct}>{Math.round(prog.client)}%</Text>
          <View style={styles.bigBar}>
            <View style={{ width: `${Math.min(100, prog.client)}%`, height: '100%', backgroundColor: project.color, borderRadius: 6 }} />
          </View>
          <Text style={styles.ringSub}>client · you {Math.round(prog.mine)}%</Text>
        </View>
        <View style={{ flex: 1, gap: 8 }}>
          {next && isOpen(next) ? (
            <Pressable style={styles.nextCard} onPress={() => router.push(`/task/${next.id}`)}>
              <Text style={styles.nextLabel}>⭐ NEXT</Text>
              <Text style={styles.nextTitle} numberOfLines={2}>
                {next.title}
              </Text>
            </Pressable>
          ) : (
            <Pressable style={[styles.nextCard, { borderColor: c.danger }]} onPress={() => router.push(`/project-plans?project=${project.id}`)}>
              <Text style={[styles.nextLabel, { color: c.danger }]}>⭐ NEXT ACTION?</Text>
            </Pressable>
          )}
          <View style={styles.statRow}>
            <Stat styles={styles} n={byLane.week.length} label="this week" />
            <Stat styles={styles} n={byLane.waiting.length} label="waiting" />
            <Stat styles={styles} n={byLane.done.length} label="done" />
          </View>
        </View>
      </View>

      {/* phase strip: tap to filter */}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, paddingVertical: 4 }}>
        {top.map((ph) => {
          const s = statuses.get(ph.id);
          const color = LEVEL[s?.level ?? 'no_tasks'];
          const on = phaseFilter === ph.id;
          const pct = ph.client_pct ?? 0;
          return (
            <Pressable key={ph.id} onPress={() => setPhaseFilter(on ? null : ph.id)} style={[styles.phaseTile, { borderTopColor: color }, on && styles.phaseTileOn]}>
              <Text style={[styles.phaseName, ph.done && styles.doneText]} numberOfLines={2}>
                {ph.name}
              </Text>
              <Text style={styles.meta}>W{isoWeek(ph.target_date)}</Text>
              <View style={styles.tileBar}>
                <View style={{ width: `${Math.min(100, pct)}%`, height: '100%', backgroundColor: color, borderRadius: 3 }} />
              </View>
              <Text style={[styles.tilePct, { color }]}>{Math.round(pct)}%</Text>
            </Pressable>
          );
        })}
      </ScrollView>
      {phaseFilter && (
        <Pressable onPress={() => setPhaseFilter(null)} style={styles.filterChip}>
          <Text style={styles.filterText}>{phasePath(own, phaseFilter)} ✕</Text>
        </Pressable>
      )}

      {/* lanes */}
      <View style={[styles.lanes, wide && { flexDirection: 'row', alignItems: 'flex-start' }]}>{LANES.map((l) => lane(l.key))}</View>

      <Pressable
        style={styles.fab}
        onPress={() => router.push({ pathname: '/new-task', params: { prefillProjectId: project.id, ...(phaseFilter ? { phaseId: phaseFilter } : {}) } })}
      >
        <Text style={styles.fabText}>＋ Task</Text>
      </Pressable>
    </ScrollView>
  );
}

function Stat({ styles, n, label }: { styles: ReturnType<typeof createStyles>; n: number; label: string }) {
  return (
    <View style={styles.stat}>
      <Text style={styles.statN}>{n}</Text>
      <Text style={styles.meta}>{label}</Text>
    </View>
  );
}

function createStyles(c: ThemeColors) {
  return StyleSheet.create({
    container: { flex: 1, backgroundColor: c.background },
    content: { padding: 16, paddingBottom: 80, width: '100%', maxWidth: 1200, alignSelf: 'center', gap: 14 },
    link: { fontSize: 15, color: c.link, fontWeight: '600' },
    meta: { fontSize: 12, color: c.textMuted },
    late: { color: c.danger, fontWeight: '700' },
    doneText: { color: c.textMuted, textDecorationLine: 'line-through' },

    pill: { borderWidth: 1, borderColor: c.border, borderRadius: 18, paddingHorizontal: 14, paddingVertical: 7 },
    pillText: { fontSize: 14, fontWeight: '600', color: c.text },

    hero: { gap: 14 },
    pctCard: { backgroundColor: c.surface, borderRadius: 12, padding: 14, borderWidth: 1, borderColor: c.border, gap: 8 },
    bigBar: { height: 12, borderRadius: 6, backgroundColor: c.surfaceAlt, overflow: 'hidden' },
    ringPct: { fontSize: 40, fontWeight: '800', color: c.text },
    ringSub: { fontSize: 11, color: c.textMuted },
    nextCard: { borderWidth: 1.5, borderColor: '#F59E0B', backgroundColor: '#F59E0B14', borderRadius: 12, padding: 12 },
    nextLabel: { fontSize: 11, fontWeight: '800', color: '#B45309', letterSpacing: 0.5 },
    nextTitle: { fontSize: 16, fontWeight: '600', color: c.text, marginTop: 2 },
    statRow: { flexDirection: 'row', gap: 8 },
    stat: { flex: 1, backgroundColor: c.surface, borderRadius: 10, padding: 10, borderWidth: 1, borderColor: c.border },
    statN: { fontSize: 22, fontWeight: '800', color: c.text },

    phaseTile: { width: 128, backgroundColor: c.surface, borderRadius: 10, padding: 10, borderWidth: 1, borderColor: c.border, borderTopWidth: 4, gap: 4 },
    phaseTileOn: { borderColor: c.link, borderWidth: 2, borderTopWidth: 4 },
    phaseName: { fontSize: 13, fontWeight: '700', color: c.text, minHeight: 34 },
    tileBar: { height: 6, borderRadius: 3, backgroundColor: c.surfaceAlt, overflow: 'hidden' },
    tilePct: { fontSize: 13, fontWeight: '800' },
    filterChip: { alignSelf: 'flex-start', backgroundColor: c.link, borderRadius: 14, paddingHorizontal: 12, paddingVertical: 5 },
    filterText: { color: '#fff', fontWeight: '600', fontSize: 13 },

    lanes: { gap: 12 },
    lane: { backgroundColor: c.surfaceAlt, borderRadius: 12, padding: 8, gap: 6 },
    laneWide: { flex: 1 },
    laneHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 4, paddingVertical: 4 },
    laneTitle: { fontSize: 14, fontWeight: '700', color: c.text },
    countPill: { backgroundColor: c.background, borderRadius: 10, paddingHorizontal: 8, paddingVertical: 1 },
    countText: { fontSize: 12, fontWeight: '700', color: c.textMuted },
    card: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, backgroundColor: c.background, borderRadius: 10, padding: 10, borderWidth: 1, borderColor: c.border },
    cardNext: { borderColor: '#F59E0B', borderWidth: 1.5 },
    cardTitle: { fontSize: 14, color: c.text, fontWeight: '500' },
    cardMeta: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 4, alignItems: 'center' },
    phaseTag: { fontSize: 11, color: c.link, backgroundColor: c.link + '14', borderRadius: 6, paddingHorizontal: 6, paddingVertical: 1, maxWidth: 200 },
    waitLine: { fontSize: 12, color: c.warning, marginTop: 4 },
    check: { width: 22, height: 22, borderRadius: 11, borderWidth: 2, borderColor: c.border, alignItems: 'center', justifyContent: 'center', marginTop: 1 },
    checkOn: { backgroundColor: '#059669', borderColor: '#059669' },
    checkMark: { color: '#fff', fontSize: 12, fontWeight: '800' },

    fab: { alignSelf: 'center', backgroundColor: c.link, borderRadius: 22, paddingHorizontal: 20, paddingVertical: 10, marginTop: 4 },
    fabText: { color: '#fff', fontWeight: '700', fontSize: 15 },
  });
}
