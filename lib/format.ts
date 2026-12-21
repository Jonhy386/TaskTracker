// "1.5", "1,5" or "2h" -> 1.5 / 2. Empty -> null. Invalid -> undefined.
export function parseHours(text: string): number | null | undefined {
  const t = text.trim().toLowerCase().replace(',', '.').replace(/h$/, '').trim();
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) && n > 0 && n <= 1000 ? Math.round(n * 100) / 100 : undefined;
}

export function formatHours(hours: number): string {
  return `${Number.isInteger(hours) ? hours : hours.toFixed(hours * 10 % 1 === 0 ? 1 : 2)}h`;
}

export function formatDuration(totalSeconds: number): string {
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  const s = Math.floor(totalSeconds % 60);
  if (h > 0) {
    return `${h}h ${m}m`;
  }
  if (m > 0) {
    return `${m}m ${s}s`;
  }
  return `${s}s`;
}

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// One date style everywhere: "23 Dec" (the year only when it isn't this year).

/** 'YYYY-MM-DD' -> "23 Dec". */
export function shortDate(dateStr: string): string {
  const [, month, day] = dateStr.split('-');
  return `${Number(day)} ${MONTHS_SHORT[Number(month) - 1]}`;
}

/** 'YYYY-MM-DD' -> "23 Dec", or "23 Dec 2027" when it isn't this year. */
export function formatDateDMY(dateStr: string): string {
  const year = Number(dateStr.slice(0, 4));
  return year === new Date().getFullYear() ? shortDate(dateStr) : `${shortDate(dateStr)} ${year}`;
}

/** ISO time -> "23 Dec 14:05" (year added when it isn't this year). */
export function formatDateTimeDMY(isoDatetime: string): string {
  const date = new Date(isoDatetime);
  const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${formatDateDMY(key)} ${hours}:${minutes}`;
}

export function formatTimeOnly(isoDatetime: string): string {
  const date = new Date(isoDatetime);
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${hours}:${minutes}`;
}

export function formatDueDate(dueDate: string | null): string | null {
  if (!dueDate) return null;
  const [year, month, day] = dueDate.split('-').map(Number);
  const date = new Date(year, month - 1, day);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const diffDays = Math.round((date.getTime() - today.getTime()) / 86_400_000);
  if (diffDays === 0) return 'Today';
  if (diffDays === 1) return 'Tomorrow';
  if (diffDays === -1) return 'Yesterday';
  if (diffDays < 0) return `${formatDateDMY(dueDate)} (overdue)`;
  return formatDateDMY(dueDate);
}

export function todayDateString(): string {
  const d = new Date();
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}
