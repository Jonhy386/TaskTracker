import { useFocusEffect, useRouter } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { countUnclassifiedTasks } from '../../lib/categories';
import { listPendingCaptures } from '../../lib/queries';
import { ALERT_ITEMS, MORE_GROUPS, SETTINGS_ITEM, type MoreItem } from '../../lib/moreMenu';
import { useThemeColors, type ThemeColors } from '../../lib/theme';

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

  const counts = { pending: pendingCount, unclassified };
  const alerts = ALERT_ITEMS.filter((a) => counts[a.key] > 0);

  const row = (item: MoreItem, count?: number) => (
    <Pressable
      key={item.route}
      style={[styles.row, count ? styles.rowAlert : null]}
      onPress={() => router.push(item.route)}
    >
      <Text style={styles.icon}>{item.icon}</Text>
      <Text style={[styles.label, count ? styles.labelAlert : null]}>{item.label}</Text>
      {count ? <Text style={styles.badge}>{count}</Text> : null}
    </Pressable>
  );

  return (
    <ScrollView style={styles.container}>
      {MORE_GROUPS.map((g) => (
        <View key={g.title}>
          <Text style={styles.group}>{g.title}</Text>
          {g.items.map((i) => row(i))}
        </View>
      ))}
      {alerts.length > 0 && (
        <View>
          <Text style={[styles.group, styles.groupAlert]}>To do</Text>
          {alerts.map((a) => row(a.item, counts[a.key]))}
        </View>
      )}
      <Text style={styles.group}>App</Text>
      {row(SETTINGS_ITEM)}
      <View style={{ height: 24 }} />
    </ScrollView>
  );
}

function createStyles(c: ThemeColors) {
  return StyleSheet.create({
    container: { flex: 1, backgroundColor: c.background },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: 20,
      paddingVertical: 12,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: c.border,
      gap: 16,
    },
    icon: { fontSize: 20 },
    label: { flex: 1, fontSize: 16, fontWeight: '500', color: c.text },
    group: {
      fontSize: 12,
      fontWeight: '600',
      color: c.textMuted,
      textTransform: 'uppercase',
      letterSpacing: 0.5,
      paddingHorizontal: 20,
      marginTop: 16,
      marginBottom: 4,
    },
    groupAlert: { color: c.danger },
    rowAlert: { backgroundColor: c.warningBg },
    labelAlert: { color: c.warning, fontWeight: '700' },
    badge: {
      fontSize: 13,
      fontWeight: '700',
      color: '#fff',
      backgroundColor: c.danger,
      borderRadius: 11,
      paddingHorizontal: 8,
      paddingVertical: 2,
      overflow: 'hidden',
    },
  });
}
