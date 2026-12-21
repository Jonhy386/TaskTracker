import { useFocusEffect, useRouter } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { countUnclassifiedTasks } from '../../lib/categories';
import { listPendingCaptures } from '../../lib/queries';
import { useThemeColors, type ThemeColors } from '../../lib/theme';

const ITEMS: {
  label: string;
  icon: string;
  route: '/friday-review' | '/project-plans' | '/project-board' | '/gantt' | '/clients' | '/outlook-import' | '/tasks' | '/ideas' | '/calendar' | '/needs-review' | '/estimates' | '/classify' | '/settings';
}[] = [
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

export default function MoreScreen() {
  const router = useRouter();
  const db = useSQLiteContext();
  const c = useThemeColors();
  const styles = useMemo(() => createStyles(c), [c]);
  const [pendingCount, setPendingCount] = useState(0);
  const [unclassified, setUnclassified] = useState(0);

  useFocusEffect(
    useCallback(() => {
      listPendingCaptures(db).then((rows) => setPendingCount(rows.length));
      countUnclassifiedTasks(db).then(setUnclassified);
    }, [db])
  );

  return (
    <View style={styles.container}>
      {ITEMS.map((item) => (
        <Pressable key={item.route} style={styles.row} onPress={() => router.push(item.route)}>
          <Text style={styles.icon}>{item.icon}</Text>
          <Text style={styles.label}>
            {item.label}
            {item.route === '/needs-review' && pendingCount > 0 ? ` · ${pendingCount}` : ''}
            {item.route === '/classify' && unclassified > 0 ? ` · ${unclassified}` : ''}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}

function createStyles(c: ThemeColors) {
  return StyleSheet.create({
    container: { flex: 1, backgroundColor: c.background, paddingTop: 8 },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: 20,
      paddingVertical: 16,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: c.border,
      gap: 16,
    },
    icon: { fontSize: 20 },
    label: { fontSize: 16, fontWeight: '500', color: c.text },
  });
}
