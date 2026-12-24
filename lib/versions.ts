// Versions for PERSONAL projects (Dec 2026): João plans development per version.
// A version = a name + one expected delivery date he sets himself. Its tasks
// carry no dates, estimates or hours here; a task belongs to a version
// (tasks.version_id) or to the backlog (null). project_versions is cloud-only
// like project_phases (localStorage cache on web); the connector adds the
// pending developments as tasks and João moves them between versions.
import { Platform } from 'react-native';
import { generateId } from './id';
import { supabase } from './supabase';
import type { Task } from './types';

export interface ProjectVersion {
  id: string;
  project_id: string;
  name: string;
  /** 'YYYY-MM-DD' expected delivery, set by João; null = not decided yet. */
  delivery_date: string | null;
  /** Who set the date: 'me' (João) or 'claude' (a prediction from the workload). */
  delivery_source: 'me' | 'claude';
  /** Active versions are the ones being worked on: they show on the kanban board. */
  active: boolean;
  sort: number;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

const CACHE_KEY = 'project_versions';
const COLUMNS = 'id, project_id, name, delivery_date, delivery_source, active, sort, created_by, created_at, updated_at';

function readCache(): ProjectVersion[] | null {
  if (Platform.OS !== 'web') return null;
  try {
    const raw = window.localStorage.getItem(CACHE_KEY);
    return raw ? (JSON.parse(raw) as ProjectVersion[]) : null;
  } catch {
    return null;
  }
}

function writeCache(list: ProjectVersion[]) {
  if (Platform.OS !== 'web') return;
  try {
    window.localStorage.setItem(CACHE_KEY, JSON.stringify(list));
  } catch {
    // ignore
  }
}

/** Earliest delivery first (no date last), then in the order they were made. */
export const sortVersions = (list: ProjectVersion[]) =>
  [...list].sort((a, b) => {
    if (!!a.delivery_date !== !!b.delivery_date) return a.delivery_date ? -1 : 1;
    return (a.delivery_date ?? '').localeCompare(b.delivery_date ?? '') || a.sort - b.sort || a.name.localeCompare(b.name);
  });

export async function loadVersions(userId: string): Promise<ProjectVersion[]> {
  const { data, error } = await supabase.from('project_versions').select(COLUMNS).eq('user_id', userId);
  if (error || !data) return readCache() ?? [];
  const list = sortVersions((data as ProjectVersion[]).map((v) => ({ ...v, active: !!v.active, delivery_source: v.delivery_source ?? 'me' })));
  writeCache(list);
  return list;
}

export async function createVersion(userId: string, fields: { project_id: string; name: string }): Promise<ProjectVersion> {
  const now = new Date().toISOString();
  const row: ProjectVersion = {
    id: generateId(),
    project_id: fields.project_id,
    name: fields.name.trim(),
    delivery_date: null,
    delivery_source: 'me',
    active: true,
    sort: Date.now() % 1_000_000_000,
    created_by: null,
    created_at: now,
    updated_at: now,
  };
  const { error } = await supabase.from('project_versions').insert({ user_id: userId, ...row });
  if (error) throw error;
  return row;
}

export async function updateVersion(
  userId: string,
  id: string,
  fields: Partial<Pick<ProjectVersion, 'name' | 'delivery_date' | 'delivery_source' | 'active'>>
): Promise<void> {
  const { error } = await supabase
    .from('project_versions')
    .update({ ...fields, updated_at: new Date().toISOString() })
    .eq('user_id', userId)
    .eq('id', id);
  if (error) throw error;
}

/** Next default name: "v1", "v2"... one past the highest number already used in the project. */
export function nextVersionName(existing: ProjectVersion[]): string {
  const nums = existing.map((v) => Number(/^v?(\d+)(?:\.\d+)*$/i.exec(v.name.trim())?.[1])).filter((n) => Number.isFinite(n));
  return `v${nums.length ? Math.max(...nums) + 1 : existing.length + 1}`;
}

/** Tasks that count in a version card: not cancelled, not someone else's reminder, not a meeting. */
export const isVersionTask = (t: Task) => t.status !== 'cancelled' && t.task_type !== 'meeting' && !t.assignee?.trim();

export function versionProgress(tasks: Task[]): { done: number; total: number } {
  const list = tasks.filter(isVersionTask);
  return { done: list.filter((t) => t.status === 'done').length, total: list.length };
}
