// Repeating meetings: the next few weeks, each of which can be moved to
// another day or skipped on its own ("this week it's on Wednesday"), while
// the rest of the series stays on its usual day. Stored in moved_dates.
import { useSQLiteContext } from 'expo-sqlite';
import { useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { hapticSuccess } from '../lib/haptics';
import { syncMeetingLinks } from '../lib/meetingLinks';
import { formatDayShort, occursOn, upcomingOccurrences, withMovedOccurrence, type Occurrence } from '../lib/meetings';
import { updateTask } from '../lib/queries';
import { useThemeColors, type ThemeColors } from '../lib/theme';
import type { Project, Task } from '../lib/types';
import { toDateKey } from '../lib/workCalendar';

const WEEKS_SHOWN = 4;

function addDays(date: string, n: number): string {
  const [y, m, d] = date.split('-').map(Number);
  return toDateKey(new Date(y, m - 1, d + n));
}

/** Days this week's meeting can move to: Mon of its week to Fri of the next, not in the past. */
function targetDays(task: Task, occ: Occurrence, today: string): { label: string; days: string[] }[] {
  const [y, m, d] = occ.original.split('-').map(Number);
  const js = new Date(y, m - 1, d).getDay();
  const monday = addDays(occ.original, -((js + 6) % 7));
  const week = (start: string) =>
    [0, 1, 2, 3, 4]
      .map((i) => addDays(start, i))
      .filter((day) => day >= today && day !== occ.date && (day === occ.original || !occursOn(task, day)));
  return [
    { label: 'Same week', days: week(monday) },
    { label: 'Next week', days: week(addDays(monday, 7)) },
  ].filter((g) => g.days.length > 0);
}

export function MeetingWeeks({ task, project, onChange }: { task: Task; project: Project | undefined; onChange: () => void }) {
  const db = useSQLiteContext();
  const c = useThemeColors();
  const s = useMemo(() => createStyles(c), [c]);
  const [open, setOpen] = useState<string | null>(null); // original date being moved

  if (!task.repeat_days || task.status === 'done' || task.status === 'cancelled') return null;
  const today = toDateKey(new Date());
  const weeks = upcomingOccurrences(task, today, WEEKS_SHOWN);
  if (weeks.length === 0) return null;

  async function move(original: string, target: string | null) {
    hapticSuccess();
    const moved_dates = withMovedOccurrence(task, original, target);
    await updateTask(db, task.id, { moved_dates });
    // Its "Send minutes" / "Prepare" follow-ups move with it.
    await syncMeetingLinks(db, { ...task, moved_dates }, project);
    setOpen(null);
    onChange();
  }

  return (
    <View style={s.box}>
      <Text style={s.heading}>Next weeks</Text>
      {weeks.map((occ) => {
        const moved = occ.date !== occ.original;
        const skipped = occ.date === null;
        const isOpen = open === occ.original;
        return (
          <View key={occ.original} style={s.week}>
            <View style={s.row}>
              <View style={{ flex: 1 }}>
                <Text style={[s.day, skipped && s.skipped]}>
                  {formatDayShort(occ.date ?? occ.original)}
                  {occ.date === today ? ' · today' : ''}
                </Text>
                {moved && (
                  <Text style={s.note}>
                    {skipped ? 'Skipped this week' : `Moved from ${formatDayShort(occ.original)}`}
                  </Text>
                )}
              </View>
              {moved && (
                <Pressable hitSlop={8} style={s.chip} onPress={() => move(occ.original, occ.original)}>
                  <Text style={s.chipText}>Undo</Text>
                </Pressable>
              )}
              {!skipped && (
                <Pressable hitSlop={8} style={[s.chip, isOpen && s.chipOn]} onPress={() => setOpen(isOpen ? null : occ.original)}>
                  <Text style={[s.chipText, isOpen && s.chipTextOn]}>{isOpen ? 'Close' : 'Move'}</Text>
                </Pressable>
              )}
            </View>
            {isOpen && (
              <View style={s.picker}>
                <Text style={s.note}>Move just this week to:</Text>
                {targetDays(task, occ, today).map((g) => (
                  <View key={g.label}>
                    <Text style={s.groupLabel}>{g.label}</Text>
                    <View style={s.chips}>
                      {g.days.map((day) => (
                        <Pressable key={day} style={[s.chip, day === occ.original && s.usualChip]} onPress={() => move(occ.original, day)}>
                          <Text style={s.chipText}>
                            {formatDayShort(day).replace(/ \w+$/, '')}
                            {day === occ.original ? ' (usual)' : ''}
                          </Text>
                        </Pressable>
                      ))}
                    </View>
                  </View>
                ))}
                <Pressable style={[s.chip, s.skipChip]} onPress={() => move(occ.original, null)}>
                  <Text style={[s.chipText, { color: c.danger }]}>Skip this week</Text>
                </Pressable>
              </View>
            )}
          </View>
        );
      })}
    </View>
  );
}

function createStyles(c: ThemeColors) {
  return StyleSheet.create({
    box: { marginTop: 10, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: c.border, paddingTop: 8 },
    heading: { fontSize: 13, fontWeight: '600', color: c.textSecondary, marginBottom: 2 },
    week: { paddingVertical: 6 },
    row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    day: { fontSize: 14, color: c.text },
    skipped: { textDecorationLine: 'line-through', color: c.textMuted },
    note: { fontSize: 12, color: c.textMuted, marginTop: 2 },
    picker: { marginTop: 6, gap: 6 },
    groupLabel: { fontSize: 12, fontWeight: '600', color: c.textSecondary, marginTop: 4, marginBottom: 4 },
    chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
    chip: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 12, borderWidth: 1, borderColor: c.border },
    chipOn: { backgroundColor: c.accent, borderColor: c.accent },
    chipText: { fontSize: 13, lineHeight: 18, color: c.text },
    chipTextOn: { color: c.accentText, fontWeight: '600' },
    usualChip: { borderStyle: 'dashed' },
    skipChip: { alignSelf: 'flex-start', marginTop: 4, borderColor: c.danger },
  });
}
