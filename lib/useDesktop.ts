import { Platform, useWindowDimensions } from 'react-native';

// Wide browser window (the installed desktop app): sidebar navigation,
// side-by-side panes, no floating buttons. Phones and narrow windows keep
// the mobile layout unchanged.
export const DESKTOP_BREAKPOINT = 1000;

export function useIsDesktop(): boolean {
  const { width } = useWindowDimensions();
  return Platform.OS === 'web' && width >= DESKTOP_BREAKPOINT;
}
