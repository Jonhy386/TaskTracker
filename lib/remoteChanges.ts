// Tells screens when a sync pulled changes from the cloud (another device,
// Claude via the connector, the first sync after opening the app), so the
// screen on display can reload instead of showing stale data.
import { useFocusEffect } from 'expo-router';
import { useCallback, useRef } from 'react';

type Listener = () => void;
const listeners = new Set<Listener>();

export function notifyRemoteChange() {
  listeners.forEach((fn) => {
    try {
      fn();
    } catch (err) {
      console.warn('[sync] refresh listener failed', err);
    }
  });
}

/** Calls `onChange` whenever a sync brings in changes, while this screen is focused. */
export function useRemoteRefresh(onChange: () => void) {
  const ref = useRef(onChange);
  ref.current = onChange;
  useFocusEffect(
    useCallback(() => {
      const fn = () => ref.current();
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    }, [])
  );
}
