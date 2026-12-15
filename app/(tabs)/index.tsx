import { useFocusEffect, useRouter } from 'expo-router';
import { useRemoteRefresh } from '../../lib/remoteChanges';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ElapsedTime } from '../../components/ElapsedTime';
import { formatDuration, formatHours } from '../../lib/format';
import { hapticImpact } from '../../lib/haptics';
import {
  getRunningSession,
  getTask,
  getTotalsForDateRange,
  listIdeas,
  listPausedSessions,
  pauseTimer,
  type PausedTimer,
  listPendingTasksWithDueDate,
  listProjects,
  listTasks,
  startProjectTimer,
  startTimer,
  stopTimer,
} from '../../lib/queries';
import { useThemeColors, type ThemeColors } from '../../lib/theme';
import type { Idea, Project, Task, TimeSession } from '../../lib/types';
import type { PlanItem } from '../../lib/planner';
import { useSession } from '../../lib/useSession';
import { getCachedWeekPlan, loadWeekPlan } from '../../lib/weekPlans';
import { fromDateKey, isWorkDay, startOfWeek, toDateKey } from '../../lib/workCalendar';
import { getCachedWorkSettings } from '../../lib/workSettings';
import { MeetingLogButton } from '../../components/MeetingLogButton';
import { effectiveDue, formatMeetingTime, occursOn } from '../../lib/meetings';
import { useIsDesktop } from '../../lib/useDesktop';
import { TodayDesktop } from '../../components/desktop/TodayDesktop';
import { PausedTimers } from '../../components/PausedTimers';

