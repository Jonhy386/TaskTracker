// Checklist inside a task, stored as JSON in tasks.checklist.
import type { ChecklistItem, Task } from './types';

export function parseChecklist(raw: string | null | undefined): ChecklistItem[] {
  if (!raw) return [];
  try {
    const list = JSON.parse(raw);
    return Array.isArray(list)
      ? list
          .filter((i) => i && typeof i.text === 'string' && i.text.trim())
          .map((i) => ({ text: String(i.text), done: !!i.done }))
      : [];
  } catch {
    return [];
  }
}

export function serializeChecklist(items: ChecklistItem[]): string | null {
  const clean = items.filter((i) => i.text.trim()).map((i) => ({ text: i.text.trim(), done: !!i.done }));
  return clean.length ? JSON.stringify(clean) : null;
}

/** "2/5" for list rows, or '' when the task has no checklist. */
export function checklistProgress(task: Pick<Task, 'checklist'>): string {
  const items = parseChecklist(task.checklist);
  return items.length ? `${items.filter((i) => i.done).length}/${items.length}` : '';
}
