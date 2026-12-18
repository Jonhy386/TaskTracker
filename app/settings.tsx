import { DEFAULT_STALE_DAYS, loadStaleDays, saveStaleDays } from "../lib/fridayReview";
import { useSQLiteContext } from "expo-sqlite";
import { reconcileMeetingLinks } from "../lib/meetingLinks";
import { useRemoteRefresh } from '../lib/remoteChanges';
import { useCallback, useMemo, useState } from "react";
import { useFocusEffect } from "expo-router";
import {
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import DateTimePicker from "../components/DateTimePickerCompat";
import { CategoryManager } from "../components/CategoryManager";
import { showAlert } from "../lib/alert";
import { formatDateDMY, formatHours, parseHours } from "../lib/format";
import {
  fromDateKey,
  toDateKey,
  workWeek,
  type WorkSettings,
} from "../lib/workCalendar";
import {
  getCachedWorkSettings,
  loadWorkSettings,
  saveWorkSettings,
} from "../lib/workSettings";
import {
  getPushPermissionState,
  isPushSupported,
  subscribeToPush,
  unsubscribeFromPush,
  type PushSupportState,
} from "../lib/push";
import {
  closeProject,
  createProject,
  listProjects,
  updateProject,
} from "../lib/queries";
import { getApiKey, setApiKey } from "../lib/secure";
import { useThemeColors, type ThemeColors } from "../lib/theme";
import { normalizeAliases, parseAliases } from "../lib/projectAliases";
import type { Project } from "../lib/types";
import { useSession } from "../lib/useSession";
import { parseTime } from "../lib/meetings";
import { dayTimes, formatMin, workDayEnd } from "../lib/timeline";

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

const PALETTE = [
  "#4F46E5",
  "#059669",
  "#DC2626",
  "#D97706",
  "#7C3AED",
  "#0891B2",
  "#DB2777",
];

function timesToText(w: WorkSettings) {
  return { dayStart: w.dayStart, lunchStart: w.lunchStart ?? "", lunchEnd: w.lunchEnd ?? "" };
}

export default function SettingsScreen() {
  const db = useSQLiteContext();
  const theme = useThemeColors();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const { session } = useSession();
  const [apiKey, setApiKeyState] = useState("");
  const [apiKeySaved, setApiKeySaved] = useState(false);
  const [projects, setProjects] = useState<Project[]>([]);
  const [newProjectName, setNewProjectName] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState("");
  const [editingColor, setEditingColor] = useState("");
  const [editingAliases, setEditingAliases] = useState("");
  const [pushState, setPushState] = useState<PushSupportState>("unsupported");
  const [pushBusy, setPushBusy] = useState(false);
  const [work, setWork] = useState<WorkSettings>(getCachedWorkSettings());
  const [hoursText, setHoursText] = useState(
    String(getCachedWorkSettings().hoursPerDay),
  );
  const [bufferText, setBufferText] = useState(String(getCachedWorkSettings().bufferMinutes));
  const [staleDays, setStaleDays] = useState(DEFAULT_STALE_DAYS);
  const [staleText, setStaleText] = useState(String(DEFAULT_STALE_DAYS));
  const [showDayOffPicker, setShowDayOffPicker] = useState(false);
  const [timesText, setTimesText] = useState(() => timesToText(getCachedWorkSettings()));
  const [tab, setTab] = useState<"schedule" | "projects" | "categories" | "general">(
    "schedule",
  );

  const reload = useCallback(async () => {
    const [key, projectRows] = await Promise.all([
      getApiKey(),
      listProjects(db),
    ]);
    setApiKeyState(key ?? "");
    setApiKeySaved(!!key);
    setProjects(projectRows);
    setPushState(getPushPermissionState());
    if (session) {
      const ws = await loadWorkSettings(session.user.id);
      setWork(ws);
      setHoursText(String(ws.hoursPerDay));
      setBufferText(String(ws.bufferMinutes));
      setTimesText(timesToText(ws));
      const sd = await loadStaleDays(session.user.id);
      setStaleDays(sd);
      setStaleText(String(sd));
    }
  }, [db, session]);

  async function updateWork(next: WorkSettings) {
    setWork(next);
    if (!session) return;
    try {
      await saveWorkSettings(session.user.id, next);
    } catch (err) {
      showAlert(
        "Could not save",
        err instanceof Error ? err.message : String(err),
      );
    }
  }

  function handleHoursBlur() {
    const h = parseHours(hoursText);
    if (!h || h > 24) {
      setHoursText(String(work.hoursPerDay));
      showAlert("Invalid hours", "Enter hours per day, e.g. 7.5");
      return;
    }
    setHoursText(String(h));
    if (h !== work.hoursPerDay) updateWork({ ...work, hoursPerDay: h });
  }

  /** Daily buffer in minutes (0 = none): time the auto planner leaves free. */
  function handleBufferBlur() {
    const m = bufferText.trim() === "" ? 0 : Math.round(Number(bufferText.replace(",", ".")));
    if (!Number.isFinite(m) || m < 0 || m > work.hoursPerDay * 60) {
      setBufferText(String(work.bufferMinutes));
      showAlert("Invalid buffer", "Enter minutes per day, e.g. 30 (0 = no buffer)");
      return;
    }
    setBufferText(String(m));
    if (m !== work.bufferMinutes) updateWork({ ...work, bufferMinutes: m });
  }

  /** Friday review: days untouched before a work task counts as stale. */
  async function handleStaleBlur() {
    const d = Math.round(Number(staleText.trim().replace(",", ".")));
    if (!Number.isFinite(d) || d < 1 || d > 365) {
      setStaleText(String(staleDays));
      showAlert("Invalid number", "Enter days, e.g. 14");
      return;
    }
    setStaleText(String(d));
    if (d === staleDays || !session) return;
    setStaleDays(d);
    try {
      await saveStaleDays(session.user.id, d);
    } catch (err) {
      showAlert("Could not save", err instanceof Error ? err.message : String(err));
    }
  }

  /** Day start + lunch: empty lunch fields = no lunch break. */
  function handleTimesBlur() {
    const start = parseTime(timesText.dayStart);
    const ls = timesText.lunchStart.trim() ? parseTime(timesText.lunchStart) : null;
    const le = timesText.lunchEnd.trim() ? parseTime(timesText.lunchEnd) : null;
    const bad =
      !start ||
      (timesText.lunchStart.trim() && !ls) ||
      (timesText.lunchEnd.trim() && !le) ||
      (!!ls !== !!le) ||
      (ls && le && le <= ls);
    if (bad) {
      setTimesText(timesToText(work));
      showAlert("Invalid time", "Use HH:MM, e.g. 09:00 and lunch 13:00–14:00 (or leave both lunch fields empty).");
      return;
    }
    const next = { ...work, dayStart: start!, lunchStart: ls ?? null, lunchEnd: le ?? null };
    setTimesText(timesToText(next));
    if (next.dayStart !== work.dayStart || next.lunchStart !== work.lunchStart || next.lunchEnd !== work.lunchEnd) {
      updateWork(next);
    }
  }

  function toggleWorkDay(isoDay: number) {
    const workDays = work.workDays.includes(isoDay)
      ? work.workDays.filter((d) => d !== isoDay)
      : [...work.workDays, isoDay].sort();
    updateWork({ ...work, workDays });
  }

  function addDayOff(date: Date) {
    const key = toDateKey(date);
    if (work.daysOff.includes(key)) return;
    updateWork({ ...work, daysOff: [...work.daysOff, key].sort() });
  }

  function removeDayOff(key: string) {
    updateWork({ ...work, daysOff: work.daysOff.filter((d) => d !== key) });
  }

  async function cyclePriority(project: Project) {
    const next =
      project.priority === "high"
        ? "medium"
        : project.priority === "medium"
          ? "low"
          : "high";
    await updateProject(db, project.id, { priority: next });
    reload();
  }

  async function toggleMinutes(project: Project) {
    await updateProject(db, project.id, { needs_minutes: project.needs_minutes ? 0 : 1 });
    await reconcileMeetingLinks(db);
    reload();
  }

  async function toggleManaged(project: Project) {
    await updateProject(db, project.id, { managed: project.managed ? 0 : 1 });
    reload();
  }

  async function toggleKind(project: Project) {
    await updateProject(db, project.id, {
      kind: project.kind === "work" ? "personal" : "work",
    });
    reload();
  }

  const today = new Date();
  const thisWeek = workWeek(work, today);
  const nextWeek = workWeek(
    work,
    new Date(today.getFullYear(), today.getMonth(), today.getDate() + 7),
  );
  const upcomingDaysOff = work.daysOff.filter((d) => d >= toDateKey(today));
  const weekNote = (w: typeof thisWeek) =>
    w.days
      .filter((d) => d.reason && d.reason !== "Not a work day")
      .map(
        (d) =>
          `${WEEKDAYS[(fromDateKey(d.date).getDay() + 6) % 7]} ${d.reason}`,
      )
      .join(", ");

  useRemoteRefresh(() => {
    listProjects(db).then(setProjects);
  });

  useFocusEffect(
    useCallback(() => {
      reload();
    }, [reload]),
  );

  async function handleEnableNotifications() {
    if (!session) return;
    setPushBusy(true);
    try {
      await subscribeToPush(session.user.id);
      setPushState(getPushPermissionState());
      showAlert(
        "Notifications enabled",
        "This device is now registered for push notifications.",
      );
    } catch (err) {
      showAlert(
        "Could not enable notifications",
        err instanceof Error ? err.message : String(err),
      );
    } finally {
      setPushBusy(false);
    }
  }

  async function handleDisableNotifications() {
    setPushBusy(true);
    try {
      await unsubscribeFromPush();
      showAlert(
        "Notifications disabled",
        "This device will no longer receive push notifications.",
      );
    } catch (err) {
      showAlert(
        "Could not disable notifications",
        err instanceof Error ? err.message : String(err),
      );
    } finally {
      setPushBusy(false);
    }
  }

  async function handleSaveApiKey() {
    await setApiKey(apiKey.trim());
    setApiKeySaved(true);
    showAlert("Saved", "API key saved on this device.");
  }

  async function handleAddProject() {
    if (!newProjectName.trim()) return;
    const color = PALETTE[projects.length % PALETTE.length];
    await createProject(db, newProjectName.trim(), color);
    setNewProjectName("");
    reload();
  }

  function startEditing(project: Project) {
    setEditingId(project.id);
    setEditingName(project.name);
    setEditingColor(project.color);
    setEditingAliases(parseAliases(project.aliases).join(", "));
  }

  async function handleSaveEdit() {
    if (!editingId || !editingName.trim()) return;
    await updateProject(db, editingId, {
      name: editingName.trim(),
      color: editingColor,
      aliases: normalizeAliases(editingAliases),
    });
    setEditingId(null);
    reload();
  }

  async function handleCloseProject(project: Project) {
    showAlert(
      `Close "${project.name}"?`,
      "All of its tasks will be marked cancelled. Projects can never be deleted, only closed.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Close Project",
          style: "destructive",
          onPress: async () => {
            await closeProject(db, project.id);
            reload();
          },
        },
      ],
    );
  }

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      <View style={styles.segment}>
        {(
          [
            ["schedule", "Schedule"],
            ["projects", "Projects"],
            ["categories", "Categories"],
            ["general", "General"],
          ] as const
        ).map(([key, label]) => (
          <Pressable
            key={key}
            style={[styles.segmentItem, tab === key && styles.segmentItemOn]}
            onPress={() => setTab(key)}
          >
            <Text
              style={[styles.segmentText, tab === key && styles.segmentTextOn]}
            >
              {label}
            </Text>
          </Pressable>
        ))}
      </View>

      {tab === "schedule" && (
        <>
          <Text style={styles.sectionTitle}>Work capacity</Text>
          <Text style={styles.helperText}>
            Used to plan your work week. Portuguese holidays (and São João) are
            excluded automatically.
          </Text>

          <View style={styles.capacityBox}>
            <Text style={styles.capacityLine}>
              This week:{" "}
              <Text style={styles.capacityValue}>
                {formatHours(thisWeek.totalHours)}
              </Text>
              {weekNote(thisWeek) ? (
                <Text style={styles.capacityNote}>
                  {"  ·  "}
                  {weekNote(thisWeek)}
                </Text>
              ) : null}
            </Text>
            <Text style={styles.capacityLine}>
              Next week:{" "}
              <Text style={styles.capacityValue}>
                {formatHours(nextWeek.totalHours)}
              </Text>
              {weekNote(nextWeek) ? (
                <Text style={styles.capacityNote}>
                  {"  ·  "}
                  {weekNote(nextWeek)}
                </Text>
              ) : null}
            </Text>
          </View>

          <Text style={styles.fieldLabel}>Hours per day</Text>
          <TextInput
            style={[styles.input, styles.hoursInput]}
            value={hoursText}
            onChangeText={setHoursText}
            onBlur={handleHoursBlur}
            onSubmitEditing={handleHoursBlur}
            keyboardType="decimal-pad"
          />

          <Text style={styles.fieldLabel}>Daily buffer (minutes)</Text>
          <TextInput
            style={[styles.input, styles.hoursInput]}
            value={bufferText}
            onChangeText={setBufferText}
            onBlur={handleBufferBlur}
            onSubmitEditing={handleBufferBlur}
            keyboardType="number-pad"
          />
          <Text style={styles.helperText}>
            Kept free each work day for unplanned work. Plan my week won't fill it automatically; you can still plan into it by hand.
          </Text>

          <Text style={styles.fieldLabel}>Stale after (days)</Text>
          <TextInput
            style={[styles.input, styles.hoursInput]}
            value={staleText}
            onChangeText={setStaleText}
            onBlur={handleStaleBlur}
            onSubmitEditing={handleStaleBlur}
            keyboardType="number-pad"
          />
          <Text style={styles.helperText}>
            Friday review: a work task untouched for this long, with no due date or one already passed, shows up as stale.
          </Text>

          <View style={{ flexDirection: "row", gap: 12 }}>
            <View>
              <Text style={styles.fieldLabel}>Day starts</Text>
              <TextInput
                style={[styles.input, styles.hoursInput]}
                value={timesText.dayStart}
                onChangeText={(v) => setTimesText({ ...timesText, dayStart: v })}
                onBlur={handleTimesBlur}
                placeholder="09:00"
                keyboardType="numbers-and-punctuation"
              />
            </View>
            <View>
              <Text style={styles.fieldLabel}>Lunch from</Text>
              <TextInput
                style={[styles.input, styles.hoursInput]}
                value={timesText.lunchStart}
                onChangeText={(v) => setTimesText({ ...timesText, lunchStart: v })}
                onBlur={handleTimesBlur}
                placeholder="none"
                keyboardType="numbers-and-punctuation"
              />
            </View>
            <View>
              <Text style={styles.fieldLabel}>to</Text>
              <TextInput
                style={[styles.input, styles.hoursInput]}
                value={timesText.lunchEnd}
                onChangeText={(v) => setTimesText({ ...timesText, lunchEnd: v })}
                onBlur={handleTimesBlur}
                placeholder="none"
                keyboardType="numbers-and-punctuation"
              />
            </View>
          </View>
          <Text style={styles.helperText}>
            Work day: {work.dayStart}–{formatMin(workDayEnd(dayTimes(work), work.hoursPerDay))}
            {work.lunchStart ? ` · lunch ${work.lunchStart}–${work.lunchEnd}` : ""}. Used by the Calendar.
          </Text>

          <Text style={styles.fieldLabel}>Work days</Text>
          <View style={styles.weekdayRow}>
            {WEEKDAYS.map((label, i) => {
              const on = work.workDays.includes(i + 1);
              return (
                <Pressable
                  key={label}
                  style={[styles.weekdayChip, on && styles.weekdayChipOn]}
                  onPress={() => toggleWorkDay(i + 1)}
                >
                  <Text
                    style={[styles.weekdayText, on && styles.weekdayTextOn]}
                  >
                    {label}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          <Text style={styles.fieldLabel}>Days off (vacation)</Text>
          <View style={styles.weekdayRow}>
            {upcomingDaysOff.map((key) => (
              <Pressable
                key={key}
                style={styles.dayOffChip}
                onPress={() => removeDayOff(key)}
              >
                <Text style={styles.weekdayText}>{formatDateDMY(key)} ✕</Text>
              </Pressable>
            ))}
            <Pressable
              style={[styles.dayOffChip, styles.addDayOffChip]}
              onPress={() => setShowDayOffPicker(true)}
            >
              <Text style={styles.weekdayText}>＋ Add day off</Text>
            </Pressable>
          </View>
          {showDayOffPicker && (
            <DateTimePicker
              value={new Date()}
              mode="date"
              display={Platform.OS === "ios" ? "inline" : "default"}
              onChange={(_event, selected) => {
                setShowDayOffPicker(false);
                if (selected) addDayOff(selected);
              }}
            />
          )}
        </>
      )}

      {tab === "general" && (
        <>
          <Text style={styles.sectionTitle}>Notifications</Text>
          {Platform.OS !== "web" ? (
            <Text style={styles.helperText}>
              Push notifications are only available on the web app for now.
            </Text>
          ) : !isPushSupported() ? (
            <Text style={styles.helperText}>
              This browser doesn't support push notifications.
            </Text>
          ) : pushState === "denied" ? (
            <Text style={styles.helperText}>
              Notifications are blocked for this site. Re-enable them in your
              browser's site settings to turn them back on here.
            </Text>
          ) : pushState === "granted" ? (
            <>
              <Text style={styles.helperText}>
                This device is registered to receive push notifications.
              </Text>
              <Pressable
                style={styles.saveButton}
                onPress={handleDisableNotifications}
                disabled={pushBusy}
              >
                <Text style={styles.saveButtonText}>
                  {pushBusy ? "Working..." : "Disable on this device"}
                </Text>
              </Pressable>
            </>
          ) : (
            <>
              <Text style={styles.helperText}>
                Get a notification on this device for task reminders.
              </Text>
              <Pressable
                style={styles.saveButton}
                onPress={handleEnableNotifications}
                disabled={pushBusy || !session}
              >
                <Text style={styles.saveButtonText}>
                  {pushBusy ? "Working..." : "Enable notifications"}
                </Text>
              </Pressable>
            </>
          )}

          <Text style={[styles.sectionTitle, styles.projectsHeader]}>
            Google Gemini API Key
          </Text>
          <Text style={styles.helperText}>
            Used to parse free-text/voice input into structured tasks (free
            tier). Get one at aistudio.google.com/apikey. Stored in the device
            Keychain. Leave blank to skip AI parsing entirely — manual task
            creation and keyboard dictation work without it.
          </Text>
          <TextInput
            style={styles.input}
            value={apiKey}
            onChangeText={setApiKeyState}
            placeholder="AIza..."
            placeholderTextColor={theme.textMuted}
            secureTextEntry
            autoCapitalize="none"
            autoCorrect={false}
          />
          <Pressable style={styles.saveButton} onPress={handleSaveApiKey}>
            <Text style={styles.saveButtonText}>
              {apiKeySaved ? "Update Key" : "Save Key"}
            </Text>
          </Pressable>
        </>
      )}

      {tab === "categories" && (
        <>
          <Text style={styles.sectionTitle}>Categories</Text>
          <CategoryManager />
        </>
      )}

      {tab === "projects" && (
        <>
          <Text style={styles.sectionTitle}>Projects</Text>
          <Text style={styles.helperText}>
            The only place new projects are created. Tap Work/Personal to
            switch: only work projects count toward your weekly capacity. Tap
            High/Med/Low to set a work project's priority for planning. Tap
            Managing when you're the project manager and there's a project to
            manage: it gets a next action and a macro plan (More, Project plans).
          </Text>

          {projects.map((p) =>
            editingId === p.id ? (
              <View key={p.id} style={styles.editingBox}>
                <TextInput
                  style={styles.input}
                  value={editingName}
                  onChangeText={setEditingName}
                  placeholder="Project name"
                  placeholderTextColor={theme.textMuted}
                />
                <TextInput
                  style={[styles.input, styles.aliasesInput]}
                  value={editingAliases}
                  onChangeText={setEditingAliases}
                  placeholder="Other names, comma-separated (e.g. Aquinos)"
                  placeholderTextColor={theme.textMuted}
                  autoCapitalize="words"
                />
                <View style={styles.colorSwatchRow}>
                  {PALETTE.map((c) => (
                    <Pressable
                      key={c}
                      style={[
                        styles.colorSwatch,
                        { backgroundColor: c },
                        editingColor === c && styles.colorSwatchSelected,
                      ]}
                      onPress={() => setEditingColor(c)}
                    />
                  ))}
                </View>
                <View style={styles.editingActions}>
                  <Pressable onPress={() => setEditingId(null)} hitSlop={8}>
                    <Text style={styles.cancelText}>Cancel</Text>
                  </Pressable>
                  <Pressable onPress={handleSaveEdit} hitSlop={8}>
                    <Text style={styles.saveEditText}>Save</Text>
                  </Pressable>
                </View>
              </View>
            ) : (
              <View key={p.id} style={styles.projectRow}>
                <View style={styles.projectHeader}>
                <View style={[styles.colorDot, { backgroundColor: p.color }]} />
                <View style={styles.projectNameBox}>
                  <Text
                    style={[
                      styles.projectNameText,
                      p.is_closed ? styles.projectClosed : null,
                    ]}
                  >
                    {p.name}
                    {p.is_closed ? " (closed)" : ""}
                  </Text>
                  {!!p.aliases && (
                    <Text style={styles.aliasesText} numberOfLines={1}>
                      aka {parseAliases(p.aliases).join(", ")}
                    </Text>
                  )}
                </View>
                </View>
                {!p.is_closed && (
                  <View style={styles.projectActions}>
                    <Pressable
                      onPress={() => toggleKind(p)}
                      hitSlop={8}
                      style={[
                        styles.kindBadge,
                        p.kind === "work" && styles.kindBadgeWork,
                      ]}
                    >
                      <Text
                        style={[
                          styles.kindText,
                          p.kind === "work" && styles.kindTextWork,
                        ]}
                      >
                        {p.kind === "work" ? "Work" : "Personal"}
                      </Text>
                    </Pressable>
                    {p.kind === "work" && (
                      <Pressable
                        onPress={() => cyclePriority(p)}
                        hitSlop={8}
                        style={styles.kindBadge}
                      >
                        <Text style={styles.kindText}>
                          {p.priority === "high"
                            ? "▲ High"
                            : p.priority === "low"
                              ? "▼ Low"
                              : "■ Med"}
                        </Text>
                      </Pressable>
                    )}
                    <Pressable
                      onPress={() => toggleMinutes(p)}
                      hitSlop={8}
                      style={[styles.kindBadge, !!p.needs_minutes && styles.kindBadgeWork]}
                    >
                      <Text style={[styles.kindText, !!p.needs_minutes && styles.kindTextWork]}>
                        {p.needs_minutes ? "📝 Minutes" : "No minutes"}
                      </Text>
                    </Pressable>
                    {p.kind === "work" && (
                      <Pressable
                        onPress={() => toggleManaged(p)}
                        hitSlop={8}
                        style={[styles.kindBadge, !!p.managed && styles.kindBadgeWork]}
                      >
                        <Text style={[styles.kindText, !!p.managed && styles.kindTextWork]}>
                          {p.managed ? "🧭 Managing" : "Not managing"}
                        </Text>
                      </Pressable>
                    )}
                    <Pressable onPress={() => startEditing(p)} hitSlop={8}>
                      <Text style={styles.editText}>Edit</Text>
                    </Pressable>
                    <Pressable
                      onPress={() => handleCloseProject(p)}
                      hitSlop={8}
                    >
                      <Text style={styles.closeText}>Close</Text>
                    </Pressable>
                  </View>
                )}
              </View>
            ),
          )}

          <View style={styles.addProjectRow}>
            <TextInput
              style={[styles.input, styles.addProjectInput]}
              value={newProjectName}
              onChangeText={setNewProjectName}
              placeholder="New project name"
              placeholderTextColor={theme.textMuted}
            />
            <Pressable style={styles.addButton} onPress={handleAddProject}>
              <Text style={styles.addButtonText}>Add</Text>
            </Pressable>
          </View>
        </>
      )}
    </ScrollView>
  );
}

function createStyles(c: ThemeColors) {
  return StyleSheet.create({
    container: { flex: 1, backgroundColor: c.background },
    content: { padding: 16 },
    sectionTitle: { fontSize: 17, fontWeight: "700", color: c.text },
    projectsHeader: { marginTop: 32 },
    segment: {
      flexDirection: "row",
      backgroundColor: c.surfaceAlt,
      borderRadius: 10,
      padding: 3,
      marginBottom: 20,
    },
    segmentItem: {
      flex: 1,
      paddingVertical: 8,
      borderRadius: 8,
      alignItems: "center",
    },
    segmentItemOn: { backgroundColor: c.background },
    segmentText: { fontSize: 14, lineHeight: 18, color: c.textSecondary },
    segmentTextOn: { color: c.text, fontWeight: "600" },
    helperText: {
      fontSize: 13,
      color: c.textSecondary,
      marginTop: 4,
      marginBottom: 12,
    },
    input: {
      borderWidth: 1,
      borderColor: c.border,
      borderRadius: 8,
      paddingHorizontal: 12,
      paddingVertical: 10,
      fontSize: 15,
      color: c.text,
    },
    saveButton: {
      marginTop: 12,
      backgroundColor: c.accent,
      borderRadius: 10,
      paddingVertical: 12,
      alignItems: "center",
    },
    saveButtonText: { color: c.accentText, fontWeight: "600" },
    projectRow: {
      gap: 8,
      paddingVertical: 10,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: c.border,
    },
    projectHeader: { flexDirection: "row", alignItems: "center", gap: 10 },
    projectActions: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 10, paddingLeft: 20 },
    colorDot: { width: 10, height: 10, borderRadius: 5 },
    projectNameBox: { flex: 1 },
    projectNameText: { fontSize: 15, color: c.text },
    aliasesText: { fontSize: 12, color: c.textMuted, marginTop: 2 },
    aliasesInput: { marginTop: 8 },
    projectClosed: { color: c.textMuted },
    editText: { color: c.link, fontSize: 13, marginLeft: 6, marginRight: 10 },
    closeText: { color: c.danger, fontSize: 13 },
    editingBox: {
      paddingVertical: 12,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: c.border,
      gap: 10,
    },
    colorSwatchRow: { flexDirection: "row", gap: 10 },
    colorSwatch: { width: 28, height: 28, borderRadius: 14 },
    colorSwatchSelected: { borderWidth: 3, borderColor: c.text },
    editingActions: {
      flexDirection: "row",
      justifyContent: "flex-end",
      gap: 20,
    },
    cancelText: { color: c.textSecondary, fontSize: 14 },
    saveEditText: { color: c.text, fontWeight: "600", fontSize: 14 },
    addProjectRow: {
      flexDirection: "row",
      gap: 8,
      marginTop: 16,
      alignItems: "center",
    },
    addProjectInput: { flex: 1 },
    addButton: {
      backgroundColor: c.accent,
      borderRadius: 8,
      paddingHorizontal: 16,
      paddingVertical: 10,
    },
    addButtonText: { color: c.accentText, fontWeight: "600" },
    capacityBox: {
      backgroundColor: c.surface,
      borderRadius: 10,
      padding: 12,
      gap: 6,
      marginBottom: 4,
    },
    capacityLine: { fontSize: 14, color: c.textSecondary },
    capacityValue: { fontSize: 16, fontWeight: "700", color: c.text },
    capacityNote: { fontSize: 13, color: c.textMuted },
    fieldLabel: {
      fontSize: 13,
      fontWeight: "600",
      color: c.textSecondary,
      marginTop: 16,
      marginBottom: 6,
    },
    hoursInput: { width: 100 },
    weekdayRow: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
    weekdayChip: {
      paddingHorizontal: 10,
      paddingVertical: 6,
      borderRadius: 14,
      backgroundColor: c.surfaceAlt,
    },
    weekdayChipOn: { backgroundColor: c.accent },
    weekdayText: { fontSize: 13, lineHeight: 18, color: c.text },
    weekdayTextOn: { color: c.accentText, fontWeight: "600" },
    dayOffChip: {
      paddingHorizontal: 10,
      paddingVertical: 6,
      borderRadius: 14,
      backgroundColor: c.surfaceAlt,
    },
    addDayOffChip: {
      borderWidth: 1,
      borderColor: c.border,
      backgroundColor: "transparent",
    },
    kindBadge: {
      paddingHorizontal: 8,
      paddingVertical: 3,
      borderRadius: 10,
      borderWidth: 1,
      borderColor: c.border,
      marginRight: 12,
    },
    kindBadgeWork: { backgroundColor: c.accent, borderColor: c.accent },
    kindText: { fontSize: 12, lineHeight: 16, color: c.textSecondary },
    kindTextWork: { color: c.accentText, fontWeight: "600" },
  });
}
