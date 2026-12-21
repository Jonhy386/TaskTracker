import { Ionicons } from '@expo/vector-icons';
import { Tabs } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { DesktopBack } from '../../components/DesktopBack';
import { useThemeColors } from '../../lib/theme';
import { useIsDesktop } from '../../lib/useDesktop';

// 49 (React Navigation's default) clipped the labels on the iOS Home Screen
// PWA: web renders icon + label slightly taller than native.
const TAB_BAR_BASE_HEIGHT = 60;

export default function TabsLayout() {
  const c = useThemeColors();
  const insets = useSafeAreaInsets();
  // Desktop navigates with the sidebar instead.
  const isDesktop = useIsDesktop();
  return (
    <Tabs
      screenOptions={{
        headerStyle: { backgroundColor: c.background },
        headerTintColor: c.text,
        headerShadowVisible: false,
        ...(isDesktop ? { headerLeft: () => <DesktopBack /> } : {}),
        headerTitleStyle: { fontWeight: '700' },
        sceneStyle: { backgroundColor: c.background },
        tabBarStyle: isDesktop ? { display: 'none' } : {
          backgroundColor: c.background,
          borderTopColor: c.border,
          height: TAB_BAR_BASE_HEIGHT + insets.bottom,
          paddingBottom: insets.bottom,
        },
        tabBarActiveTintColor: c.text,
        tabBarInactiveTintColor: c.textMuted,
        // flexShrink 0: on web the label was squeezed to 11px and its bottom clipped.
        tabBarLabelStyle: { fontSize: 11, lineHeight: 14, flexShrink: 0 },
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: 'Today',
          tabBarIcon: ({ color, size }) => <Ionicons name="home-outline" size={size} color={color} />,
        }}
      />
      <Tabs.Screen
        name="plan-week"
        options={{
          title: 'Plan my week',
          tabBarLabel: 'Plan week',
          tabBarIcon: ({ color, size }) => <Ionicons name="calendar-outline" size={size} color={color} />,
        }}
      />
      <Tabs.Screen
        name="reports"
        options={{
          title: 'Time report',
          tabBarLabel: 'Time',
          tabBarIcon: ({ color, size }) => <Ionicons name="time-outline" size={size} color={color} />,
        }}
      />
      <Tabs.Screen
        name="dashboard"
        options={{
          title: 'Dashboard',
          tabBarIcon: ({ color, size }) => <Ionicons name="stats-chart-outline" size={size} color={color} />,
        }}
      />
      <Tabs.Screen
        name="more"
        options={{
          title: 'More',
          tabBarIcon: ({ color, size }) => (
            <Ionicons name="ellipsis-horizontal-circle-outline" size={size} color={color} />
          ),
        }}
      />
    </Tabs>
  );
}