function toDateString(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

// Desktop gets its own layout (one working list + side panel); see
// components/desktop/TodayDesktop.tsx. The phone layout below is unchanged.
export default function TodayScreen() {
  const isDesktop = useIsDesktop();
  return isDesktop ? <TodayDesktop /> : <TodayMobile />;
}

function TodayMobile() {
  const db = useSQLiteContext();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  // Desktop: two columns (day on the left, ideas on the right), no floating buttons.
  const isDesktop = useIsDesktop();
  const c = useThemeColors();
  const styles = useMemo(() => createStyles(c), [c]);
  const [tasksToday, setTasksToday] = useState<Task[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [running, setRunning] = useState<TimeSession | null>(null);
  const [runningTaskTitle, setRunningTaskTitle] = useState<string | null>(null);
  const [recentIdeas, setRecentIdeas] = useState<Idea[]>([]);
  const [weekSeconds, setWeekSeconds] = useState(0);
  const [plannedToday, setPlannedToday] = useState<{ item: PlanItem; task: Task | null }[] | null>(null);
  const { session } = useSession();
  const [picking, setPicking] = useState(false);
  const [pickSearch, setPickSearch] = useState('');
  const [openTasks, setOpenTasks] = useState<Task[]>([]);
  const [meetingsToday, setMeetingsToday] = useState<Task[]>([]);
  const [paused, setPaused] = useState<PausedTimer[]>([]);

  const reload = useCallback(async () => {
    const now = new Date();
    const today = toDateString(now);
    const weekAgo = toDateString(new Date(now.getTime() - 6 * 24 * 60 * 60 * 1000));
    const [pendingTasks, projectRows, runningSession, ideas, weekTotals] = await Promise.all([
      listPendingTasksWithDueDate(db),
      listProjects(db),
      getRunningSession(db),
      listIdeas(db),
      getTotalsForDateRange(db, weekAgo, today),
    ]);
    setPaused(await listPausedSessions(db));
    setTasksToday(pendingTasks.filter((t) => t.task_type !== 'meeting' && effectiveDue(t, (d) => !isWorkDay(getCachedWorkSettings(), fromDateKey(d))) === today));
    setProjects(projectRows);
    setRunning(runningSession);
    setRecentIdeas(ideas.slice(0, 5));
    setWeekSeconds(weekTotals.reduce((sum, row) => sum + (row.total_seconds ?? 0), 0));
    setRunningTaskTitle(
      runningSession?.task_id ? (await getTask(db, runningSession.task_id))?.title ?? null : null
    );
    const weekKey = toDateKey(startOfWeek(now));
    const todayKey = toDateKey(now);
    const plan = session ? await loadWeekPlan(session.user.id, weekKey) : getCachedWeekPlan(weekKey);
    const day = plan?.days.find((d) => d.date === todayKey);
    const allTasks = await listTasks(db);
    setMeetingsToday(
      allTasks
        .filter((t) => occursOn(t, todayKey))
        .sort((a, b) => (a.start_time ?? '').localeCompare(b.start_time ?? ''))
    );
    setPlannedToday(
      plan ? await Promise.all((day?.items ?? []).filter((i) => !i.meeting).map(async (item) => ({ item, task: await getTask(db, item.task_id) }))) : null
    );
  }, [db, session]);

  useRemoteRefresh(reload);

  useFocusEffect(
    useCallback(() => {
      reload();
    }, [reload])
  );

  const projectById = new Map(projects.map((p) => [p.id, p]));
  const activeProjectCount = projects.filter((p) => !p.is_closed).length;

  async function openPicker() {
    const all = await listTasks(db);
    setOpenTasks(all.filter((t) => t.status === 'not_started' || t.status === 'in_progress'));
    setPickSearch('');
    setPicking(true);
  }

  async function handleStartTask(taskId: string) {
    hapticImpact();
    await startTimer(db, taskId);
    setPicking(false);
    reload();
  }

  async function handleStartProject(projectId: string) {
    hapticImpact();
    await startProjectTimer(db, projectId);
    setPicking(false);
    reload();
  }

  // Planned today first, then in progress, then work before personal, then the rest.
  const plannedIds = new Set((plannedToday ?? []).map((p) => p.item.task_id));
  const pickRank = (t: Task) =>
    (plannedIds.has(t.id) ? 0 : 4) +
    (t.status === 'in_progress' ? 0 : 2) +
    (projectById.get(t.project_id)?.kind === 'work' ? 0 : 1);
  const q = pickSearch.trim().toLowerCase();
  const pickList = openTasks
    .filter((t) => t.id !== running?.task_id && (!q || t.title.toLowerCase().includes(q)))
    .sort((a, b) => pickRank(a) - pickRank(b))
    .slice(0, 8);

  async function handleStop() {
    if (running) {
      hapticImpact();
      await stopTimer(db, running.id);
      reload();
    }
  }

  function handlePromote(idea: Idea) {
    router.push({
      pathname: '/new-task',
      params: {
        prefillTitle: encodeURIComponent(idea.title),
        prefillDescription: encodeURIComponent(idea.body),
        prefillProjectId: idea.project_id ?? '',
        ideaId: idea.id,
      },
    });
  }

  return (
    <View style={styles.flex}>
      <ScrollView style={styles.container} contentContainerStyle={[styles.content, isDesktop && styles.contentDesktop]}>
        <View style={isDesktop ? styles.colMain : styles.col}>
        <View style={styles.statRow}>
          <View style={styles.statTile}>
            <View style={[styles.statAccent, { backgroundColor: c.link }]} />
            <Text style={styles.statValue}>{tasksToday.length}</Text>
            <Text style={styles.statLabel}>Due today</Text>
          </View>
          <View style={styles.statTile}>
            <View style={[styles.statAccent, { backgroundColor: '#34D399' }]} />
            <Text style={styles.statValue}>{weekSeconds > 0 ? formatDuration(weekSeconds) : '0m'}</Text>
            <Text style={styles.statLabel}>This week</Text>
          </View>
          <View style={styles.statTile}>
            <View style={[styles.statAccent, { backgroundColor: '#A78BFA' }]} />
            <Text style={styles.statValue}>{activeProjectCount}</Text>
            <Text style={styles.statLabel}>Active projects</Text>
          </View>
        </View>

        <View style={styles.runningCard}>
          {running ? (
            <>
              <View style={styles.runningInfo}>
                <Text style={styles.runningLabel}>
                  {runningTaskTitle ?? projectById.get(running.project_id)?.name ?? 'Timer'}
                </Text>
                <ElapsedTime startTime={running.start_time} style={styles.runningTime} />
              </View>
              {/* Switch: pick another task; this one pauses and comes back on Stop. */}
              <Pressable
                style={[styles.pauseButton, picking && styles.cancelButton]}
                onPress={() => (picking ? setPicking(false) : openPicker())}
              >
                <Text style={styles.pauseButtonText}>{picking ? 'Cancel' : '⇄'}</Text>
              </Pressable>
              <Pressable
                style={styles.pauseButton}
                onPress={async () => {
                  hapticImpact();
                  await pauseTimer(db);
                  reload();
                }}
              >
                <Text style={styles.pauseButtonText}>⏸</Text>
              </Pressable>
              <Pressable style={styles.stopButton} onPress={handleStop}>
                <Text style={styles.stopButtonText}>Stop</Text>
              </Pressable>
            </>
          ) : (
            <>
              <View style={styles.runningIconCircle}>
                <Text style={styles.runningIconText}>⏱</Text>
              </View>
              <View style={styles.runningInfo}>
                <Text style={styles.runningLabel}>Running Timer</Text>
                <Text style={styles.emptyText}>Nothing running right now.</Text>
              </View>
              <Pressable
                style={[styles.startButton, picking && styles.cancelButton]}
                onPress={() => (picking ? setPicking(false) : openPicker())}
              >
                <Text style={[styles.startButtonText, picking && styles.cancelButtonText]}>
                  {picking ? 'Cancel' : 'Start'}
                </Text>
              </Pressable>
            </>
          )}
        </View>

        {paused.length > 0 && (
          <View style={styles.pausedCard}>
            <PausedTimers paused={paused} hasRunning={!!running} onChange={reload} />
          </View>
        )}

        {picking && (
          <View style={styles.picker}>
            <TextInput
              style={styles.pickerSearch}
              placeholder="Search tasks…"
              placeholderTextColor={c.textMuted}
              value={pickSearch}
              onChangeText={setPickSearch}
              autoFocus
            />
            {pickList.length === 0 ? (
              <Text style={styles.emptyText}>No open tasks match.</Text>
            ) : (
              pickList.map((t) => {
                const project = projectById.get(t.project_id);
                return (
                  <Pressable key={t.id} style={styles.pickerRow} onPress={() => handleStartTask(t.id)}>
                    <View style={[styles.colorDot, { backgroundColor: project?.color ?? '#999' }]} />
                    <View style={styles.rowInfo}>
                      <Text style={styles.pickerTitle} numberOfLines={1}>
                        {t.title}
                      </Text>
                      <Text style={styles.rowMeta}>
                        {project?.name ?? ''}
                        {plannedIds.has(t.id) ? ' · planned today' : t.status === 'in_progress' ? ' · in progress' : ''}
                      </Text>
                    </View>
                    <Text style={styles.pickerPlay}>▶</Text>
                  </Pressable>
                );
              })
            )}
            <Text style={[styles.rowMeta, { marginTop: 8 }]}>Or time a whole project:</Text>
            <View style={styles.pickerChips}>
              {projects
                .filter((p) => !p.is_closed)
                .sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'work' ? -1 : 1))
                .map((p) => (
                  <Pressable key={p.id} style={styles.pickerChip} onPress={() => handleStartProject(p.id)}>
                    <View style={[styles.colorDot, { backgroundColor: p.color }]} />
                    <Text style={styles.pickerChipText}>{p.name}</Text>
                  </Pressable>
                ))}
            </View>
          </View>
        )}

        {meetingsToday.length > 0 && (
          <>
            <Text style={styles.sectionTitle}>Meetings Today</Text>
            {meetingsToday.map((m) => {
              const project = projectById.get(m.project_id);
              return (
                <Pressable key={m.id} style={styles.row} onPress={() => router.push(`/task/${m.id}`)}>
                  <View style={[styles.colorDot, { backgroundColor: project?.color ?? '#999' }]} />
                  <View style={styles.rowInfo}>
                    <Text style={styles.rowTitle}>{m.title}</Text>
                    <Text style={styles.rowMeta}>
                      🗓 {formatMeetingTime(m)} · {project?.name ?? ''}
                    </Text>
                  </View>
                  <MeetingLogButton task={m} date={toDateKey(new Date())} onLogged={reload} />
                </Pressable>
              );
            })}
          </>
        )}

        <View style={styles.sectionTitleRow}>
          <Text style={styles.sectionTitle}>Planned Today</Text>
          <Pressable onPress={() => router.push('/plan-week')} hitSlop={8}>
            <Text style={{ color: c.link, fontSize: 13 }}>Plan my week</Text>
          </Pressable>
        </View>
        {plannedToday === null ? (
          <Text style={styles.emptyText}>No plan for this week yet.</Text>
        ) : plannedToday.length === 0 ? (
          <Text style={styles.emptyText}>Nothing planned today.</Text>
        ) : (
          plannedToday.map(({ item, task }, idx) => {
            const project = task ? projectById.get(task.project_id) : undefined;
            const finished = task?.status === 'done' || task?.status === 'cancelled';
            return (
              <Pressable
                key={item.task_id + idx}
                style={styles.row}
                onPress={() => task && router.push(`/task/${task.id}`)}
              >
                <View style={[styles.colorDot, { backgroundColor: project?.color ?? '#999' }]} />
                <View style={styles.rowInfo}>
                  <Text style={[styles.rowTitle, finished && { textDecorationLine: 'line-through', color: c.textMuted }]}>
                    {task?.title ?? 'Deleted task'}
                  </Text>
                  <Text style={styles.rowMeta}>{project?.name ?? ''}</Text>
                </View>
                <Text style={styles.rowMeta}>{formatHours(item.hours)}</Text>
              </Pressable>
            );
          })
        )}

        {tasksToday.length > 0 && (
          <>
            <Text style={styles.sectionTitle}>Due Today</Text>
            {tasksToday.map((task) => {
              const project = projectById.get(task.project_id);
              return (
                <Pressable
                  key={task.id}
                  style={styles.row}
                  onPress={() => router.push(`/task/${task.id}`)}
                >
                  <View style={[styles.colorDot, { backgroundColor: project?.color ?? '#999' }]} />
                  <View style={styles.rowInfo}>
                    <Text style={styles.rowTitle}>{task.title}</Text>
                    <Text style={styles.rowMeta}>{project?.name ?? 'Unknown project'}</Text>
                  </View>
                  {task.total_time_seconds > 0 && (
                    <Text style={styles.rowMeta}>{formatDuration(task.total_time_seconds)}</Text>
                  )}
                </Pressable>
              );
            })}
          </>
        )}

        </View>
        <View style={isDesktop ? styles.colSide : styles.col}>
        <View style={styles.sectionTitleRow}>
          <Text style={styles.sectionTitle}>Recent Ideas</Text>
          <Pressable onPress={() => router.push('/ideas')} style={styles.seeAllRow}>
            <Text style={styles.seeAllText}>See all</Text>
            <Text style={styles.seeAllChevron}>›</Text>
          </Pressable>
        </View>
        {recentIdeas.length === 0 ? (
          <Text style={styles.emptyText}>No ideas saved yet.</Text>
        ) : (
          recentIdeas.map((idea) => {
            const project = idea.project_id ? projectById.get(idea.project_id) : null;
            return (
              <View
                key={idea.id}
                style={[styles.ideaCard, { borderLeftColor: project?.color ?? c.border }]}
              >
                <Pressable onPress={() => router.push('/ideas')}>
                  <Text style={styles.rowTitle}>{idea.title}</Text>
                  <Text style={styles.rowMeta} numberOfLines={1}>
                    {idea.body}
                  </Text>
                </Pressable>
                <View style={styles.ideaFooterRow}>
                  <Text style={styles.ideaProjectTag}>{project?.name ?? 'No project'}</Text>
                  <Pressable style={styles.promoteButton} onPress={() => handlePromote(idea)}>
                    <Text style={styles.promoteButtonText}>Promote to Task</Text>
                  </Pressable>
                </View>
              </View>
            );
          })
        )}
        </View>
      </ScrollView>

      {!isDesktop && (
      <View style={[styles.fabRow, { bottom: 24 + insets.bottom }]}>
        <Pressable style={styles.fab} onPress={() => router.push('/capture')}>
          <Text style={styles.fabText}>🎤</Text>
        </Pressable>
        <Pressable style={[styles.fab, styles.fabPrimary]} onPress={() => router.push('/new-task')}>
          <Text style={styles.fabTextBold}>＋</Text>
        </Pressable>
      </View>
      )}
    </View>
  );
}

