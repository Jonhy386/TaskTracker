// Import from Outlook: proposes the meetings in João's work calendar (next 5 weeks) with a suggested
// project for each. He ticks the ones to add, fixes the project where it is wrong, and taps Import.
// Nothing is added before that. Also shows meetings that moved or were removed in Outlook, and
// whole-day holidays that can become days off. The Worker does the reading (worker/outlookSync.mjs).
import { useFocusEffect } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { formatDayShort } from '../lib/meetings';
import { notifyRemoteChange } from '../lib/remoteChanges';
import { runSync } from '../lib/sync';
import { useThemeColors, type ThemeColors } from '../lib/theme';
import { useSession } from '../lib/useSession';

const API_BASE = Platform.OS === 'web' ? '' : 'https://tasktracker-pwa.joaomlopes1995.workers.dev';

interface Slot {
  title: string;
  date: string;
  start_time: string;
  end_time: string;
}
interface Item extends Slot {
  kind: 'new' | 'changed' | 'skipped';
  key: string;
  task_id?: string;
  project_id: string | null;
  matched?: boolean;
  old?: Slot;
}
interface Gone extends Slot {
  task_id: string;
  project_id: string;
}
interface DaysOff {
  label: string;
  from: string;
  to: string;
  dates: string[];
}
interface Proposals {
  alreadyEntered: number;
  projects: { id: string; name: string; color: string }[];
  items: Item[];
  gone: Gone[];
  daysOff: DaysOff[];
}

const range = (a: string, b: string) => (a === b ? formatDayShort(a) : `${formatDayShort(a)} – ${formatDayShort(b)}`);
const time = (s: Slot) => `${s.start_time}–${s.end_time}`;

