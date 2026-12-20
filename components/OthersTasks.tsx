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

// One steady colour per person / team, so names are easy to tell apart.
const CHIP_COLORS = ['#7C3AED', '#0891B2', '#DB2777', '#2563EB', '#9333EA', '#4F46E5', '#0D9488', '#64748B']; // no green/amber/red: those mean phase status
export function assigneeColor(name: string): string {
  let h = 0;
  for (const ch of name.trim().toLowerCase()) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return CHIP_COLORS[h % CHIP_COLORS.length];
}

/** Coloured 👤 name chip for a task someone else does. */
export function AssigneeChip({ name }: { name: string }) {
  const color = assigneeColor(name);
  return (
    <View style={{ flexDirection: 'row', alignSelf: 'flex-start', alignItems: 'center', paddingHorizontal: 8, paddingVertical: 2, borderRadius: 10, backgroundColor: color + '22', borderWidth: 1, borderColor: color }}>
      <Text style={{ fontSize: 12, fontWeight: '700', color }} numberOfLines={1}>
        👤 {name.trim()}
      </Text>
    </View>
  );
}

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
              <View style={styles.metaRow}>
                <AssigneeChip name={t.assignee ?? ''} />
                <Text style={styles.meta} numberOfLines={1}>
                  {showProject && p ? p.name : ''}
                  {t.due_date && !late ? `${showProject && p ? ' · ' : ''}${formatDayShort(t.due_date)}` : ''}
                </Text>
              </View>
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
    metaRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 2 },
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
