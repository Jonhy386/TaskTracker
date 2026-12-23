// "Recover": objectives of earlier weeks that were not achieved, offered while planning future
// weeks. Per objective: copy it into one of the two target weeks, keep it for later (stays on
// the list for the next review) or drop it (never offered again). The original objective keeps
// its status and reason, so that week's plan email does not change.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { showAlert } from '../lib/alert';
import { carryObjective, dismissObjective, loadRecoverable, type WeeklyObjective } from '../lib/fridayReview';
import { isoWeek } from '../lib/planEmail';
import { useThemeColors, type ThemeColors } from '../lib/theme';
import type { Project, Task } from '../lib/types';

export function RecoverObjectives(props: {
  userId: string | undefined;
  /** The two weeks (Mondays) being planned. */
  targets: [string, string];
  projects: Project[];
  tasks: Task[];
  /** Called after a copy / drop, so the caller reloads its objectives. */
  onChanged: () => void;
}) {
  const { userId, targets, projects, tasks, onChanged } = props;
  const c = useThemeColors();
  const styles = useMemo(() => createStyles(c), [c]);
  const [list, setList] = useState<WeeklyObjective[]>([]);
  const [later, setLater] = useState<Set<string>>(new Set());
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    if (!userId) return;
    loadRecoverable(userId, targets[0], projects).then(setList).catch(() => setList([]));
  }, [userId, targets, projects]);
  useEffect(load, [load]);

  const shown = list.filter((o) => !later.has(o.id));
  if (shown.length === 0) return null;
  const projectOf = (id: string | null) => projects.find((p) => p.id === id);

  async function act(fn: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    try {
      await fn();
      load();
      onChanged();
    } catch (err) {
      showAlert('Could not save', err instanceof Error ? err.message : 'Try again');
    } finally {
      setBusy(false);
    }
  }

  return (
    <View style={styles.box}>
      <Pressable style={styles.head} onPress={() => setOpen((v) => !v)}>
        <Text style={styles.title}>↩️ {shown.length}</Text>
        <Text style={styles.muted}>{open ? '▴' : '▾'}</Text>
      </Pressable>
      {open &&
        shown.map((o) => {
          const p = projectOf(o.project_id);
          return (
            <View key={o.id} style={styles.row}>
              <View style={styles.line}>
                {p && <View style={[styles.dot, { backgroundColor: p.color }]} />}
                <Text style={styles.name} numberOfLines={2}>
                  {o.title}
                </Text>
                <Text style={styles.muted}>W{isoWeek(o.week_start)}</Text>
              </View>
              <View style={styles.btns}>
                {targets.map((w) => (
                  <Pressable key={w} style={[styles.btn, styles.btnMain]} onPress={() => act(() => carryObjective(userId!, o, w, tasks))}>
                    <Text style={styles.mainText}>→ W{isoWeek(w)}</Text>
                  </Pressable>
                ))}
                <Pressable style={styles.btn} onPress={() => setLater((s) => new Set(s).add(o.id))}>
                  <Text style={styles.btnText}>Later</Text>
                </Pressable>
                <Pressable style={styles.btn} onPress={() => act(() => dismissObjective(userId!, o.id))}>
                  <Text style={[styles.btnText, { color: c.danger }]}>Drop</Text>
                </Pressable>
              </View>
            </View>
          );
        })}
    </View>
  );
}

function createStyles(c: ThemeColors) {
  return StyleSheet.create({
    box: { marginBottom: 16, padding: 12, borderRadius: 12, backgroundColor: c.surface, borderWidth: 1, borderColor: c.border, maxWidth: 720 },
    head: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
    title: { fontSize: 16, fontWeight: '700', color: c.text },
    muted: { fontSize: 12, color: c.textMuted },
    row: { marginTop: 12, paddingTop: 12, borderTopWidth: 1, borderTopColor: c.border },
    line: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    dot: { width: 8, height: 8, borderRadius: 4 },
    name: { flex: 1, fontSize: 14, color: c.text },
    btns: { flexDirection: 'row', gap: 8, marginTop: 10 },
    btn: { flex: 1, alignItems: 'center', paddingVertical: 12, borderRadius: 10, borderWidth: 1, borderColor: c.border, backgroundColor: c.background },
    btnMain: { backgroundColor: c.accent, borderColor: c.accent },
    mainText: { color: c.accentText, fontWeight: '700', fontSize: 14 },
    btnText: { color: c.text, fontSize: 14, fontWeight: '500' },
  });
}
