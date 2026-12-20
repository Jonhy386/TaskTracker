// Someone else's tasks: reminders only (no ▶, no time, no planning). Shown
// only in Project plans, as their own section at the bottom (never on Today
// or in the task lists). ✓ ticks one off once it's done.
import { useRouter } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useMemo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { formatDayShort } from '../lib/meetings';
import { hapticImpact } from '../lib/haptics';
import { markTaskDone } from '../lib/queries';
import { useThemeColors, type ThemeColors } from '../lib/theme';
import type { Project, Task } from '../lib/types';
import { toDateKey } from '../lib/workCalendar';

const isOpen = (t: Task) => t.status === 'not_started' || t.status === 'in_progress';

/** The 👤 Others section: a list of someone else's tasks, with ✓ to tick one off. */
export function OthersSection({
  tasks,
  projects,
  onChange,
  showProject = true,
  style,
}: {
  tasks: Task[];
  projects: Map<string, Project>;
  onChange?: () => void;
  showProject?: boolean;
  style?: object;
}) {
  const db = useSQLiteContext();
  const router = useRouter();
  const c = useThemeColors();
  const styles = useMemo(() => createStyles(c), [c]);
  const today = toDateKey(new Date());
  if (tasks.length === 0) return null;
  return (
    <View style={[styles.card, style]}>
      <Text style={styles.title}>👤 Others · {tasks.length}</Text>
      {tasks.map((t) => {
        const p = projects.get(t.project_id);
        const late = !!t.due_date && t.due_date < today && isOpen(t);
        const done = t.status === 'done';
        return (
          <Pressable key={t.id} style={styles.row} onPress={() => router.push(`/task/${t.id}`)}>
            <View style={[styles.dot, { backgroundColor: p?.color ?? '#999' }]} />
            <View style={{ flex: 1 }}>
              <Text style={[styles.name, done && styles.doneText]} numberOfLines={1}>
                {t.title}
              </Text>
              <Text style={styles.meta} numberOfLines={1}>
                <Text style={styles.who}>👤 {t.assignee}</Text>
                {showProject && p ? ` · ${p.name}` : ''}
                {t.due_date ? (late ? '' : ` · ${formatDayShort(t.due_date)}`) : ''}
              </Text>
            </View>
            {late && <Text style={styles.late}>{formatDayShort(t.due_date!)}</Text>}
            {isOpen(t) ? (
              <Pressable
                hitSlop={8}
                style={styles.tick}
                onPress={async () => {
                  hapticImpact();
                  await markTaskDone(db, t.id);
                  onChange?.();
                }}
              >
                <Text style={styles.tickText}>✓</Text>
              </Pressable>
            ) : (
              <Text style={styles.doneMark}>{done ? '✓' : '✕'}</Text>
            )}
          </Pressable>
        );
      })}
    </View>
  );
}

function createStyles(c: ThemeColors) {
  return StyleSheet.create({
    card: {
      padding: 12,
      borderRadius: 12,
      borderWidth: 1,
      borderStyle: 'dashed',
      borderColor: c.border,
      backgroundColor: c.surfaceAlt,
      gap: 6,
    },
    title: { fontSize: 13, fontWeight: '700', color: c.textSecondary },
    row: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 6 },
    dot: { width: 8, height: 8, borderRadius: 4 },
    name: { fontSize: 14, color: c.textSecondary },
    doneText: { textDecorationLine: 'line-through', color: c.textMuted },
    meta: { fontSize: 12, color: c.textMuted },
    who: { fontWeight: '600', color: c.textSecondary },
    late: { fontSize: 11, fontWeight: '700', color: c.danger },
    tick: {
      width: 30,
      height: 30,
      borderRadius: 15,
      borderWidth: 1,
      borderColor: c.border,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: c.surface,
    },
    tickText: { fontSize: 14, color: c.textSecondary },
    doneMark: { width: 30, textAlign: 'center', color: c.textMuted },
  });
}
