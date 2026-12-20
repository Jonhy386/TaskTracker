import { useFocusEffect, useRouter } from "expo-router";
import { useRemoteRefresh } from '../lib/remoteChanges';
import { formatMeetingTime, formatRepeat, isRepeatingTask, nextOpenOccurrence } from "../lib/meetings";
import { formatDateDMY } from "../lib/format";
import { getCachedWorkSettings } from "../lib/workSettings";
import { fromDateKey, isWorkDay, toDateKey } from "../lib/workCalendar";

const skipNonWork = (d: string) => !isWorkDay(getCachedWorkSettings(), fromDateKey(d));
import { useSQLiteContext } from "expo-sqlite";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  FlatList,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ElapsedTime } from "../components/ElapsedTime";
import { SwipeableRow } from "../components/SwipeableRow";
import { showAlert } from "../lib/alert";
import { formatDuration, formatDueDate, formatHours } from "../lib/format";
import { hapticImpact, hapticSuccess, hapticWarning } from "../lib/haptics";
import {
  deleteTask,
  getRunningSession,
  listProjects,
  listTasks,
  markOccurrenceDone,
  markTaskDone,
  startTimer,
  stopTimer,
} from "../lib/queries";
import { useThemeColors, type ThemeColors } from "../lib/theme";
import type { Project, Task, TaskStatus, TimeSession } from "../lib/types";
import { useIsDesktop } from "../lib/useDesktop";
import { TaskDetail } from "./task/[id]";
import { TasksDesktop } from "../components/desktop/TasksDesktop";
import { completeTask } from "../lib/taskActions";
import { checklistProgress } from "../lib/checklist";
import { currentEstimate } from "../lib/estimate";

type StatusFilter = TaskStatus | "waiting" | null;

/** Project filter value for "all personal projects" (null = all work projects). */
const PERSONAL = "__personal";

const STATUS_FILTERS: { label: string; value: StatusFilter }[] = [
  { label: "Active", value: null },
  { label: "⏳ Waiting", value: "waiting" },
  { label: "Not started", value: "not_started" },
  { label: "In progress", value: "in_progress" },
  { label: "Done", value: "done" },
  { label: "Cancelled", value: "cancelled" },
];

// Desktop gets its own layout (filters | grouped list | detail); see
// components/desktop/TasksDesktop.tsx. The phone layout below is unchanged.
export default function TasksScreen() {
  const isDesktop = useIsDesktop();
  return isDesktop ? <TasksDesktop /> : <TasksMobile />;
}

