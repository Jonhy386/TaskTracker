// Task type toggle (Task / Meeting) plus, for meetings, start/end time and
// weekly repeat days. Shared by New Task and the task edit form.
import { useMemo } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { meetingHours, parseTime } from '../lib/meetings';
import { useThemeColors, type ThemeColors } from '../lib/theme';
import type { Task, TaskType } from '../lib/types';

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export interface MeetingDraft {
  type: TaskType;
  start: string;
  end: string;
  repeat: number[];
}

export const EMPTY_MEETING: MeetingDraft = { type: 'task', start: '', end: '', repeat: [] };

export function draftFromTask(task: Task): MeetingDraft {
  return {
    type: task.task_type ?? 'task',
    start: task.start_time ?? '',
    end: task.end_time ?? '',
    repeat: task.repeat_days ? task.repeat_days.split(',').map(Number) : [],
  };
}

/** Validates the draft. Returns task fields, or an error message. */
export function meetingFieldsOrError(
  draft: MeetingDraft,
  hasDate: boolean
):
  | { fields: Pick<Task, 'task_type' | 'start_time' | 'end_time' | 'repeat_days'> }
  | { error: string } {
  if (draft.type === 'task') {
    return { fields: { task_type: 'task', start_time: null, end_time: null, repeat_days: null } };
  }
  const start = parseTime(draft.start);
  const end = parseTime(draft.end);
  if (!start || !end) return { error: 'Enter start and end times, e.g. 09:30 and 10:30.' };
  if (meetingHours({ start_time: start, end_time: end }) <= 0) return { error: 'End time must be after start time.' };
  if (!hasDate) return { error: 'Pick the meeting date (for a repeating meeting: the first date).' };
  return {
    fields: {
      task_type: 'meeting',
      start_time: start,
      end_time: end,
      repeat_days: draft.repeat.length ? [...draft.repeat].sort().join(',') : null,
    },
  };
}

export function MeetingFields({ value, onChange }: { value: MeetingDraft; onChange: (v: MeetingDraft) => void }) {
  const c = useThemeColors();
  const styles = useMemo(() => createStyles(c), [c]);
  const set = (patch: Partial<MeetingDraft>) => onChange({ ...value, ...patch });
  const normalize = (key: 'start' | 'end') => {
    const t = parseTime(value[key]);
    if (t) set({ [key]: t });
  };

  return (
    <>
      <Text style={styles.label}>Type</Text>
      <View style={styles.segment}>
        {(['task', 'meeting'] as const).map((t) => (
          <Pressable key={t} style={[styles.segItem, value.type === t && styles.segItemOn]} onPress={() => set({ type: t })}>
            <Text style={[styles.segText, value.type === t && styles.segTextOn]}>
              {t === 'task' ? 'Task' : '🗓 Meeting'}
            </Text>
          </Pressable>
        ))}
      </View>

      {value.type === 'meeting' && (
        <>
          <View style={styles.timeRow}>
            <View style={{ flex: 1 }}>
              <Text style={styles.label}>Start</Text>
              <TextInput
                style={styles.input}
                value={value.start}
                onChangeText={(start) => set({ start })}
                onBlur={() => normalize('start')}
                placeholder="09:30"
                placeholderTextColor={c.textMuted}
                keyboardType="numbers-and-punctuation"
              />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.label}>End</Text>
              <TextInput
                style={styles.input}
                value={value.end}
                onChangeText={(end) => set({ end })}
                onBlur={() => normalize('end')}
                placeholder="10:30"
                placeholderTextColor={c.textMuted}
                keyboardType="numbers-and-punctuation"
              />
            </View>
          </View>

          <Text style={styles.label}>Repeats weekly on (optional)</Text>
          <View style={styles.days}>
            {DAYS.map((d, i) => {
              const on = value.repeat.includes(i + 1);
              return (
                <Pressable
                  key={d}
                  style={[styles.day, on && styles.dayOn]}
                  onPress={() =>
                    set({ repeat: on ? value.repeat.filter((x) => x !== i + 1) : [...value.repeat, i + 1] })
                  }
                >
                  <Text style={[styles.dayText, on && styles.dayTextOn]}>{d}</Text>
                </Pressable>
              );
            })}
          </View>
          <Text style={styles.helper}>
            {value.repeat.length
              ? 'Repeats from the date below until you close the meeting. Skips holidays and days off.'
              : 'One-off meeting on the date below.'}
          </Text>
        </>
      )}
    </>
  );
}

function createStyles(c: ThemeColors) {
  return StyleSheet.create({
    label: { fontSize: 13, fontWeight: '600', color: c.textSecondary, marginTop: 16, marginBottom: 6 },
    input: {
      borderWidth: 1,
      borderColor: c.border,
      borderRadius: 8,
      padding: 12,
      fontSize: 16,
      color: c.text,
      backgroundColor: c.background,
    },
    segment: { flexDirection: 'row', backgroundColor: c.surfaceAlt, borderRadius: 10, padding: 3 },
    segItem: { flex: 1, paddingVertical: 8, borderRadius: 8, alignItems: 'center' },
    segItemOn: { backgroundColor: c.background },
    segText: { fontSize: 14, lineHeight: 18, color: c.textSecondary },
    segTextOn: { color: c.text, fontWeight: '600' },
    timeRow: { flexDirection: 'row', gap: 12 },
    days: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    day: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 14, backgroundColor: c.surfaceAlt },
    dayOn: { backgroundColor: c.accent },
    dayText: { fontSize: 13, lineHeight: 18, color: c.text },
    dayTextOn: { color: c.accentText, fontWeight: '600' },
    helper: { fontSize: 12, color: c.textMuted, marginTop: 6 },
  });
}
