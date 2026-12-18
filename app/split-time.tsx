import { Picker } from '@react-native-picker/picker';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { showAlert } from '../lib/alert';
import { formatDateDMY, formatDuration } from '../lib/format';
import { piecesFromCuts } from '../lib/gaps';
import { parseTime } from '../lib/meetings';
import {
  createFinishedSession,
  getSessionById,
  listProjects,
  listTasks,
  markNotWorking,
  splitSession,
} from '../lib/queries';
import { useThemeColors, type ThemeColors } from '../lib/theme';
import { NEW_TASK, TaskPicker } from '../components/TaskPicker';
import { toDateKey } from '../lib/workCalendar';
import type { Project, Task } from '../lib/types';

// Piece targets besides a project (gaps only).
const UNTRACKED = '__untracked';
const NOT_WORKING = '__not_working';
const NO_TASK = '';

interface Assignment {
  target: string; // project id, UNTRACKED or NOT_WORKING
  taskId: string;
}

const pad = (n: number) => String(n).padStart(2, '0');
const hhmm = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

/** Midpoint, rounded to 5 minutes. */
function midpoint(start: Date, end: Date): string {
  const step = 5 * 60_000;
  return hhmm(new Date(Math.round((start.getTime() + end.getTime()) / 2 / step) * step));
}

export default function SplitTimeScreen() {
  const db = useSQLiteContext();
  const router = useRouter();
  const c = useThemeColors();
  const styles = useMemo(() => createStyles(c), [c]);
  // sessionId = split a logged entry; start + end = split an untracked gap.
  const params = useLocalSearchParams<{ sessionId?: string; start?: string; end?: string }>();
  const isGap = !params.sessionId;
  const [range, setRange] = useState<{ start: Date; end: Date } | null>(null);
  const [defaultAssignment, setDefaultAssignment] = useState<Assignment>({ target: UNTRACKED, taskId: NO_TASK });
  const [projects, setProjects] = useState<Project[]>([]);
  const [allTasks, setAllTasks] = useState<Task[]>([]);
  const [cuts, setCuts] = useState<string[]>([]);
  const [assignments, setAssignments] = useState<Assignment[]>([]);

  useEffect(() => {
    (async () => {
      const [projectRows, taskRows, row] = await Promise.all([
        listProjects(db),
        listTasks(db),
        params.sessionId ? getSessionById(db, params.sessionId) : Promise.resolve(null),
      ]);
      let r: { start: Date; end: Date } | null = null;
      let def: Assignment = { target: UNTRACKED, taskId: NO_TASK };
      if (row?.end_time) {
        r = { start: new Date(row.start_time), end: new Date(row.end_time) };
        def = { target: row.project_id, taskId: row.task_id ?? NO_TASK };
      } else if (params.start && params.end) {
        r = { start: new Date(params.start), end: new Date(params.end) };
      }
      setProjects(projectRows.filter((p) => !p.is_closed || p.id === def.target));
      setAllTasks(taskRows);
      setDefaultAssignment(def);
      setRange(r);
      if (r) {
        setCuts([midpoint(r.start, r.end)]);
        setAssignments([def, def]);
      }
    })();
  }, [db, params.sessionId, params.start, params.end]);

  const split = useMemo(() => {
    if (!range) return { pieces: [], error: null as string | null };
    const parsed = cuts.map((t) => parseTime(t));
    if (parsed.some((p) => !p)) return { pieces: [], error: 'Use HH:MM for each cut, e.g. 09:45.' };
    try {
      return { pieces: piecesFromCuts(range.start, range.end, parsed as string[]), error: null };
    } catch (e) {
      return { pieces: [], error: (e as Error).message };
    }
  }, [range, cuts]);

  function assignmentAt(i: number): Assignment {
    return assignments[i] ?? defaultAssignment;
  }

  function setAssignment(i: number, next: Assignment) {
    setAssignments((prev) => {
      const copy = [...prev];
      while (copy.length <= i) copy.push(defaultAssignment);
      copy[i] = next;
      return copy;
    });
  }

  function tasksFor(projectId: string, currentTaskId: string): Task[] {
    return allTasks
      .filter(
        (t) =>
          t.project_id === projectId &&
          ((t.status !== 'cancelled' && t.status !== 'done') || t.id === currentTaskId)
      )
      .sort((a, b) => a.title.localeCompare(b.title));
  }

  async function handleSave() {
    if (!range || split.error || split.pieces.length < 2) return;
    const chosen = split.pieces.map((p, i) => ({ ...p, a: assignmentAt(i) }));
    if (chosen.some((p) => p.a.taskId === NEW_TASK)) {
      showAlert('New task', 'Tap Add to create the task, or Cancel to pick an existing one.');
      return;
    }
    if (isGap) {
      for (const p of chosen) {
        const start = p.start.toISOString();
        const end = p.end.toISOString();
        if (p.a.target === NOT_WORKING) await markNotWorking(db, start, end);
        else if (p.a.target !== UNTRACKED) await createFinishedSession(db, p.a.target, p.a.taskId || null, start, end);
      }
    } else {
      await splitSession(
        db,
        params.sessionId!,
        chosen.map((p) => ({
          start: p.start.toISOString(),
          end: p.end.toISOString(),
          projectId: p.a.target,
          taskId: p.a.taskId || null,
        }))
      );
    }
    router.back();
  }

  if (!range) {
    return (
      <View style={styles.container}>
        <Text style={{ color: c.text, padding: 16 }}>Loading…</Text>
      </View>
    );
  }

  const total = Math.round((range.end.getTime() - range.start.getTime()) / 1000);

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      <Text style={styles.hint}>
        {isGap ? 'Untracked' : 'Entry'} · {formatDateDMY(toDateKey(range.start))} {hhmm(range.start)}–{hhmm(range.end)} ·{' '}
        {formatDuration(total)}
      </Text>

      <Text style={styles.label}>Cut at</Text>
      {cuts.map((cut, i) => (
        <View key={i} style={styles.cutRow}>
          <TextInput
            style={styles.input}
            value={cut}
            onChangeText={(v) => setCuts(cuts.map((x, j) => (j === i ? v : x)))}
            placeholder="HH:MM"
            placeholderTextColor={c.textMuted}
            inputMode="numeric"
          />
          {cuts.length > 1 && (
            <Pressable onPress={() => setCuts(cuts.filter((_, j) => j !== i))} hitSlop={8}>
              <Text style={styles.removeText}>Remove</Text>
            </Pressable>
          )}
        </View>
      ))}
      <Pressable
        style={styles.addCut}
        onPress={() => {
          const last = split.pieces[split.pieces.length - 1];
          setCuts([...cuts, last ? midpoint(last.start, last.end) : '']);
        }}
      >
        <Text style={styles.linkText}>+ Add cut</Text>
      </Pressable>

      {split.error ? <Text style={styles.warning}>{split.error}</Text> : null}

      {split.pieces.map((p, i) => {
        const a = assignmentAt(i);
        const isProject = a.target !== UNTRACKED && a.target !== NOT_WORKING;
        const tasks = isProject ? tasksFor(a.target, a.taskId) : [];
        return (
          <View key={`${i}-${p.start.getTime()}`} style={styles.piece}>
            <Text style={styles.pieceTitle}>
              {hhmm(p.start)}–{hhmm(p.end)} · {formatDuration(Math.round((p.end.getTime() - p.start.getTime()) / 1000))}
            </Text>
            <View style={styles.pickerWrap}>
              <Picker selectedValue={a.target} onValueChange={(v) => setAssignment(i, { target: v, taskId: NO_TASK })}>
                {isGap && <Picker.Item label="Leave untracked" value={UNTRACKED} />}
                {isGap && <Picker.Item label="Not working" value={NOT_WORKING} />}
                {projects.map((proj) => (
                  <Picker.Item key={proj.id} label={proj.name} value={proj.id} />
                ))}
              </Picker>
            </View>
            {isProject && (
              <TaskPicker
                style={styles.taskPicker}
                projectId={a.target}
                tasks={tasks}
                value={a.taskId}
                onChange={(v) => setAssignment(i, { ...a, taskId: v })}
                onCreated={(t) => setAllTasks((list) => [...list, t])}
                noTaskValue={NO_TASK}
              />
            )}
          </View>
        );
      })}

      <Pressable
        style={[styles.saveButton, (!!split.error || split.pieces.length < 2) && styles.saveButtonDisabled]}
        onPress={() => {
          if (split.error) showAlert('Check the cut times', split.error);
          else handleSave();
        }}
      >
        <Text style={styles.saveButtonText}>Save {split.pieces.length || ''} pieces</Text>
      </Pressable>
    </ScrollView>
  );
}