function TasksMobile() {
  const db = useSQLiteContext();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const c = useThemeColors();
  const styles = useMemo(() => createStyles(c), [c]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [running, setRunning] = useState<TimeSession | null>(null);
  const [projectFilter, setProjectFilter] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>(null);
  const [search, setSearch] = useState("");
  // Desktop: the list and the selected task sit side by side.
  const isDesktop = useIsDesktop();
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const reload = useCallback(async () => {
    const [taskRows, projectRows, runningSession] = await Promise.all([
      listTasks(db, {
        projectId: projectFilter && projectFilter !== PERSONAL ? projectFilter : undefined,
        status: statusFilter && statusFilter !== "waiting" ? statusFilter : undefined,
        search: search || undefined,
      }),
      listProjects(db),
      getRunningSession(db),
    ]);
    // The "Active" filter (no explicit status selected) hides done/cancelled
    // tasks by default; pick "Done" or "Cancelled" above to see them.
    // "Waiting": everything stuck on someone else, the most overdue first.
    const open = (t: Task) => t.status !== "done" && t.status !== "cancelled";
    // Personal tasks are hidden unless looked up on purpose: the "Personal"
    // chip, a personal project's chip, or a search.
    const personalIds = new Set(projectRows.filter((p) => p.kind === "personal").map((p) => p.id));
    const scoped = taskRows.filter((t) =>
      projectFilter === PERSONAL ? personalIds.has(t.project_id) : projectFilter || search ? true : !personalIds.has(t.project_id),
    );
    const visibleTasks =
      statusFilter === "waiting"
        ? scoped
            .filter((t) => open(t) && !!t.waiting_on)
            .sort((a, b) => (a.waiting_until ?? "9999").localeCompare(b.waiting_until ?? "9999"))
        : statusFilter === null
          ? scoped.filter(open)
          : scoped;
    setTasks(visibleTasks);
    setProjects(projectRows);
    setRunning(runningSession);
  }, [db, projectFilter, statusFilter, search]);

  useRemoteRefresh(reload);

  useFocusEffect(
    useCallback(() => {
      reload();
    }, [reload]),
  );

  const projectById = new Map(projects.map((p) => [p.id, p]));

  // Desktop: arrow keys move the selection through the list.
  useEffect(() => {
    if (!isDesktop) return;
    function onKey(e: KeyboardEvent) {
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (tasks.length === 0) return;
      e.preventDefault();
      const i = tasks.findIndex((t) => t.id === selectedId);
      const next =
        i === -1 ? 0 : Math.min(tasks.length - 1, Math.max(0, i + (e.key === "ArrowDown" ? 1 : -1)));
      setSelectedId(tasks[next].id);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isDesktop, tasks, selectedId]);

  function openTask(id: string) {
    if (isDesktop) setSelectedId(id);
    else router.push(`/task/${id}`);
  }

  function handleDelete(task: Task) {
    showAlert(
      "Delete task?",
      `"${task.title}" and its tracked time will be removed.`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Delete",
          style: "destructive",
          onPress: async () => {
            hapticWarning();
            await deleteTask(db, task.id);
            reload();
          },
        },
      ],
    );
  }

  async function handleComplete(task: Task) {
    hapticSuccess();
    // Repeating task: Done closes this week's occurrence, not the whole series.
    // A running timer on it stops (and the paused task before it resumes).
    await completeTask(db, task);
    reload();
  }

  const list = (
    <View style={[styles.container, isDesktop && styles.listPane]}>
      {running && running.task_id === null && (
        <View style={styles.projectTimerBanner}>
          <Pressable
            style={styles.projectTimerInfo}
            onPress={() => router.push("/")}
          >
            <Text style={styles.projectTimerText}>
              ⏱ {projectById.get(running.project_id)?.name ?? "Project"} —{" "}
            </Text>
            <ElapsedTime
              startTime={running.start_time}
              style={styles.projectTimerText}
            />
          </Pressable>
          <Pressable
            style={styles.projectTimerStop}
            onPress={async () => {
              hapticImpact();
              await stopTimer(db, running.id);
              reload();
            }}
          >
            <Text style={styles.projectTimerStopText}>Stop</Text>
          </Pressable>
        </View>
      )}

      <TextInput
        style={styles.searchInput}
        value={search}
        onChangeText={setSearch}
        placeholder="🔍 Search tasks"
        placeholderTextColor={c.textMuted}
        clearButtonMode="while-editing"
      />

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.filterRow}
        contentContainerStyle={styles.filterRowContent}
      >
        <FilterChip
          label="All work"
          active={projectFilter === null}
          onPress={() => setProjectFilter(null)}
        />
        {projects
          .filter((p) => (!p.is_closed || p.id === projectFilter) && p.kind !== "personal")
          .map((p) => (
            <FilterChip
              key={p.id}
              label={p.name}
              color={p.color}
              active={projectFilter === p.id}
              onPress={() => setProjectFilter(p.id)}
            />
          ))}
        <FilterChip
          label="Personal"
          active={projectFilter === PERSONAL}
          onPress={() => setProjectFilter(PERSONAL)}
        />
        {/* Personal projects one by one, once personal is picked. */}
        {(projectFilter === PERSONAL || projectById.get(projectFilter ?? "")?.kind === "personal") && projects
          .filter((p) => (!p.is_closed || p.id === projectFilter) && p.kind === "personal")
          .map((p) => (
            <FilterChip
              key={p.id}
              label={p.name}
              color={p.color}
              active={projectFilter === p.id}
              onPress={() => setProjectFilter(p.id)}
            />
          ))}
      </ScrollView>

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.filterRow}
        contentContainerStyle={styles.filterRowContent}
      >
        {STATUS_FILTERS.map((f) => (
          <FilterChip
            key={f.label}
            label={f.label}
            active={statusFilter === f.value}
            onPress={() => setStatusFilter(f.value)}
          />
        ))}
      </ScrollView>

      <FlatList
        data={tasks}
        keyExtractor={(t) => t.id}
        contentContainerStyle={[
          styles.listContent,
          { paddingBottom: 100 + insets.bottom },
        ]}
        ListEmptyComponent={<Text style={styles.emptyText}>No tasks yet.</Text>}
        renderItem={({ item }) => {
          const project = projectById.get(item.project_id);
          const isRunning = running?.task_id === item.id;
          const canComplete =
            item.status !== "done" && item.status !== "cancelled";
          return (
            <SwipeableRow
              onDelete={() => handleDelete(item)}
              onComplete={canComplete ? () => handleComplete(item) : undefined}
            >
              <Pressable
                style={[styles.taskRow, isDesktop && item.id === selectedId && styles.taskRowSelected]}
                onPress={() => openTask(item.id)}
              >
                <View
                  style={[
                    styles.colorDot,
                    { backgroundColor: project?.color ?? "#999" },
                  ]}
                />
                <View style={styles.taskInfo}>
                  <Text style={styles.taskTitle}>{item.blocked && item.status !== "done" && item.status !== "cancelled" ? "🔒 " : ""}{item.title}</Text>
                  <Text style={styles.taskMeta}>
                    {project?.name ?? "Unknown project"}
                    {item.task_type === "meeting"
                      ? ` · 🗓 ${item.repeat_days ? formatRepeat(item) : item.due_date ? formatDueDate(item.due_date) : ""} ${formatMeetingTime(item)}`
                      : isRepeatingTask(item)
                        ? ` · 🔁 ${formatRepeat(item)}${(() => { const n = nextOpenOccurrence(item, skipNonWork); return n ? ` · next ${formatDueDate(n)}` : ""; })()}`
                        : item.due_date
                          ? ` · ${formatDueDate(item.due_date)}${item.start_date ? ` · from ${formatDateDMY(item.start_date).slice(0, 5)}` : ""}`
                          : item.start_date
                            ? ` · from ${formatDateDMY(item.start_date).slice(0, 5)}`
                            : ""}
                    {item.task_type === "meeting"
                      ? ""
                      : currentEstimate(item) != null
                      ? ` · ${item.total_time_seconds > 0 ? `${formatDuration(item.total_time_seconds)} / ` : "est. "}${formatHours(currentEstimate(item)!)}`
                      : item.total_time_seconds > 0
                        ? ` · ${formatDuration(item.total_time_seconds)}`
                        : ""}
                    {checklistProgress(item) ? ` · ☑ ${checklistProgress(item)}` : ""}
                    {item.created_by === "claude" ? " · 🤖 Claude" : ""}
                  </Text>
                  {!!item.waiting_on && item.status !== "done" && item.status !== "cancelled" && (
                    <Text
                      style={[
                        styles.taskMeta,
                        !!item.waiting_until && item.waiting_until < toDateKey(new Date()) && { color: c.danger },
                      ]}
                    >
                      ⏳ {item.waiting_on}
                      {item.waiting_until ? ` · by ${formatDueDate(item.waiting_until)}` : ""}
                    </Text>
                  )}
                </View>
                {isRunning && running ? (
                  <View style={styles.runningBadge}>
                    <Text style={styles.runningDot}>●</Text>
                    <ElapsedTime
                      startTime={running.start_time}
                      style={styles.runningText}
                    />
                  </View>
                ) : (
                  <>
                    <StatusBadge status={item.status} />
                    {canComplete && item.task_type !== "meeting" && (
                      <Pressable
                        hitSlop={8}
                        style={styles.playButton}
                        onPress={async () => {
                          hapticImpact();
                          await startTimer(db, item.id);
                          reload();
                        }}
                      >
                        <Text style={styles.playText}>▶</Text>
                      </Pressable>
                    )}
                  </>
                )}
              </Pressable>
            </SwipeableRow>
          );
        }}
      />

      {!isDesktop && (
      <View style={[styles.fabRow, { bottom: 24 + insets.bottom }]}>
        <Pressable style={styles.fab} onPress={() => router.push("/capture")}>
          <Text style={styles.fabText}>🎤</Text>
        </Pressable>
        <Pressable
          style={[styles.fab, styles.fabPrimary]}
          onPress={() => router.push("/new-task")}
        >
          <Text style={styles.fabTextBold}>＋</Text>
        </Pressable>
      </View>
      )}
    </View>
  );

  if (!isDesktop) return list;
  return (
    <View style={styles.split}>
      {list}
      <View style={styles.detailPane}>
        {selectedId ? (
          <TaskDetail
            key={selectedId}
            id={selectedId}
            embedded
            onChanged={reload}
            onDeleted={() => setSelectedId(null)}
          />
        ) : (
          <View style={styles.detailEmpty}>
            <Text style={styles.emptyText}>Select a task to see its details.</Text>
            <Text style={styles.detailHint}>↑ ↓ to move through the list · N for a new task</Text>
          </View>
        )}
      </View>
    </View>
  );
}

