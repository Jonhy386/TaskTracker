import { usePathname, useRouter } from 'expo-router';
import { countUnclassifiedTasks } from '../lib/categories';
import { useSQLiteContext } from 'expo-sqlite';
import { useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { getRunningSession, getTask, listPausedSessions, listPendingCaptures, listProjects, onTimerChange, pauseTimer, stopTimer, type PausedTimer } from '../lib/queries';
import { PausedTimers } from './PausedTimers';
import { notifyRemoteChange } from '../lib/remoteChanges';
import { useThemeColors, type ThemeColors } from '../lib/theme';
import type { TimeSession } from '../lib/types';
import { ElapsedTime } from './ElapsedTime';

type Route =
  | '/'
  | '/dashboard'
  | '/tasks'
  | '/ideas'
  | '/plan-week'
  | '/friday-review'
  | '/project-plans'
  | '/project-board'
  | '/gantt'
  | '/clients'
  | '/outlook-import'
  | '/calendar'
  | '/reports'
  | '/needs-review'
  | '/estimates'
  | '/classify'
  | '/settings';

// Same destinations as the phone: its bottom bar (Today, Plan week, Time,
// Dashboard) first, then the More screen's items in the same order, flattened
// into one list so every screen is one click away.
const MAIN: { label: string; icon: string; route: Route; key: string }[] = [
  { label: 'Today', icon: '🏠', route: '/', key: '1' },
  { label: 'Plan my week', icon: '🗓️', route: '/plan-week', key: '2' },
  { label: 'Time report', icon: '📊', route: '/reports', key: '3' },
  { label: 'Dashboard', icon: '📈', route: '/dashboard', key: '4' },
];
const MORE: { label: string; icon: string; route: Route }[] = [
  { label: 'Friday review', icon: '🗒️', route: '/friday-review' },
  { label: 'Project plans', icon: '🧭', route: '/project-plans' },
  // Hidden for now; restore this line to bring the board back.
  // { label: 'Project board (new)', icon: '🗂️', route: '/project-board' },
  { label: 'Gantt', icon: '📐', route: '/gantt' },
  { label: 'Client view', icon: '🤝', route: '/clients' },
  { label: 'Import from Outlook', icon: '📥', route: '/outlook-import' },
  { label: 'Tasks', icon: '✅', route: '/tasks' },
  { label: 'Ideas', icon: '💡', route: '/ideas' },
  { label: 'Calendar', icon: '📅', route: '/calendar' },
  { label: 'Needs review', icon: '📋', route: '/needs-review' },
  { label: 'Estimates vs actual', icon: '🎯', route: '/estimates' },
  { label: 'Unclassified tasks', icon: '🏷️', route: '/classify' },
  { label: 'Settings', icon: '⚙️', route: '/settings' },
];

export const SIDEBAR_WIDTH = 232;

export function DesktopSidebar() {
  const db = useSQLiteContext();
  const router = useRouter();
  const pathname = usePathname();
  const c = useThemeColors();
  const styles = useMemo(() => createStyles(c), [c]);
  const [running, setRunning] = useState<TimeSession | null>(null);
  const [runningLabel, setRunningLabel] = useState('');
  const [pendingCount, setPendingCount] = useState(0);
  const [unclassified, setUnclassified] = useState(0);
  const [paused, setPaused] = useState<PausedTimer[]>([]);
  const [tick, setTick] = useState(0);
  const refresh = () => {
    setTick((t) => t + 1);
    notifyRemoteChange();
  };

  // The sidebar lives outside the screens, so it can't hear their reloads:
  // a light poll of the local database keeps the timer and badge current.
  useEffect(() => {
    let alive = true;
    async function load() {
      const [session, pending, pausedRows, untagged] = await Promise.all([
        getRunningSession(db),
        listPendingCaptures(db),
        listPausedSessions(db),
        countUnclassifiedTasks(db),
      ]);
      if (!alive) return;
      setUnclassified(untagged);
      setRunning(session);
      setPendingCount(pending.length);
      setPaused(pausedRows);
      if (session) {
        const label = session.task_id
          ? (await getTask(db, session.task_id))?.title
          : (await listProjects(db)).find((p) => p.id === session.project_id)?.name;
        if (alive) setRunningLabel(label ?? 'Timer');
      }
    }
    load();
    const t = setInterval(load, 3000);
    const off = onTimerChange(load);
    return () => {
      alive = false;
      clearInterval(t);
      off();
    };
  }, [db, pathname, tick]);

  // Keyboard shortcuts: N new task, Q quick add, 1-4 main screens.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const el = e.target as HTMLElement | null;
      const tag = el?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el?.isContentEditable) return;
      const k = e.key.toLowerCase();
      if (k === 'n') router.push('/new-task');
      else if (k === 'q') router.push('/capture');
      else {
        const item = MAIN.find((m) => m.key === k);
        if (item) router.navigate(item.route);
        else return;
      }
      e.preventDefault();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [router]);

  const isActive = (route: Route) =>
    route === '/' ? pathname === '/' : pathname === route || pathname.startsWith(route + '/');

  return (
    <View style={styles.sidebar}>
      <Text style={styles.brand}>TaskTracker</Text>

      <View style={styles.actions}>
        <Pressable style={[styles.action, styles.actionPrimary]} onPress={() => router.push('/new-task')}>
          <Text style={styles.actionPrimaryText}>＋ New task</Text>
          <Text style={styles.kbdPrimary}>N</Text>
        </Pressable>
        <Pressable style={styles.action} onPress={() => router.push('/capture')}>
          <Text style={styles.actionText}>🎤 Quick Add</Text>
          <Text style={styles.kbd}>Q</Text>
        </Pressable>
      </View>

      {MAIN.map((item) => (
        <NavItem
          {...item}
          key={item.route}
          active={isActive(item.route)}
          onPress={() => router.navigate(item.route)}
          styles={styles}
        />
      ))}

      <Text style={styles.groupLabel}>More</Text>
      {MORE.map((item) => (
        <NavItem
          key={item.route}
          {...item}
          badge={
            item.route === '/needs-review' && pendingCount > 0
              ? String(pendingCount)
              : item.route === '/classify' && unclassified > 0
                ? String(unclassified)
                : undefined
          }
          active={isActive(item.route)}
          onPress={() => router.navigate(item.route)}
          styles={styles}
        />
      ))}

      <View style={{ flex: 1 }} />

      {paused.length > 0 && (
        <View style={styles.pausedBox}>
          <PausedTimers paused={paused} hasRunning={!!running} onChange={refresh} compact />
        </View>
      )}
      {running && (
        <View style={styles.timer}>
          <Pressable style={{ flex: 1 }} onPress={() => router.navigate('/')}>
            <Text style={styles.timerLabel} numberOfLines={1}>
              ● {runningLabel}
            </Text>
            <ElapsedTime startTime={running.start_time} style={styles.timerTime} />
          </Pressable>
          <Pressable
            style={styles.timerPause}
            accessibilityLabel="Pause"
            onPress={async () => {
              await pauseTimer(db);
              setRunning(null);
              refresh();
            }}
          >
            <Text style={styles.timerPauseText}>⏸</Text>
          </Pressable>
          <Pressable
            style={styles.timerStop}
            onPress={async () => {
              await stopTimer(db, running.id);
              setRunning(null);
              // Let the visible screen pick up the stopped timer (or the resumed one).
              refresh();
            }}
          >
            <Text style={styles.timerStopText}>Stop</Text>
          </Pressable>
        </View>
      )}
    </View>
  );
}