export default function OutlookImportScreen() {
  const db = useSQLiteContext();
  const c = useThemeColors();
  const styles = useMemo(() => createStyles(c), [c]);
  const { session } = useSession();
  const token = session?.access_token;
  const userId = session?.user.id;

  const [data, setData] = useState<Proposals | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const [ticked, setTicked] = useState<Record<string, boolean>>({});
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const [projectOf, setProjectOf] = useState<Record<string, string | null>>({});
  const [picking, setPicking] = useState<string | null>(null);
  const [showSkipped, setShowSkipped] = useState(false);

  const call = useCallback(
    async (path: string, init?: RequestInit) => {
      const res = await fetch(`${API_BASE}${path}`, { ...init, headers: { ...(init?.headers ?? {}), authorization: `Bearer ${token}`, 'content-type': 'application/json' } });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error === 'not_configured' ? 'Calendar link not set up yet' : body.message || `Error ${res.status}`);
      }
      return res.json();
    },
    [token]
  );

  const load = useCallback(async () => {
    if (!token) return;
    setError(null);
    try {
      const p: Proposals = await call('/api/outlook/proposals');
      setData(p);
      const t: Record<string, boolean> = {};
      const pr: Record<string, string | null> = {};
      for (const i of p.items) {
        t[i.key] = i.kind === 'changed' || (i.kind === 'new' && !!i.matched);
        pr[i.key] = i.project_id;
      }
      for (const g of p.gone) t[g.task_id] = true;
      for (const d of p.daysOff) t[`off:${d.from}`] = true;
      setTicked(t);
      setTouched({});
      setProjectOf(pr);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load');
    }
  }, [token, call]);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load])
  );

  const toggle = (k: string) => {
    setTicked((t) => ({ ...t, [k]: !t[k] }));
    setTouched((t) => ({ ...t, [k]: true }));
  };
  const pickProject = (key: string, projectId: string) => {
    setProjectOf((p) => ({ ...p, [key]: projectId }));
    setTicked((t) => ({ ...t, [key]: true }));
    setTouched((t) => ({ ...t, [key]: true }));
    setPicking(null);
  };

  const fresh = (data?.items ?? []).filter((i) => i.kind === 'new');
  const changed = (data?.items ?? []).filter((i) => i.kind === 'changed');
  const skipped = (data?.items ?? []).filter((i) => i.kind === 'skipped');
  const toAdd = [...fresh, ...skipped].filter((i) => ticked[i.key] && projectOf[i.key]);
  const count =
    toAdd.length +
    changed.filter((i) => ticked[i.key]).length +
    (data?.gone ?? []).filter((g) => ticked[g.task_id]).length +
    (data?.daysOff ?? []).filter((d) => ticked[`off:${d.from}`]).length;

  const doImport = async () => {
    if (!data || busy) return;
    setBusy(true);
    setError(null);
    try {
      const body = {
        create: toAdd.map((i) => ({ key: i.key, title: i.title, date: i.date, start_time: i.start_time, end_time: i.end_time, project_id: projectOf[i.key] })),
        update: changed.filter((i) => ticked[i.key]).map((i) => ({ task_id: i.task_id, title: i.title, date: i.date, start_time: i.start_time, end_time: i.end_time })),
        cancel: data.gone.filter((g) => ticked[g.task_id]).map((g) => g.task_id),
        daysOff: data.daysOff.filter((d) => ticked[`off:${d.from}`]).flatMap((d) => d.dates),
        skip: fresh.filter((i) => touched[i.key] && !ticked[i.key]).map((i) => i.key),
      };
      const r = await call('/api/outlook/import', { method: 'POST', body: JSON.stringify(body) });
      if (userId) await runSync(db, userId).catch(() => {});
      notifyRemoteChange();
      const parts = [r.created && `${r.created} added`, r.updated && `${r.updated} updated`, r.cancelled && `${r.cancelled} cancelled`, r.daysOff && `${r.daysOff} days off`].filter(Boolean);
      setDone(parts.length ? `✓ ${parts.join(' · ')}` : '✓ Done');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Import failed');
    } finally {
      setBusy(false);
    }
  };

  const projectName = (id: string | null) => data?.projects.find((p) => p.id === id);

  const box = (on: boolean) => (
    <View style={[styles.box, on && styles.boxOn]}>{on ? <Text style={styles.tick}>✓</Text> : null}</View>
  );

  const chip = (itemKey: string) => {
    const p = projectName(projectOf[itemKey] ?? null);
    return (
      <Pressable style={[styles.chip, !p && styles.chipEmpty]} onPress={() => setPicking(itemKey)} hitSlop={6}>
        {p ? <View style={[styles.dot, { backgroundColor: p.color }]} /> : null}
        <Text style={[styles.chipText, !p && styles.chipEmptyText]} numberOfLines={1}>
          {p ? p.name : 'Pick project'} ▾
        </Text>
      </Pressable>
    );
  };

  const renderDays = (list: Item[]) => {
    const days = [...new Set(list.map((i) => i.date))];
    return days.map((day) => (
      <View key={day}>
        <Text style={styles.day}>{formatDayShort(day)}</Text>
        {list
          .filter((i) => i.date === day)
          .map((i) => (
            <Pressable key={i.key} style={styles.row} onPress={() => toggle(i.key)}>
              {box(!!ticked[i.key])}
              <View style={styles.rowBody}>
                <Text style={styles.time}>{time(i)}</Text>
                <Text style={styles.title} numberOfLines={2}>
                  {i.title}
                </Text>
              </View>
              {chip(i.key)}
            </Pressable>
          ))}
      </View>
    ));
  };

  if (!token) return <View style={styles.center}><ActivityIndicator /></View>;

  return (
    <View style={styles.container}>
      <ScrollView contentContainerStyle={styles.content}>
        {!data && !error ? <ActivityIndicator style={{ marginTop: 40 }} /> : null}
        {error ? (
          <Pressable onPress={load}>
            <Text style={styles.error}>⚠️ {error} · tap to retry</Text>
          </Pressable>
        ) : null}
        {done ? <Text style={styles.done}>{done}</Text> : null}

        {data && fresh.length === 0 && changed.length === 0 && data.gone.length === 0 && data.daysOff.length === 0 && !error ? (
          <Text style={styles.empty}>🎉 Nothing new in Outlook</Text>
        ) : null}

        {fresh.length > 0 ? (
          <>
            <Text style={styles.section}>📥 New · {fresh.length}</Text>
            {renderDays(fresh)}
          </>
        ) : null}

        {changed.length > 0 ? (
          <>
            <Text style={styles.section}>🔄 Changed · {changed.length}</Text>
            {changed.map((i) => (
              <Pressable key={i.key} style={styles.row} onPress={() => toggle(i.key)}>
                {box(!!ticked[i.key])}
                <View style={styles.rowBody}>
                  <Text style={styles.title} numberOfLines={2}>
                    {i.title}
                  </Text>
                  <Text style={styles.old}>
                    {i.old ? `${formatDayShort(i.old.date)} ${time(i.old)}` : ''} →{' '}
                    <Text style={styles.time}>
                      {formatDayShort(i.date)} {time(i)}
                    </Text>
                  </Text>
                </View>
              </Pressable>
            ))}
          </>
        ) : null}

        {data && data.gone.length > 0 ? (
          <>
            <Text style={styles.section}>🗑 Gone from Outlook · {data.gone.length}</Text>
            {data.gone.map((g) => (
              <Pressable key={g.task_id} style={styles.row} onPress={() => toggle(g.task_id)}>
                {box(!!ticked[g.task_id])}
                <View style={styles.rowBody}>
                  <Text style={styles.title} numberOfLines={2}>
                    {g.title}
                  </Text>
                  <Text style={styles.old}>
                    {formatDayShort(g.date)} {time(g)} · cancel
                  </Text>
                </View>
              </Pressable>
            ))}
          </>
        ) : null}

        {data && data.daysOff.length > 0 ? (
          <>
            <Text style={styles.section}>🌴 Days off</Text>
            {data.daysOff.map((d) => (
              <Pressable key={d.from} style={styles.row} onPress={() => toggle(`off:${d.from}`)}>
                {box(!!ticked[`off:${d.from}`])}
                <View style={styles.rowBody}>
                  <Text style={styles.title}>{d.label}</Text>
                  <Text style={styles.old}>
                    {range(d.from, d.to)} · {d.dates.length} work days
                  </Text>
                </View>
              </Pressable>
            ))}
          </>
        ) : null}

        {skipped.length > 0 ? (
          <>
            <Pressable onPress={() => setShowSkipped((v) => !v)}>
              <Text style={styles.section}>
                {showSkipped ? '▾' : '▸'} 🙈 Skipped · {skipped.length}
              </Text>
            </Pressable>
            {showSkipped ? renderDays(skipped) : null}
          </>
        ) : null}

        {data && data.alreadyEntered > 0 ? <Text style={styles.footnote}>{data.alreadyEntered} already in the app</Text> : null}
      </ScrollView>

      <View style={styles.bar}>
        <Pressable style={[styles.button, (count === 0 || busy) && styles.buttonOff]} onPress={doImport} disabled={count === 0 || busy}>
          {busy ? <ActivityIndicator color={c.accentText} /> : <Text style={styles.buttonText}>{count > 0 ? `Import ${count}` : 'Nothing ticked'}</Text>}
        </Pressable>
      </View>

      <Modal visible={picking !== null} transparent animationType="fade" onRequestClose={() => setPicking(null)}>
        <Pressable style={styles.backdrop} onPress={() => setPicking(null)}>
          <View style={styles.sheet}>
            <ScrollView>
              {(data?.projects ?? []).map((p) => (
                <Pressable key={p.id} style={styles.pickRow} onPress={() => picking && pickProject(picking, p.id)}>
                  <View style={[styles.dot, { backgroundColor: p.color }]} />
                  <Text style={styles.pickText}>{p.name}</Text>
                </Pressable>
              ))}
            </ScrollView>
          </View>
        </Pressable>
      </Modal>
    </View>
  );
}

