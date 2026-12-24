import { Stack, useRouter } from 'expo-router';
import { SQLiteProvider } from 'expo-sqlite';
import { StatusBar } from 'expo-status-bar';
import { Suspense, useEffect } from 'react';
import { type ReactNode } from 'react';
import { ActivityIndicator, Platform, View, useWindowDimensions } from 'react-native';
import { DesktopBack } from '../components/DesktopBack';
import { DesktopSidebar } from '../components/DesktopSidebar';
import { useAutoZoom, useIsDesktop } from '../lib/useDesktop';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import SignInScreen from '../components/SignInScreen';
import SyncManager from '../components/SyncManager';
import WebAlertHost from '../components/WebAlertHost';
import { checkCaptureIntent } from '../lib/captureIntent';
import { DATABASE_NAME, migrateDbIfNeeded } from '../lib/db';
import { useThemeColors } from '../lib/theme';
import { useSession } from '../lib/useSession';

// Desktop: these use the whole width; other stack screens (forms, settings)
// stay in a readable centered column.
const FULL_WIDTH = new Set(['(tabs)', 'plan-week', 'calendar', 'versions']);

export default function RootLayout() {
  const c = useThemeColors();
  const { session, loading } = useSession();
  const router = useRouter();
  const userId = session?.user.id;
  const isDesktop = useIsDesktop();
  useAutoZoom();

  // See lib/captureIntent.ts - an iOS Shortcut bound to the Action Button
  // can signal "open Quick Add and start recording" through the database
  // (webapp:// launches can't carry a URL path). Re-check on every
  // focus/visibilitychange too, since re-launching often just brings an
  // already-running instance back to the foreground instead of remounting.
  useEffect(() => {
    if (!userId || Platform.OS !== 'web') return;
    checkCaptureIntent(userId, router);
    const onFocus = () => checkCaptureIntent(userId, router);
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
    };
  }, [userId, router]);

  const spinner = (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: c.background }}>
      <ActivityIndicator />
    </View>
  );

  if (loading) {
    return spinner;
  }

  if (!session) {
    return (
      <GestureHandlerRootView style={{ flex: 1 }}>
        <DesktopFrame>
          <SignInScreen />
        </DesktopFrame>
        <WebAlertHost />
      </GestureHandlerRootView>
    );
  }

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
    <Suspense fallback={spinner}>
      <SQLiteProvider databaseName={DATABASE_NAME} onInit={migrateDbIfNeeded} useSuspense>
        <View style={{ flex: 1, flexDirection: 'row', backgroundColor: c.background }}>
        {isDesktop && <DesktopSidebar />}
        <View style={{ flex: 1 }}>
        <Stack
          // Desktop: screens outside the main tabs (settings, forms, reports)
          // sit in a readable centered column next to the sidebar.
          screenLayout={
            isDesktop
              ? ({ children, route }) =>
                  FULL_WIDTH.has(route.name) ? (
                    children
                  ) : (
                    <View style={{ flex: 1, backgroundColor: c.background, alignItems: 'center' }}>
                      <View style={{ flex: 1, width: '100%', maxWidth: 820 }}>{children}</View>
                    </View>
                  )
              : undefined
          }
          screenOptions={{
            headerBackTitle: 'Back',
            ...(isDesktop ? { headerLeft: () => <DesktopBack /> } : {}),
            headerStyle: { backgroundColor: c.background },
            headerTintColor: c.text,
            headerShadowVisible: false,
            contentStyle: { backgroundColor: c.background },
          }}
        >
          <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
          <Stack.Screen name="task/[id]" options={{ title: 'Task' }} />
          <Stack.Screen name="new-task" options={{ title: 'New task', presentation: 'modal' }} />
          <Stack.Screen
            name="capture"
            options={{ title: 'Quick add', presentation: 'modal' }}
          />
          <Stack.Screen name="needs-review" options={{ title: 'Needs review' }} />
          <Stack.Screen name="settings" options={{ title: 'Settings' }} />
          <Stack.Screen name="tasks" options={{ title: 'Tasks' }} />
          <Stack.Screen name="ideas" options={{ title: 'Ideas' }} />
          <Stack.Screen name="calendar" options={{ title: 'Calendar' }} />
          <Stack.Screen name="estimates" options={{ title: 'Estimates vs actual' }} />
          <Stack.Screen name="classify" options={{ title: 'Unclassified tasks' }} />
          <Stack.Screen name="friday-review" options={{ title: 'Friday review' }} />
          <Stack.Screen name="project-plans" options={{ title: 'Project plans' }} />
          <Stack.Screen name="versions" options={{ title: 'Versions' }} />
          <Stack.Screen name="gantt" options={{ title: 'Gantt projects' }} />
          <Stack.Screen name="project-board" options={{ title: 'Project board (new)' }} />
          <Stack.Screen name="clients" options={{ title: 'Client view' }} />
          <Stack.Screen name="outlook-import" options={{ title: 'Import from Outlook' }} />
          <Stack.Screen
            name="edit-session"
            options={{ title: 'Time entry', presentation: 'modal' }}
          />
          <Stack.Screen
            name="split-time"
            options={{ title: 'Split time', presentation: 'modal' }}
          />
        </Stack>
        </View>
        </View>
        <StatusBar style="auto" />
        <SyncManager userId={session.user.id} />
      </SQLiteProvider>
    </Suspense>
    <WebAlertHost />
    </GestureHandlerRootView>
  );
}

// On a wide screen (the installed desktop app), keep the phone-first layout in
// a centered column instead of stretching rows and the tab bar edge to edge.
const DESKTOP_BREAKPOINT = 820;
const DESKTOP_MAX_WIDTH = 760;

function DesktopFrame({ children }: { children: ReactNode }) {
  const c = useThemeColors();
  const { width } = useWindowDimensions();
  if (Platform.OS !== 'web' || width < DESKTOP_BREAKPOINT) return <>{children}</>;
  return (
    <View style={{ flex: 1, backgroundColor: c.surfaceAlt, alignItems: 'center' }}>
      <View
        style={{
          flex: 1,
          width: '100%',
          maxWidth: DESKTOP_MAX_WIDTH,
          backgroundColor: c.background,
          borderLeftWidth: 1,
          borderRightWidth: 1,
          borderColor: c.border,
        }}
      >
        {children}
      </View>
    </View>
  );
}
