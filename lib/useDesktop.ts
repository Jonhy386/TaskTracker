import { useEffect } from 'react';
import { Platform, useWindowDimensions } from 'react-native';

// Wide browser window (the installed desktop app): sidebar navigation,
// side-by-side panes, no floating buttons. Phones and narrow windows keep
// the mobile layout unchanged.
export const DESKTOP_BREAKPOINT = 1000;

export function useIsDesktop(): boolean {
  const { width } = useWindowDimensions();
  return Platform.OS === 'web' && width >= DESKTOP_BREAKPOINT;
}

// Big monitors (e.g. 27" 1440p at 100% Windows scaling): the UI is sized in
// fixed pixels, so it looks tiny. Above REFERENCE_WIDTH the whole page is
// zoomed so it keeps the proportions of a ~1700px-wide window. Capped so
// ultra-wide screens don't get a giant UI. Ctrl +/- still works on top:
// browser zoom shrinks innerWidth, and this recomputes.
const REFERENCE_WIDTH = 1700;
const MAX_ZOOM = 1.6;

export function getAutoZoom(): number {
  if (Platform.OS !== 'web' || typeof window === 'undefined') return 1;
  return Math.min(MAX_ZOOM, Math.max(1, window.innerWidth / REFERENCE_WIDTH));
}

export function useAutoZoom() {
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const apply = () => {
      const zoom = getAutoZoom();
      document.documentElement.style.zoom = zoom === 1 ? '' : String(Math.round(zoom * 100) / 100);
    };
    apply();
    window.addEventListener('resize', apply);
    return () => window.removeEventListener('resize', apply);
  }, []);
}