function createStyles(c: ThemeColors) {
  return StyleSheet.create({
    flex: { flex: 1, backgroundColor: c.background },
    container: { flex: 1, backgroundColor: c.background },
    content: { padding: 16, paddingBottom: 120, gap: 20 },
    contentDesktop: { flexDirection: 'row', alignItems: 'flex-start', padding: 28, paddingBottom: 48, gap: 28, width: '100%', maxWidth: 1600, alignSelf: 'center' },
    col: { gap: 20 },
    colMain: { flex: 3, minWidth: 0, gap: 20 },
    colSide: { flex: 2, minWidth: 0, gap: 12 },
    statRow: { flexDirection: 'row', gap: 10 },
    statTile: {
      flex: 1,
      backgroundColor: c.surface,
      borderRadius: 12,
      padding: 12,
      overflow: 'hidden',
    },
    statAccent: { position: 'absolute', top: 0, left: 0, right: 0, height: 3 },
    statValue: { fontSize: 20, fontWeight: '700', color: c.text },
    statLabel: { fontSize: 11, color: c.textSecondary, marginTop: 4 },
    sectionTitle: { fontSize: 15, fontWeight: '600', color: c.text },
    sectionTitleRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
    seeAllRow: { flexDirection: 'row', alignItems: 'center' },
    seeAllText: { fontSize: 13, color: c.link },
    seeAllChevron: { fontSize: 16, color: c.link, marginLeft: 1 },
    emptyText: { color: c.textMuted, fontSize: 13, marginTop: 2 },
    runningCard: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      padding: 14,
      borderRadius: 12,
      backgroundColor: c.surface,
      borderWidth: 1,
      borderColor: c.border,
      gap: 12,
    },
    runningIconCircle: {
      width: 34,
      height: 34,
      borderRadius: 17,
      backgroundColor: c.surfaceAlt,
      alignItems: 'center',
      justifyContent: 'center',
    },
    runningIconText: { fontSize: 15 },
    runningInfo: { flex: 1 },
    runningLabel: { fontSize: 14, fontWeight: '600', color: c.text },
    runningTime: { fontSize: 20, fontWeight: '700', color: c.text, marginTop: 2 },
    pauseButton: { backgroundColor: c.surfaceAlt, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 8, marginRight: 8 },
    pauseButtonText: { color: c.text, fontWeight: '600', fontSize: 14 },
    pausedCard: { backgroundColor: c.surface, borderRadius: 12, padding: 12 },
    stopButton: {
      backgroundColor: c.danger,
      borderRadius: 8,
      paddingHorizontal: 16,
      paddingVertical: 8,
    },
    stopButtonText: { color: '#fff', fontWeight: '600', fontSize: 13 },
    startButton: { backgroundColor: c.accent, borderRadius: 8, paddingHorizontal: 16, paddingVertical: 8 },
    startButtonText: { color: c.accentText, fontWeight: '600', fontSize: 13 },
    cancelButton: { backgroundColor: 'transparent', borderWidth: 1, borderColor: c.border },
    cancelButtonText: { color: c.text },
    picker: { backgroundColor: c.surface, borderRadius: 12, padding: 12, gap: 6, borderWidth: 1, borderColor: c.border },
    pickerSearch: {
      backgroundColor: c.surfaceAlt,
      borderRadius: 8,
      paddingHorizontal: 10,
      paddingVertical: 8,
      color: c.text,
      fontSize: 16,
      marginBottom: 4,
    },
    pickerRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 6 },
    pickerTitle: { fontSize: 14, fontWeight: '600', color: c.text },
    pickerPlay: { color: c.link, fontSize: 14 },
    pickerChips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    pickerChip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: 14,
      backgroundColor: c.surfaceAlt,
    },
    pickerChipText: { fontSize: 13, lineHeight: 18, color: c.text },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      padding: 12,
      borderRadius: 10,
      backgroundColor: c.surface,
      gap: 10,
    },
    colorDot: { width: 10, height: 10, borderRadius: 5 },
    rowInfo: { flex: 1 },
    rowTitle: { fontSize: 15, fontWeight: '600', color: c.text },
    rowMeta: { fontSize: 13, color: c.textSecondary, marginTop: 2 },
    ideaCard: {
      backgroundColor: c.surface,
      borderRadius: 10,
      borderLeftWidth: 4,
      padding: 12,
      gap: 4,
    },
    ideaFooterRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      marginTop: 6,
    },
    ideaProjectTag: { fontSize: 11, color: c.textMuted },
    promoteButton: {
      backgroundColor: c.accent,
      borderRadius: 7,
      paddingHorizontal: 10,
      paddingVertical: 5,
    },
    promoteButtonText: { fontSize: 11, fontWeight: '700', color: c.accentText },
    fabRow: {
      position: 'absolute',
      right: 24,
      flexDirection: 'column',
      gap: 12,
    },
    fab: {
      width: 52,
      height: 52,
      borderRadius: 26,
      backgroundColor: c.surface,
      borderWidth: 1,
      borderColor: c.border,
      alignItems: 'center',
      justifyContent: 'center',
      shadowColor: '#000',
      shadowOffset: { width: 0, height: 2 },
      shadowOpacity: 0.25,
      shadowRadius: 4,
      elevation: 4,
    },
    fabPrimary: { backgroundColor: c.accent, borderWidth: 0 },
    fabText: { fontSize: 22 },
    fabTextBold: { fontSize: 26, fontWeight: '600', color: c.accentText },
  });
}
