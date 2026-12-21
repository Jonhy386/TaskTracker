// Time logged on a work project without a task (a whole-project timer), shown
// on Today so it can be assigned. Took over from the retired Log time screen.
// Tap an entry to assign it to a task (or edit/split it).
// Only days not yet registered in the company system: once a day is marked
// registered, its leftover untasked time drops off.
import { useFocusEffect, useRouter } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { formatDateTimeDMY, formatDuration, formatTimeOnly } from '../lib/format';
import { listProjects, listUncategorizedSessions } from '../lib/queries';
import { loadRegisteredDays } from '../lib/registeredDays';
import { useRemoteRefresh } from '../lib/remoteChanges';
import { useThemeColors, type ThemeColors } from '../lib/theme';
import type { Project, TimeSession } from '../lib/types';
import { useSession } from '../lib/useSession';
import { toDateKey } from '../lib/workCalendar';

const FIRST = 5;

export function UntaskedTime({ style }: { style?: object }) {
  const db = useSQLiteContext();
  const router = useRouter();
  const c = useThemeColors();
  const styles = useMemo(() => createStyles(c), [c]);
  const [sessions, setSessions] = useState<TimeSession[]>([]);
  const [projects, setProjects] = useState<Map<string, Project>>(new Map());
  const [showAll, setShowAll] = useState(false);
  const { session } = useSession();
  const userId = session?.user.id;

  const reload = useCallback(async () => {
    const [rows, projectRows, registered] = await Promise.all([
      listUncategorizedSessions(db),
      listProjects(db),
      loadRegisteredDays(userId),
    ]);
    const byId = new Map(projectRows.map((p) => [p.id, p]));
    // Work only: personal time doesn't need a task. Registered days are done.
    setSessions(
      rows.filter(
        (s) => byId.get(s.project_id)?.kind !== 'personal' && !registered.has(toDateKey(new Date(s.start_time)))
      )
    );
    setProjects(byId);
  }, [db, userId]);

  useRemoteRefresh(reload);
  useFocusEffect(
    useCallback(() => {
      reload();
    }, [reload])
  );

  if (sessions.length === 0) return null;
  const shown = showAll ? sessions : sessions.slice(0, FIRST);
  return (
    <View style={[styles.card, style]}>
      <Text style={styles.title}>Time without a task · {sessions.length}</Text>
      <Text style={styles.hint}>Tap one to assign it to a task.</Text>
      {shown.map((s) => {
        const p = projects.get(s.project_id);
        return (
          <Pressable key={s.id} style={styles.row} onPress={() => router.push(`/edit-session?sessionId=${s.id}`)}>
            <View style={[styles.dot, { backgroundColor: p?.color ?? '#999' }]} />
            <View style={{ flex: 1 }}>
              <Text style={styles.name} numberOfLines={1}>
                {p?.name ?? 'Unknown project'}
              </Text>
              <Text style={styles.meta} numberOfLines={1}>
                {formatDateTimeDMY(s.start_time)}
                {s.end_time ? ` – ${formatTimeOnly(s.end_time)}` : ''}
                {s.duration_seconds != null ? ` · ${formatDuration(s.duration_seconds)}` : ''}
              </Text>
            </View>
            <Text style={styles.link}>Assign ›</Text>
          </Pressable>
        );
      })}
      {sessions.length > FIRST && (
        <Pressable onPress={() => setShowAll((v) => !v)} hitSlop={6}>
          <Text style={styles.link}>{showAll ? 'Show fewer' : `Show all ${sessions.length}`}</Text>
        </Pressable>
      )}
    </View>
  );
}

function createStyles(c: ThemeColors) {
  return StyleSheet.create({
    card: { backgroundColor: c.surface, borderRadius: 12, borderWidth: 1, borderColor: c.border, padding: 12, gap: 6 },
    title: { fontSize: 13, fontWeight: '700', color: c.text },
    hint: { fontSize: 12, color: c.textMuted },
    row: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 4 },
    dot: { width: 8, height: 8, borderRadius: 4 },
    name: { fontSize: 14, color: c.text, fontWeight: '500' },
    meta: { fontSize: 12, color: c.textSecondary },
    link: { fontSize: 13, color: c.link },
  });
}
