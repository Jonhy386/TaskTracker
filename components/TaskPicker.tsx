// Task picker for time entries: pick an open task of the project, "No task",
// or type a new task name and create it on the spot.
import { Picker } from '@react-native-picker/picker';
import { useSQLiteContext } from 'expo-sqlite';
import { useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { showAlert } from '../lib/alert';
import { createTask } from '../lib/queries';
import { useThemeColors, type ThemeColors } from '../lib/theme';
import type { Task } from '../lib/types';

/** Picker value while the new-task name is being typed (not a task id). */
export const NEW_TASK = '__new_task';

export function TaskPicker({
  projectId,
  tasks,
  value,
  onChange,
  onCreated,
  noTaskValue = '',
  style,
}: {
  projectId: string;
  /** Tasks to offer (already filtered to the project). */
  tasks: Task[];
  value: string;
  onChange: (taskId: string) => void;
  /** Called with the new task right after it's created (before onChange). */
  onCreated: (task: Task) => void;
  noTaskValue?: string;
  style?: object;
}) {
  const db = useSQLiteContext();
  const c = useThemeColors();
  const styles = useMemo(() => createStyles(c), [c]);
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);
  const [before, setBefore] = useState(noTaskValue);

  async function add() {
    const title = name.trim();
    if (!title || saving || !projectId) return;
    setSaving(true);
    try {
      const task = await createTask(db, { title, project_id: projectId });
      onCreated(task);
      onChange(task.id);
      setName('');
    } catch (err) {
      showAlert('Could not create the task', err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  if (value === NEW_TASK) {
    return (
      <View style={[styles.newRow, style]}>
        <TextInput
          style={styles.input}
          value={name}
          onChangeText={setName}
          placeholder="New task name"
          placeholderTextColor={c.textMuted}
          autoFocus
          returnKeyType="done"
          onSubmitEditing={add}
        />
        <Pressable
          style={[styles.addButton, !name.trim() && styles.disabled]}
          onPress={add}
          disabled={!name.trim() || saving}
        >
          <Text style={styles.addText}>Add</Text>
        </Pressable>
        <Pressable
          onPress={() => {
            setName('');
            onChange(before);
          }}
          hitSlop={8}
        >
          <Text style={styles.cancelText}>Cancel</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <View style={[styles.pickerWrap, style]}>
      <Picker
        selectedValue={value}
        onValueChange={(v: string) => {
          if (v === NEW_TASK) setBefore(value);
          onChange(v);
        }}
      >
        <Picker.Item label="No task (project only)" value={noTaskValue} />
        {tasks.map((t) => (
          <Picker.Item key={t.id} label={t.title} value={t.id} />
        ))}
        <Picker.Item label="＋ New task…" value={NEW_TASK} />
      </Picker>
    </View>
  );
}

function createStyles(c: ThemeColors) {
  return StyleSheet.create({
    pickerWrap: { borderWidth: 1, borderColor: c.border, borderRadius: 8 },
    newRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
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
    addButton: { backgroundColor: c.accent, borderRadius: 8, paddingHorizontal: 14, paddingVertical: 10 },
    addText: { color: c.accentText, fontWeight: '600' },
    disabled: { opacity: 0.5 },
    cancelText: { color: c.link, fontWeight: '600' },
  });
}
