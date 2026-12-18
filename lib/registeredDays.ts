// Days already copied to the company time system (registered_days table).
// Cloud-only like week plans, with a localStorage cache on web so the marks
// still show offline. The app is the source of truth for time; this only
// records which days have been registered over there.
import { Platform } from 'react-native';
import { supabase } from './supabase';

const CACHE_KEY = 'registered_days';

/** How far back "still to register in the company system" looks (days). */
export const REGISTRATION_LOOKBACK_DAYS = 28;

function readCache(): string[] {
  if (Platform.OS !== 'web') return [];
  try {
    const raw = window.localStorage.getItem(CACHE_KEY);
    return raw ? (JSON.parse(raw) as string[]) : [];
  } catch {
    return [];
  }
}

function writeCache(days: Iterable<string>) {
  if (Platform.OS !== 'web') return;
  try {
    window.localStorage.setItem(CACHE_KEY, JSON.stringify([...days].sort()));
  } catch {
    // ignore
  }
}

export function getCachedRegisteredDays(): Set<string> {
  return new Set(readCache());
}

/** Registered days ('YYYY-MM-DD') from `from` on (all if omitted). */
export async function loadRegisteredDays(userId: string | undefined, from?: string): Promise<Set<string>> {
  if (!userId) return getCachedRegisteredDays();
  let query = supabase.from('registered_days').select('day').eq('user_id', userId);
  if (from) query = query.gte('day', from);
  const { data, error } = await query;
  if (error || !data) return getCachedRegisteredDays();
  const days = new Set((data as { day: string }[]).map((r) => r.day));
  // Keep cached days older than `from` (not fetched this time).
  writeCache([...readCache().filter((d) => from && d < from), ...days]);
  return days;
}

export async function setDayRegistered(userId: string, day: string, registered: boolean): Promise<void> {
  const { error } = registered
    ? await supabase.from('registered_days').upsert({ user_id: userId, day, registered_at: new Date().toISOString() })
    : await supabase.from('registered_days').delete().eq('user_id', userId).eq('day', day);
  if (error) throw error;
  const cached = new Set(readCache());
  if (registered) cached.add(day);
  else cached.delete(day);
  writeCache(cached);
}

/**
 * Days still to register: before today, with work time logged, and not marked
 * as registered. Oldest first. Today is left out (the day isn't over yet).
 */
export function pendingRegistration(
  workSecondsByDay: Record<string, number>,
  registered: Set<string>,
  todayKey: string
): string[] {
  return Object.entries(workSecondsByDay)
    .filter(([day, seconds]) => day < todayKey && seconds > 0 && !registered.has(day))
    .map(([day]) => day)
    .sort();
}