function FilterChip({
  label,
  active,
  color,
  onPress,
}: {
  label: string;
  active: boolean;
  color?: string;
  onPress: () => void;
}) {
  const c = useThemeColors();
  const styles = useMemo(() => createStyles(c), [c]);
  return (
    <Pressable
      onPress={onPress}
      style={[
        styles.chip,
        active && styles.chipActive,
        color && active ? { backgroundColor: color } : null,
      ]}
    >
      <Text style={[styles.chipText, active && styles.chipTextActive]}>
        {label}
      </Text>
    </Pressable>
  );
}

function StatusBadge({ status }: { status: TaskStatus }) {
  const c = useThemeColors();
  const styles = useMemo(() => createStyles(c), [c]);
  const labels: Record<TaskStatus, string> = {
    not_started: "Not started",
    in_progress: "In progress",
    done: "Done",
    cancelled: "Cancelled",
  };
  return (
    <View style={styles.statusBadge}>
      <Text style={styles.statusBadgeText}>{labels[status]}</Text>
    </View>
  );
}

function createStyles(c: ThemeColors) {
  return StyleSheet.create({
    container: { flex: 1, backgroundColor: c.background },
    split: { flex: 1, flexDirection: "row", backgroundColor: c.background },
    listPane: { flexGrow: 0, flexShrink: 0, flexBasis: 440, width: 440, borderRightWidth: 1, borderRightColor: c.border },
    detailPane: { flex: 1, backgroundColor: c.background },
    detailEmpty: { flex: 1, alignItems: "center", justifyContent: "center", gap: 6 },
    detailHint: { fontSize: 12, color: c.textMuted },
    taskRowSelected: { backgroundColor: c.surfaceAlt, borderWidth: 1, borderColor: c.text, padding: 11 },
    projectTimerBanner: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      marginHorizontal: 12,
      marginTop: 8,
      padding: 12,
      borderRadius: 10,
      backgroundColor: c.warningBg,
    },
    projectTimerInfo: { flexDirection: "row", flex: 1 },
    projectTimerText: { fontSize: 14, fontWeight: "600", color: c.warning },
    projectTimerStop: {
      backgroundColor: c.danger,
      borderRadius: 8,
      paddingHorizontal: 14,
      paddingVertical: 6,
    },
    projectTimerStopText: { color: "#fff", fontWeight: "600", fontSize: 13 },
    searchInput: {
      marginHorizontal: 12,
      marginTop: 8,
      borderWidth: 1,
      borderColor: c.border,
      borderRadius: 8,
      paddingHorizontal: 12,
      paddingVertical: 8,
      fontSize: 14,
      color: c.text,
    },
    fabRow: {
      position: "absolute",
      right: 24,
      flexDirection: "column",
      gap: 12,
    },
    fab: {
      width: 52,
      height: 52,
      borderRadius: 26,
      backgroundColor: c.surface,
      borderWidth: 1,
      borderColor: c.border,
      alignItems: "center",
      justifyContent: "center",
      shadowColor: "#000",
      shadowOffset: { width: 0, height: 2 },
      shadowOpacity: 0.25,
      shadowRadius: 4,
      elevation: 4,
    },
    fabPrimary: { backgroundColor: c.accent, borderWidth: 0 },
    fabText: { fontSize: 22 },
    fabTextBold: { fontSize: 26, fontWeight: "600", color: c.accentText },
    // flexShrink 0 + vertical padding: on web the horizontal ScrollView was
    // collapsing and cutting off the bottom of the chips.
    filterRow: { flexGrow: 0, flexShrink: 0, marginTop: 8 },
    filterRowContent: {
      paddingHorizontal: 12,
      paddingVertical: 2,
      alignItems: "center",
    },
    chip: {
      paddingHorizontal: 12,
      paddingVertical: 6,
      borderRadius: 16,
      backgroundColor: c.surfaceAlt,
      marginRight: 8,
    },
    chipActive: { backgroundColor: c.accent },
    chipText: { fontSize: 13, lineHeight: 18, color: c.text },
    chipTextActive: { color: c.accentText, fontWeight: "600" },
    listContent: { padding: 12, gap: 8 },
    emptyText: { textAlign: "center", marginTop: 40, color: c.textMuted },
    taskRow: {
      flexDirection: "row",
      alignItems: "center",
      padding: 12,
      borderRadius: 10,
      backgroundColor: c.surface,
      marginBottom: 8,
      gap: 10,
    },
    colorDot: { width: 10, height: 10, borderRadius: 5 },
    taskInfo: { flex: 1 },
    taskTitle: { fontSize: 16, fontWeight: "600", color: c.text },
    taskMeta: { fontSize: 13, color: c.textSecondary, marginTop: 2 },
    runningBadge: { flexDirection: "row", alignItems: "center", gap: 4 },
    playButton: {
      width: 34,
      height: 34,
      borderRadius: 17,
      backgroundColor: c.surfaceAlt,
      alignItems: "center",
      justifyContent: "center",
      marginLeft: 8,
    },
    playText: { color: c.link, fontSize: 14 },
    runningDot: { color: "#E11D48", fontSize: 10 },
    runningText: { fontSize: 13, fontWeight: "600", color: "#E11D48" },
    statusBadge: {
      paddingHorizontal: 8,
      paddingVertical: 4,
      borderRadius: 8,
      backgroundColor: c.surfaceAlt,
    },
    statusBadgeText: { fontSize: 11, color: c.textSecondary },
  });
}
