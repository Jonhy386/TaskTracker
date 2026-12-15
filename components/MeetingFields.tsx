// Type toggle (Task / Meeting) plus scheduling: meeting time slot, weekly
// repeat days (tasks and meetings), repeat window for tasks ("can start N
// days before") and an optional "not before" date for one-off tasks.
// Shared by New Task and the task edit form.
import { useMemo, useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import DateTimePicker from './DateTimePickerCompat';
import { formatDateDMY } from '../lib/format';
import { meetingHours, parseTime } from '../lib/meetings';
import { useThemeColors, type ThemeColors } from '../lib/theme';
import type { Task, TaskType } from '../lib/types';
import { fromDateKey, toDateKey } from '../lib/workCalendar';

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export interface MeetingDraft {
  type: TaskType;
  start: string;
  end: string;
  repeat: number[];
  /** Repeating tasks: '' = any day that week */
  lead: string;
  /** One-off tasks: 'YYYY-MM-DD' or null */
  startDate: string | null;
}

export const EMPTY_MEETING: MeetingDraft = { type: 'task', start: '', end: '', repeat: [], lead: '', startDate: null };

export function draftFromTask(task: Task): MeetingDraft {
  return {
    type: task.task_type ?? 'task',
    start: task.start_time ?? '',
    end: task.end_time ?? '',
    repeat: task.repeat_days ? task.repeat_days.split(',').map(Number) : [],
    lead: task.lead_days != null ? String(task.lead_days) : '',
    startDate: task.start_date ?? null,
  };
}

type Fields = Pick<Task, 'task_type' | 'start_time' | 'end_time' | 'repeat_days' | 'lead_days' | 'start_date'>;

/** Validates the draft. Returns task fields, or an error message. */
export function meetingFieldsOrError(draft: MeetingDraft, hasDate: boolean): { fields: Fields } | { error: string } {
  const repeat_days = draft.repeat.length ? [...draft.repeat].sort().join(',') : null;
  if (draft.type === 'task') {
    let lead_days: number | null = null;
    if (repeat_days && draft.lead.trim()) {
      lead_days = Number(draft.lead.trim());
      if (!Number.isInteger(lead_days) || lead_days < 0 || lead_days > 6) {
        return { error: "'Can start … days before' must be a whole number from 0 to 6, or empty." };
      }
    }
    if (repeat_days && !hasDate) return { error: 'Pick the first due date of the repeating task.' };
    return {
      fields: {
        task_type: 'task',
        start_time: null,
        end_time: null,
        repeat_days,
        lead_days,
        start_date: repeat_days ? null : draft.startDate,
      },
    };
  }
  const start = parseTime(draft.start);
  const end = parseTime(draft.end);
  if (!start || !end) return { error: 'Enter start and end times, e.g. 09:30 and 10:30.' };
  if (meetingHours({ start_time: start, end_time: end }) <= 0) return { error: 'End time must be after start time.' };
  if (!hasDate) return { error: 'Pick the meeting date (for a repeating meeting: the first date).' };
  return { fields: { task_type: 'meeting', start_time: start, end_time: end, repeat_days, lead_days: null, start_date: null } };
}

export function MeetingFields({ value, onChange }: { value: MeetingDraft; onChange: (v: MeetingDraft) => void }) {
  const c = useThemeColors();
  const styles = useMemo(() => createStyles(c), [c]);
  const [showStartPicker, setShowStartPicker] = useState(false);
  const set = (patch: Partial<MeetingDraft>) => onChange({ ...value, ...patch });
  const normalize = (key: 'start' | 'end') => {
    const t = parseTime(value[key]);
    if (t) set({ [key]: t });
  };
  const isMeeting = value.type === 'meeting';
  const repeating = value.repeat.length > 0;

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

      {isMeeting && (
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
      )}

      <Text style={styles.label}>Repeats weekly on (optional)</Text>
      <View style={styles.days}>
        {DAYS.map((d, i) => {
          const on = value.repeat.includes(i + 1);
          return (
            <Pressable
              key={d}
              style={[styles.day, on && styles.dayOn]}
              onPress={() => set({ repeat: on ? value.repeat.filter((x) => x !== i + 1) : [...value.repeat, i + 1] })}
            >
              <Text style={[styles.dayText, on && styles.dayTextOn]}>{d}</Text>
            </Pressable>
          );
        })}
      </View>

      {!isMeeting && repeating && (
        <>
          <Text style={styles.label}>Can start … days before (optional)</Text>
          <TextInput
            style={[styles.input, { width: 120 }]}
            value={value.lead}
            onChangeText={(lead) => set({ lead })}
            placeholder="any day"
            placeholderTextColor={c.textMuted}
            keyboardType="number-pad"
          />
        </>
      )}

      <Text style={styles.helper}>
        {isMeeting
          ? repeating
            ? 'Repeats from the date below until you close the meeting. Skips holidays and days off.'
            : 'One-off meeting on the date below.'
          : repeating
            ? `Due every ${value.repeat
                .slice()
                .sort()
                .map((d) => DAYS[d - 1])
                .join(', ')}, starting at the date below. Planned ${
                value.lead.trim() === ''
                  ? 'any day that week'
                  : value.lead.trim() === '0'
                    ? 'on the day itself'
                    : `from ${value.lead.trim()} day(s) before`
              }. Skips holidays and days off.`
            : 'Leave empty for a one-off task.'}
      </Text>

      {!isMeeting && !repeating && (
        <>
          <Text style={styles.label}>Not before (optional)</Text>
          <View style={styles.timeRow}>
            <Pressable style={styles.dateButton} onPress={() => setShowStartPicker(true)}>
              <Text style={{ color: c.text }}>{value.startDate ? formatDateDMY(value.startDate) : 'Any time'}</Text>
            </Pressable>
            {value.startDate && (
              <Pressable onPress={() => set({ startDate: null })} hitSlop={8} style={{ justifyContent: 'center' }}>
                <Text style={{ color: c.danger }}>Clear</Text>
              </Pressable>
            )}
          </View>
          {showStartPicker && (
            <DateTimePicker
              value={value.startDate ? fromDateKey(value.startDate) : new Date()}
              mode="date"
              display={Platform.OS === 'ios' ? 'inline' : 'default'}
              onChange={(_e, selected) => {
                setShowStartPicker(Platform.OS === 'ios');
                if (selected) set({ startDate: toDateKey(selected) });
              }}
            />
          )}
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
    dateButton: {
      borderWidth: 1,
      borderColor: c.border,
      borderRadius: 8,
      paddingHorizontal: 12,
      paddingVertical: 10,
      alignSelf: 'flex-start',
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