function NavItem(props: {
  label: string;
  icon: string;
  active: boolean;
  badge?: string;
  onPress: () => void;
  styles: ReturnType<typeof createStyles>;
}) {
  const { styles } = props;
  return (
    <Pressable
      onPress={props.onPress}
      // hovered exists on react-native-web only.
      style={(state) => [
        styles.item,
        (state as { hovered?: boolean }).hovered && !props.active && styles.itemHover,
        props.active && styles.itemActive,
      ]}
    >
      <Text style={styles.itemIcon}>{props.icon}</Text>
      <Text style={[styles.itemLabel, props.active && styles.itemLabelActive]}>{props.label}</Text>
      {props.badge && <Text style={styles.badge}>{props.badge}</Text>}
    </Pressable>
  );
}

function createStyles(c: ThemeColors) {
  return StyleSheet.create({
    sidebar: {
      width: SIDEBAR_WIDTH,
      backgroundColor: c.surface,
      borderRightWidth: 1,
      borderRightColor: c.border,
      paddingHorizontal: 12,
      paddingTop: 18,
      paddingBottom: 12,
      gap: 2,
    },
    brand: { fontSize: 17, fontWeight: '700', color: c.text, paddingHorizontal: 10, marginBottom: 14 },
    actions: { gap: 8, marginBottom: 16 },
    action: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: 12,
      paddingVertical: 9,
      borderRadius: 10,
      borderWidth: 1,
      borderColor: c.border,
      backgroundColor: c.background,
    },
    actionPrimary: { backgroundColor: c.accent, borderColor: c.accent },
    actionText: { fontSize: 14, fontWeight: '600', color: c.text },
    actionPrimaryText: { fontSize: 14, fontWeight: '600', color: c.accentText },
    kbd: { fontSize: 11, color: c.textMuted },
    kbdPrimary: { fontSize: 11, color: c.accentText, opacity: 0.6 },
    groupLabel: {
      fontSize: 11,
      fontWeight: '600',
      color: c.textMuted,
      textTransform: 'uppercase',
      letterSpacing: 0.5,
      paddingHorizontal: 10,
      marginTop: 18,
      marginBottom: 4,
    },
    item: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      paddingHorizontal: 10,
      paddingVertical: 8,
      borderRadius: 8,
    },
    itemHover: { backgroundColor: c.surfaceAlt },
    itemActive: { backgroundColor: c.surfaceAlt },
    itemIcon: { fontSize: 15, width: 20, textAlign: 'center' },
    itemLabel: { flex: 1, fontSize: 14, color: c.textSecondary },
    itemLabelActive: { color: c.text, fontWeight: '600' },
    badge: {
      fontSize: 11,
      fontWeight: '700',
      color: c.accentText,
      backgroundColor: c.danger,
      borderRadius: 9,
      paddingHorizontal: 6,
      paddingVertical: 1,
      overflow: 'hidden',
    },
    timer: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      padding: 10,
      borderRadius: 10,
      backgroundColor: c.background,
      borderWidth: 1,
      borderColor: c.border,
    },
    timerLabel: { fontSize: 12, fontWeight: '600', color: '#E11D48' },
    timerTime: { fontSize: 16, fontWeight: '700', color: c.text, marginTop: 2 },
    pausedBox: {
      padding: 10,
      marginBottom: 8,
      borderRadius: 10,
      backgroundColor: c.background,
      borderWidth: 1,
      borderColor: c.border,
    },
    timerPause: { borderRadius: 8, paddingHorizontal: 8, paddingVertical: 5, backgroundColor: c.surfaceAlt },
    timerPauseText: { fontSize: 13, color: c.text },
    timerStop: { backgroundColor: c.danger, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 6 },
    timerStopText: { color: '#fff', fontWeight: '600', fontSize: 13 },
  });
}
