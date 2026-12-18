// Work capacity settings, stored in Supabase (user_settings) so phone and PC
// agree. Cached in localStorage on web so the screen has values offline.
import { Platform } from 'react-native';
import { supabase } from './supabase';
import { DEFAULT_WORK_SETTINGS, type WorkSettings } from './workCalendar';

const CACHE_KEY = 'work_settings';

function readCache(): WorkSettings | null {
  if (Platform.OS !== 'web') return null;
  try {
    const raw = window.localStorage.getItem(CACHE_KEY);
    return raw ? { ...DEFAULT_WORK_SETTINGS, ...JSON.parse(raw) } : null;
  } catch {
    return null;
  }
}

function writeCache(settings: WorkSettings) {
  if (Platform.OS !== 'web') return;
  try {
    window.localStorage.setItem(CACHE_KEY, JSON.stringify(settings));
  } catch {
    // ignore (private mode / quota)
  }
}

export function getCachedWorkSettings(): WorkSettings {
  return readCache() ?? DEFAULT_WORK_SETTINGS;
}

export async function loadWorkSettings(userId: string): Promise<WorkSettings> {
  const { data, error } = await supabase
    .from('user_settings')
    .select('work_hours_per_day, work_days, days_off, day_start, lunch_start, lunch_end, daily_buffer_minutes')
    .eq('user_id', userId)
    .maybeSingle();
  if (error || !data) return getCachedWorkSettings();
  const settings: WorkSettings = {
    hoursPerDay: Number(data.work_hours_per_day),
    workDays: (data.work_days as number[]) ?? DEFAULT_WORK_SETTINGS.workDays,
    daysOff: ((data.days_off as string[]) ?? []).slice().sort(),
    dayStart: (data.day_start as string) ?? DEFAULT_WORK_SETTINGS.dayStart,
    lunchStart: (data.lunch_start as string | null) ?? null,
    lunchEnd: (data.lunch_end as string | null) ?? null,
    bufferMinutes:
      data.daily_buffer_minutes == null ? DEFAULT_WORK_SETTINGS.bufferMinutes : Number(data.daily_buffer_minutes),
  };
  writeCache(settings);
  return settings;
}

export async function saveWorkSettings(userId: string, settings: WorkSettings): Promise<void> {
  writeCache(settings);
  const { error } = await supabase.from('user_settings').upsert({
    user_id: userId,
    work_hours_per_day: settings.hoursPerDay,
    work_days: settings.workDays,
    days_off: settings.daysOff,
    day_start: settings.dayStart,
    lunch_start: settings.lunchStart,
    lunch_end: settings.lunchEnd,
    daily_buffer_minutes: settings.bufferMinutes,
    updated_at: new Date().toISOString(),
  });
  if (error) throw error;
}
