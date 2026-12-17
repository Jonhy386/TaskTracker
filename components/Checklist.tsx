// Checklist inside a task: tick items, add new ones, remove with ✕.
// Saves straight away (no Edit mode needed).
import { useSQLiteContext } from 'expo-sqlite';
import { useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { parseChecklist, serializeChecklist } from '../lib/checklist';
import { hapticImpact } from '../lib/haptics';
import { updateTask } from '../lib/queries';
import { useThemeColors, type ThemeColors } from '../lib/theme';
import type { ChecklistItem, Task } from '../lib/types';

export function Checklist({ task, onChange }: { task: Task; onChange: () => void }) {
  const db = useSQLiteContext();
  const c = useThemeColors();
  const styles = useMemo(() => createStyles(c), [c]);
  const items = parseChecklist(task.checklist);
  const [draft, setDraft] = useState('');

  async function save(next: ChecklistItem[]) {
    await updateTask(db, task.id, { checklist: serializeChecklist(next) });
    onChange();
  }

  async function add() {
    const text = draft.trim();
    if (!text) return;
    setDraft('');
    await save([...items, { text, done: false }]);
  }

  const doneCount = items.filter((i) => i.done).length;

  return (
    <View style={styles.box}>
      <Text style={styles.title}>Checklist{items.length ? ` · ${doneCount}/${items.length}` : ''}</Text>
      {items.map((item, idx) => (
        <View key={idx} style={styles.row}>
          <Pressable
            style={styles.tick}
            hitSlop={6}
            onPress={() => {
              hapticImpact();
              save(items.map((x, i) => (i === idx ? { ...x, done: !x.done } : x)));
            }}
          >
            <View style={[styles.box16, item.done && styles.box16On]}>
              {item.done && <Text style={styles.check}>✓</Text>}
            </View>
            <Text style={[styles.text, item.done && styles.textDone]}>{item.text}</Text>
          </Pressable>
          <Pressable hitSlop={8} onPress={() => save(items.filter((_, i) => i !== idx))}>
            <Text style={styles.remove}>✕</Text>
          </Pressable>
        </View>
      ))}
      <TextInput
        style={styles.input}
        value={draft}
        onChangeText={setDraft}
        onSubmitEditing={add}
        blurOnSubmit={false}
        returnKeyType="done"
        placeholder="Add an item…"
        placeholderTextColor={c.textMuted}
      />
    </View>
  );
}

function createStyles(c: ThemeColors) {
  return StyleSheet.create({
    box: { backgroundColor: c.surface, borderRadius: 10, padding: 12, marginTop: 12, gap: 4 },
    title: { fontSize: 13, fontWeight: '600', color: c.textSecondary, marginBottom: 4 },
    row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    tick: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 6 },
    box16: {
      width: 18,
      height: 18,
      borderRadius: 4,
      borderWidth: 1.5,
      borderColor: c.textMuted,
      alignItems: 'center',
      justifyContent: 'center',
    },
    box16On: { backgroundColor: c.accent, borderColor: c.accent },
    check: { color: c.accentText, fontSize: 12, fontWeight: '700', lineHeight: 14 },
    text: { flex: 1, fontSize: 15, color: c.text },
    textDone: { color: c.textMuted, textDecorationLine: 'line-through' },
    remove: { color: c.textMuted, fontSize: 13, paddingHorizontal: 4 },
    input: {
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: c.border,
      marginTop: 4,
      paddingTop: 10,
      paddingVertical: 6,
      fontSize: 15,
      color: c.text,
    },
  });
}
