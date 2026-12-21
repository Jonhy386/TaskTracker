import { usePathname, useRouter } from 'expo-router';
import { Pressable, StyleSheet, Text } from 'react-native';
import { useThemeColors } from '../lib/theme';

export function DesktopBack() {
  const router = useRouter();
  const c = useThemeColors();
  const pathname = usePathname();
  if (pathname === '/' && !router.canGoBack()) return null; // Today: nowhere to go
  return (
    <Pressable accessibilityLabel="Back" hitSlop={8} onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))} style={styles.btn}>
      <Text style={[styles.text, { color: c.text }]}>&lt; Back</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({ btn: { paddingHorizontal: 16, paddingVertical: 6 }, text: { fontSize: 16, fontWeight: '600' } });
