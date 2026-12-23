// Two-tap phase picker for managed projects: tap a phase, then (if it has
// sub-phases, e.g. one per site) tap the sub-phase. Recently used phases sit
// on top as one-tap shortcuts ("Status OF › Sinde"). Used on New task, the
// task screen and Project plans (quick add, To sort).
import { useMemo, useState } from 'react';
import { Platform, Pressable, ScrollView, Text, View } from 'react-native';
import type { ProjectPhase } from '../lib/projectPlan';
import { useThemeColors } from '../lib/theme';

const RECENT_KEY = 'phase_recent';

function readRecent(): string[] {
  if (Platform.OS !== 'web') return memoryRecent;
  try {
    return JSON.parse(window.localStorage.getItem(RECENT_KEY) ?? '[]') as string[];
  } catch {
    return [];
  }
}
let memoryRecent: string[] = [];
export function rememberPhase(id: string) {
  const list = [id, ...readRecent().filter((x) => x !== id)].slice(0, 6);
  memoryRecent = list;
  if (Platform.OS !== 'web') return;
  try {
    window.localStorage.setItem(RECENT_KEY, JSON.stringify(list));
  } catch {
    // ignore
  }
}

/** "Status OF › Sinde" for a phase (its parents first). */
export function phasePath(phases: ProjectPhase[], id: string | null | undefined): string {
  if (!id) return '';
  const byId = new Map(phases.map((p) => [p.id, p]));
  const names: string[] = [];
  let cur = byId.get(id);
  for (let i = 0; cur && i < 10; i++) {
    names.unshift(cur.name);
    cur = cur.parent_id ? byId.get(cur.parent_id) : undefined;
  }
  return names.join(' › ');
}

export function PhasePicker(props: {
  /** Phases of one project (any depth). */
  phases: ProjectPhase[];
  value: string | null | undefined;
  onPick: (id: string | null) => void;
  /** Show a "No phase" chip. */
  allowNone?: boolean;
}) {
  const c = useThemeColors();
  const { phases, value } = props;
  const byId = useMemo(() => new Map(phases.map((p) => [p.id, p])), [phases]);
  const childrenOf = (id: string | null) =>
    phases
      .filter((p) => (p.parent_id ?? null) === id && byId.has(p.id) && (!p.done || p.id === value))
      .sort((a, b) => a.target_date.localeCompare(b.target_date) || a.name.localeCompare(b.name));
  // Start where the current value sits, so its siblings show.
  const [level, setLevel] = useState<string | null>(() => (value ? byId.get(value)?.parent_id ?? null : null));
  const recent = readRecent().filter((id) => byId.has(id) && id !== value && !byId.get(id)!.done).slice(0, 4);
  const list = childrenOf(level);
  const parent = level ? byId.get(level) : undefined;

  function pick(id: string | null) {
    if (id) rememberPhase(id);
    props.onPick(id);
  }

  const chip = (on: boolean, strong = false) => ({
    borderWidth: 1,
    borderColor: on ? c.accent : c.border,
    backgroundColor: on ? c.accent : strong ? c.surfaceAlt : c.background,
    borderRadius: 16,
    paddingHorizontal: 12,
    paddingVertical: 10,
  });
  const chipText = (on: boolean) => ({ fontSize: 15, fontWeight: '500' as const, color: on ? c.accentText : c.text });

  return (
    <View style={{ gap: 8 }}>
      {recent.length > 0 && !level && (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
          {recent.map((id) => (
            <Pressable key={id} style={chip(false, true)} onPress={() => pick(id)}>
              <Text style={chipText(false)} numberOfLines={1}>
                ↺ {phasePath(phases, id)}
              </Text>
            </Pressable>
          ))}
        </ScrollView>
      )}
      {parent && (
        <Pressable hitSlop={6} onPress={() => setLevel(parent.parent_id ?? null)}>
          <Text style={{ fontSize: 14, fontWeight: '700', color: c.text }}>‹ {phasePath(phases, parent.id)}</Text>
        </Pressable>
      )}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
        {props.allowNone && !level && (
          <Pressable style={chip(!value)} onPress={() => pick(null)}>
            <Text style={chipText(!value)}>{!value ? '✓ ' : ''}No phase</Text>
          </Pressable>
        )}
        {parent && (
          <Pressable style={chip(value === parent.id)} onPress={() => pick(parent.id)}>
            <Text style={chipText(value === parent.id)}>{value === parent.id ? '✓ ' : ''}Whole phase</Text>
          </Pressable>
        )}
        {list.map((p) => {
          const hasKids = childrenOf(p.id).length > 0;
          const on = p.id === value;
          return (
            <Pressable key={p.id} style={chip(on)} onPress={() => (hasKids ? setLevel(p.id) : pick(p.id))}>
              <Text style={chipText(on)} numberOfLines={1}>
                {on ? '✓ ' : ''}
                {p.name}
                {hasKids ? ' ›' : ''}
              </Text>
            </Pressable>
          );
        })}
        {list.length === 0 && <Text style={{ fontSize: 13, color: c.textMuted }}>No phases yet.</Text>}
      </View>
    </View>
  );
}
