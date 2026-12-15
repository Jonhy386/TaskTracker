import DateTimePicker from '../components/DateTimePickerCompat';
import { Picker } from '@react-native-picker/picker';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useEffect, useMemo, useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { showAlert } from '../lib/alert';
import { formatDateTimeDMY } from '../lib/format';
import { hapticWarning } from '../lib/haptics';
import {
  deleteSession,
  getSessionById,
  listProjects,
  listTasks,
  moveSession,
  updateSessionTimes,
} from '../lib/queries';
import { useThemeColors, type ThemeColors } from '../lib/theme';
import type { Project, Task } from '../lib/types';

const NO_TASK = '';

export default function EditSessionScreen() {
  const db = useSQLiteContext();
  const router = useRouter();
  const c = useThemeColors();
  const styles = useMemo(() => createStyles(c), [c]);
  const { sessionId } = useLocalSearchParams<{ sessionId: string }>();
  const [loaded, setLoaded] = useState(false);
  const [startTime, setStartTime] = useState(new Date());
  const [endTime, setEndTime] = useState(new Date());
  const [showPicker, setShowPicker] = useState<'start' | 'end' | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [allTasks, setAllTasks] = useState<Task[]>([]);
  const [projectId, setProjectId] = useState('');
  const [taskId, setTaskId] = useState(NO_TASK);
  const [originalTaskId, setOriginalTaskId] = useState(NO_TASK);

  useEffect(() => {
    (async () => {
      const [row, projectRows, taskRows] = await Promise.all([
        getSessionById(db, sessionId),
        listProjects(db),
        listTasks(db),
      ]);
      if (row) {
        setStartTime(new Date(row.start_time));
        setEndTime(row.end_time ? new Date(row.end_time) : new Date());
        setProjectId(row.project_id);
        setTaskId(row.task_id ?? NO_TASK);
        setOriginalTaskId(row.task_id ?? NO_TASK);
      }
      // Closed projects only show if this entry is already in one.
      setProjects(projectRows.filter((p) => !p.is_closed || p.id === row?.project_id));
      setAllTasks(taskRows);
      setLoaded(true);
    })();
  }, [db, sessionId]);

  // Open tasks in the chosen project, plus the entry's current task.
  const tasks = useMemo(
    () =>
      allTasks
        .filter(
          (t) =>
            t.project_id === projectId &&
            ((t.status !== 'cancelled' && t.status !== 'done') || t.id === originalTaskId)
        )
        .sort((a, b) => a.title.localeCompare(b.title)),
    [allTasks, projectId, originalTaskId]
  );

  function handleProjectChange(id: string) {
    setProjectId(id);
    if (!allTasks.some((t) => t.id === taskId && t.project_id === id)) setTaskId(NO_TASK);
  }

  async function handleSave() {
    if (endTime.getTime() <= startTime.getTime()) {
      showAlert('Invalid times', 'End time must be after start time.');
      return;
    }
    await updateSessionTimes(db, sessionId, startTime.toISOString(), endTime.toISOString());
    if (projectId) await moveSession(db, sessionId, projectId, taskId || null);
    router.back();
  }

  function handleDelete() {
    showAlert(
      'Delete this time entry?',
      'This removes it entirely and updates the task total (if any).',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: async () => {
            hapticWarning();
            await deleteSession(db, sessionId);
            router.back();
          },
        },
      ]
    );
  }

  if (!loaded) {
    return (
      <View style={styles.container}>
        <Text style={{ color: c.text }}>Loading…</Text>
      </View>
    );
  }

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      <Text style={styles.label}>Project</Text>
      <View style={styles.pickerWrap}>
        <Picker selectedValue={projectId} onValueChange={handleProjectChange}>
          {projects.map((p) => (
            <Picker.Item key={p.id} label={p.name} value={p.id} />
          ))}
        </Picker>
      </View>

      <Text style={styles.label}>Task</Text>
      <View style={styles.pickerWrap}>
        <Picker selectedValue={taskId} onValueChange={setTaskId}>
          <Picker.Item label="No task (project only)" value={NO_TASK} />
          {tasks.map((t) => (
            <Picker.Item key={t.id} label={t.title} value={t.id} />
          ))}
        </Picker>
      </View>

      <Text style={styles.label}>Start</Text>
      <Pressable style={styles.dateButton} onPress={() => setShowPicker('start')}>
        <Text style={{ color: c.text }}>{formatDateTimeDMY(startTime.toISOString())}</Text>
      </Pressable>

      <Text style={styles.label}>End</Text>
      <Pressable style={styles.dateButton} onPress={() => setShowPicker('end')}>
        <Text style={{ color: c.text }}>{formatDateTimeDMY(endTime.toISOString())}</Text>
      </Pressable>

      {showPicker && (
        <DateTimePicker
          value={showPicker === 'start' ? startTime : endTime}
          mode="datetime"
          display={Platform.OS === 'ios' ? 'spinner' : 'default'}
          onChange={(_e, selected) => {
            setShowPicker(Platform.OS === 'ios' ? showPicker : null);
            if (selected) {
              if (showPicker === 'start') setStartTime(selected);
              else setEndTime(selected);
            }
          }}
        />
      )}

      {Platform.OS === 'ios' && showPicker && (
        <Pressable style={styles.doneButton} onPress={() => setShowPicker(null)}>
          <Text style={styles.doneButtonText}>Done</Text>
        </Pressable>
      )}

      <Pressable style={styles.saveButton} onPress={handleSave}>
        <Text style={styles.saveButtonText}>Save</Text>
      </Pressable>

      <Pressable style={styles.deleteButton} onPress={handleDelete}>
        <Text style={styles.deleteButtonText}>Delete Entry</Text>
      </Pressable>
    </ScrollView>
  );
}

function createStyles(c: ThemeColors) {
  return StyleSheet.create({
    container: { flex: 1, backgroundColor: c.background },
    content: { padding: 16, paddingBottom: 40 },
    pickerWrap: { borderWidth: 1, borderColor: c.border, borderRadius: 8 },
    label: { fontSize: 13, fontWeight: '600', color: c.textSecondary, marginTop: 16, marginBottom: 6 },
    dateButton: {
      borderWidth: 1,
      borderColor: c.border,
      borderRadius: 8,
      paddingHorizontal: 12,
      paddingVertical: 10,
    },
    doneButton: { marginTop: 8, alignItems: 'center', paddingVertical: 8 },
    doneButtonText: { color: c.link, fontWeight: '600' },
    saveButton: {
      marginTop: 24,
      backgroundColor: c.accent,
      borderRadius: 10,
      paddingVertical: 14,
      alignItems: 'center',
    },
    saveButtonText: { color: c.accentText, fontWeight: '600', fontSize: 16 },
    deleteButton: { marginTop: 16, alignItems: 'center', paddingVertical: 8 },
    deleteButtonText: { color: c.danger, fontWeight: '600', fontSize: 14 },
  });
}