function createStyles(c: ThemeColors) {
  return StyleSheet.create({
    container: { flex: 1, backgroundColor: c.background },
    center: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: c.background },
    content: { padding: 16, paddingBottom: 110 },
    section: { fontSize: 15, fontWeight: '700', color: c.text, marginTop: 22, marginBottom: 6 },
    day: { fontSize: 13, fontWeight: '600', color: c.textSecondary, marginTop: 12, marginBottom: 4 },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      paddingVertical: 10,
      paddingHorizontal: 12,
      backgroundColor: c.surface,
      borderRadius: 12,
      marginBottom: 6,
    },
    rowBody: { flex: 1 },
    time: { fontSize: 12, fontWeight: '600', color: c.link },
    title: { fontSize: 15, color: c.text, fontWeight: '500' },
    old: { fontSize: 12, color: c.textSecondary, marginTop: 2 },
    box: { width: 24, height: 24, borderRadius: 7, borderWidth: 2, borderColor: c.border, alignItems: 'center', justifyContent: 'center' },
    boxOn: { backgroundColor: c.accent, borderColor: c.accent },
    tick: { color: c.accentText, fontSize: 14, fontWeight: '800' },
    chip: { flexDirection: 'row', alignItems: 'center', gap: 6, maxWidth: 130, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 14, backgroundColor: c.surfaceAlt },
    chipEmpty: { backgroundColor: c.warningBg },
    chipText: { fontSize: 12, fontWeight: '600', color: c.text, flexShrink: 1 },
    chipEmptyText: { color: c.warning },
    dot: { width: 10, height: 10, borderRadius: 5 },
    error: { color: c.danger, fontSize: 14, marginVertical: 12 },
    done: { color: c.link, fontSize: 15, fontWeight: '700', marginVertical: 8 },
    empty: { textAlign: 'center', fontSize: 16, color: c.textSecondary, marginTop: 40 },
    footnote: { textAlign: 'center', fontSize: 12, color: c.textMuted, marginTop: 20 },
    bar: { position: 'absolute', left: 0, right: 0, bottom: 0, padding: 16, backgroundColor: c.background, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: c.border },
    button: { backgroundColor: c.accent, borderRadius: 14, paddingVertical: 15, alignItems: 'center' },
    buttonOff: { opacity: 0.35 },
    buttonText: { color: c.accentText, fontSize: 16, fontWeight: '700' },
    backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)', justifyContent: 'flex-end' },
    sheet: { maxHeight: '60%', backgroundColor: c.background, borderTopLeftRadius: 18, borderTopRightRadius: 18, padding: 12 },
    pickRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 14, paddingHorizontal: 12 },
    pickText: { fontSize: 16, color: c.text },
  });
}