function createStyles(c: ThemeColors) {
  return StyleSheet.create({
    container: { flex: 1, backgroundColor: c.background },
    content: { padding: 16, paddingBottom: 40 },
    hint: { fontSize: 14, color: c.textSecondary, marginBottom: 8 },
    label: { fontSize: 13, fontWeight: '600', color: c.textSecondary, marginTop: 16, marginBottom: 6 },
    cutRow: { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 8 },
    input: {
      flex: 1,
      borderWidth: 1,
      borderColor: c.border,
      borderRadius: 8,
      paddingHorizontal: 12,
      paddingVertical: 10,
      color: c.text,
      fontSize: 16,
    },
    removeText: { color: c.danger, fontWeight: '600' },
    addCut: { paddingVertical: 6 },
    linkText: { color: c.link, fontWeight: '600' },
    warning: { color: c.warning, marginTop: 8 },
    piece: { marginTop: 16, padding: 12, borderRadius: 10, backgroundColor: c.surface },
    pieceTitle: { fontSize: 15, fontWeight: '600', color: c.text, marginBottom: 8 },
    pickerWrap: { borderWidth: 1, borderColor: c.border, borderRadius: 8 },
    taskPicker: { marginTop: 8 },
    saveButton: { marginTop: 24, backgroundColor: c.accent, borderRadius: 10, paddingVertical: 14, alignItems: 'center' },
    saveButtonDisabled: { opacity: 0.5 },
    saveButtonText: { color: c.accentText, fontWeight: '600', fontSize: 16 },
  });
}
