// Work calendar: which days count as work days, and how many work hours a
// week has. Only work projects are planned against this; personal ones aren't.

export interface WorkSettings {
  hoursPerDay: number;
  /** ISO weekdays, 1 = Monday ... 7 = Sunday */
  workDays: number[];
  /** Extra days off (vacation etc.), 'YYYY-MM-DD'. Holidays are automatic. */
  daysOff: string[];
  /** 'HH:MM' the work day starts. */
  dayStart: string;
  /** Lunch break 'HH:MM'; both null = no break. */
  lunchStart: string | null;
  lunchEnd: string | null;
  /** Minutes kept free each work day for unplanned work. The auto planner
   * won't fill them; planning by hand still can. 0 = no buffer. */
  bufferMinutes: number;
}

export const DEFAULT_WORK_SETTINGS: WorkSettings = {
  hoursPerDay: 7.5,
  workDays: [1, 2, 3, 4, 5],
  daysOff: [],
  dayStart: '09:00',
  lunchStart: '12:30',
  lunchEnd: '13:30',
  bufferMinutes: 30,
};

const pad = (n: number) => String(n).padStart(2, '0');

export function toDateKey(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function fromDateKey(key: string): Date {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d);
}

export function addDays(d: Date, days: number): Date {
  const next = new Date(d);
  next.setDate(next.getDate() + days);
  return next;
}

// Anonymous Gregorian algorithm (Meeus/Jones/Butcher).
function easterSunday(year: number): Date {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(year, month - 1, day);
}

const holidayCache = new Map<number, Map<string, string>>();

/** Portuguese national holidays plus São João (Porto's municipal holiday). */
export function holidaysForYear(year: number): Map<string, string> {
  const cached = holidayCache.get(year);
  if (cached) return cached;
  const easter = easterSunday(year);
  const list: [Date, string][] = [
    [new Date(year, 0, 1), "New Year's Day"],
    [addDays(easter, -2), 'Good Friday'],
    [easter, 'Easter'],
    [new Date(year, 3, 25), 'Freedom Day'],
    [new Date(year, 4, 1), 'Labour Day'],
    [addDays(easter, 60), 'Corpus Christi'],
    [new Date(year, 5, 10), 'Portugal Day'],
    [new Date(year, 5, 24), 'São João (Porto)'],
    [new Date(year, 7, 15), 'Assumption'],
    [new Date(year, 9, 5), 'Republic Day'],
    [new Date(year, 10, 1), "All Saints' Day"],
    [new Date(year, 11, 1), 'Restoration of Independence'],
    [new Date(year, 11, 8), 'Immaculate Conception'],
    [new Date(year, 11, 25), 'Christmas'],
  ];
  const map = new Map(list.map(([d, name]) => [toDateKey(d), name]));
  holidayCache.set(year, map);
  return map;
}

export function holidayName(date: Date): string | undefined {
  return holidaysForYear(date.getFullYear()).get(toDateKey(date));
}

/** True if `date` is a work day: a work weekday, not a holiday, not a day off. */
export function isWorkDay(settings: WorkSettings, date: Date): boolean {
  const isoDay = date.getDay() === 0 ? 7 : date.getDay();
  return settings.workDays.includes(isoDay) && !holidayName(date) && !settings.daysOff.includes(toDateKey(date));
}

/**
 * The week to plan: this week on Monday to Friday, the next one once Friday is
 * over (Saturday and Sunday).
 */
export function planningWeek(now: Date = new Date()): Date {
  const d = now.getDay();
  return addDays(startOfWeek(now), d === 6 || d === 0 ? 7 : 0);
}

/** Monday 00:00 of the week containing `date`. */
export function startOfWeek(date: Date): Date {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const isoDay = d.getDay() === 0 ? 7 : d.getDay();
  return addDays(d, 1 - isoDay);
}

export interface WorkDay {
  date: string;
  hours: number;
  /** Why it isn't a work day: weekend/non-work day, holiday name, or 'Day off'. */
  reason?: string;
}

export function workWeek(settings: WorkSettings, anyDayInWeek: Date): { days: WorkDay[]; totalHours: number } {
  const monday = startOfWeek(anyDayInWeek);
  const daysOff = new Set(settings.daysOff);
  const days: WorkDay[] = [];
  for (let i = 0; i < 7; i++) {
    const d = addDays(monday, i);
    const key = toDateKey(d);
    const isoDay = i + 1;
    let reason: string | undefined;
    if (!settings.workDays.includes(isoDay)) reason = 'Not a work day';
    else if (holidayName(d)) reason = holidayName(d);
    else if (daysOff.has(key)) reason = 'Day off';
    days.push({ date: key, hours: reason ? 0 : settings.hoursPerDay, reason });
  }
  return { days, totalHours: days.reduce((s, d) => s + d.hours, 0) };
}
