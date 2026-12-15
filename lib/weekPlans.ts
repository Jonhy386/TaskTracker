// Saved weekly plans (week_plans table) and the default rule order
// (user_settings.plan_rules). Cloud-only like work settings, with a
// localStorage cache on web so Today can show the plan offline.
import { Platform } from 'react-native';
import { DEFAULT_PLAN_RULES, type PlanDay, type PlanItem, type PlanMoves, type PlanRule } from './planner';
import { supabase } from './supabase';

export interface SavedWeekPlan {
  week_start: string;
  rules: PlanRule[];
  days: PlanDay[];
  overflow: PlanItem[];
  /** Meeting occurrences switched off ('taskId@YYYY-MM-DD'). */
  excluded?: string[];
  moves?: PlanMoves;
  updated_at: string;
}

const cacheKey = (weekStart: string) => `week_plan_${weekStart}`;

function readCache<T>(key: string): T | null {
  if (Platform.OS !== 'web') return null;
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function writeCache(key: string, value: unknown) {
  if (Platform.OS !== 'web') return;
  try {
    if (value == null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // ignore
  }
}

export function getCachedWeekPlan(weekStart: string): SavedWeekPlan | null {
  return readCache<SavedWeekPlan>(cacheKey(weekStart));
}

export async function loadWeekPlan(userId: string, weekStart: string): Promise<SavedWeekPlan | null> {
  const { data, error } = await supabase
    .from('week_plans')
    .select('week_start, rules, days, overflow, excluded, moves, updated_at')
    .eq('user_id', userId)
    .eq('week_start', weekStart)
    .maybeSingle();
  if (error) return getCachedWeekPlan(weekStart);
  writeCache(cacheKey(weekStart), data);
  return (data as SavedWeekPlan) ?? null;
}

export async function saveWeekPlan(
  userId: string,
  plan: { weekStart: string; rules: PlanRule[]; days: PlanDay[]; overflow: PlanItem[]; excluded: string[]; moves: PlanMoves }
): Promise<SavedWeekPlan> {
  const row: SavedWeekPlan = {
    week_start: plan.weekStart,
    rules: plan.rules,
    days: plan.days,
    overflow: plan.overflow,
    excluded: plan.excluded,
    moves: plan.moves,
    updated_at: new Date().toISOString(),
  };
  const { error } = await supabase.from('week_plans').upsert({ user_id: userId, ...row });
  if (error) throw error;
  writeCache(cacheKey(plan.weekStart), row);
  return row;
}

const VALID_RULES = new Set<string>(DEFAULT_PLAN_RULES);

function normalizeRules(rules: unknown): PlanRule[] {
  const list = Array.isArray(rules) ? rules.filter((r): r is PlanRule => VALID_RULES.has(r)) : [];
  // Keep any rule missing from the saved list, in default order, at the end.
  return [...list, ...DEFAULT_PLAN_RULES.filter((r) => !list.includes(r))];
}

export async function loadDefaultRules(userId: string): Promise<PlanRule[]> {
  const { data } = await supabase.from('user_settings').select('plan_rules').eq('user_id', userId).maybeSingle();
  const rules = normalizeRules(data?.plan_rules ?? readCache('plan_rules'));
  writeCache('plan_rules', rules);
  return rules;
}

export async function saveDefaultRules(userId: string, rules: PlanRule[]): Promise<void> {
  writeCache('plan_rules', rules);
  const { error } = await supabase
    .from('user_settings')
    .update({ plan_rules: rules, updated_at: new Date().toISOString() })
    .eq('user_id', userId);
  if (error) throw error;
}
