// Optional task category: tap a chip to pick it, tap it again to clear it,
// or "+ New" to add one to the category list. Wraps onto several lines on a narrow phone.
import { useSQLiteContext } from 'expo-sqlite';
import { useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { showAlert } from '../lib/alert';
import { addCategory, categoryRatio, describeRatio, listCategories, type AccuracyRow } from '../lib/categories';
import { useThemeColors, type ThemeColors } from '../lib/theme';

export function CategoryPicker({
  value,
  onChange,
  categories: given,
}: {
  value: string | null;
  onChange: (category: string | null) => void;
  /** Defaults to every known category. */
  categories?: string[];
}) {
  const db = useSQLiteContext();
  const c = useThemeColors();
  const styles = useMemo(() => createStyles(c), [c]);
  const [loaded, setLoaded] = useState<string[]>([]);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState('');

  useEffect(() => {
    if (!given) listCategories(db).then(setLoaded);
  }, [db, given]);

  const base = given ?? loaded;
  // Keep the current value visible even if it isn't in the list yet.
  const options = value && !base.some((x) => x.toLowerCase() === value.toLowerCase()) ? [...base, value] : base;
  const isOn = (x: string) => !!value && x.toLowerCase() === value.toLowerCase();

  // "+ New" adds the category to the shared list, then picks it.
  async function commitDraft() {
    const text = draft.trim();
    setAdding(false);
    setDraft('');
    if (!text) return;
    try {
      const cat = await addCategory(db, text);
      if (!given) setLoaded((l) => (l.includes(cat) ? l : [...l, cat]));
      onChange(cat);
    } catch (err) {
      showAlert('Could not add category', err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <View style={styles.wrap}>
      {options.map((x) => (
        <Pressable
          key={x}
          style={[styles.chip, isOn(x) && styles.chipOn]}
          onPress={() => onChange(isOn(x) ? null : x)}
          hitSlop={4}
        >
          <Text style={[styles.chipText, isOn(x) && styles.chipTextOn]}>{x}</Text>
        </Pressable>
      ))}
      {adding ? (
        <TextInput
          style={styles.input}
          value={draft}
          onChangeText={setDraft}
          placeholder="New category"
          placeholderTextColor={c.textMuted}
          autoFocus
          onSubmitEditing={commitDraft}
          onBlur={commitDraft}
          returnKeyType="done"
        />
      ) : (
        <Pressable style={[styles.chip, styles.chipNew]} onPress={() => setAdding(true)} hitSlop={4}>
          <Text style={styles.chipText}>+ New</Text>
        </Pressable>
      )}
    </View>
  );
}

/** "Configuration tasks take 40% longer than estimated (5 done)", once there is enough history. */
export function EstimateHint({ category }: { category: string | null }) {
  const db = useSQLiteContext();
  const c = useThemeColors();
  const [row, setRow] = useState<AccuracyRow | null>(null);
  useEffect(() => {
    let alive = true;
    if (!category) setRow(null);
    else categoryRatio(db, category).then((r) => alive && setRow(r));
    return () => {
      alive = false;
    };
  }, [db, category]);
  if (!row || !category) return null;
  const text = describeRatio(row.ratio);
  return (
    <Text style={{ fontSize: 12, lineHeight: 16, color: c.textSecondary, marginTop: 6 }}>
      {text === 'On target'
        ? `Your ${category} estimates are usually on target (${row.tasks} done).`
        : `${category} tasks usually ${text.toLowerCase().replace('takes', 'take')} than estimated (${row.tasks} done).`}
    </Text>
  );
}

function createStyles(c: ThemeColors) {
  return StyleSheet.create({
    wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    chip: {
      paddingHorizontal: 12,
      paddingVertical: 7,
      borderRadius: 16,
      borderWidth: 1,
      borderColor: c.border,
      backgroundColor: c.surface,
    },
    chipOn: { backgroundColor: c.accent, borderColor: c.accent },
    chipNew: { borderStyle: 'dashed', backgroundColor: 'transparent' },
    chipText: { fontSize: 13, lineHeight: 18, color: c.text },
    chipTextOn: { color: c.accentText, fontWeight: '600' },
    input: {
      minWidth: 140,
      flexGrow: 1,
      fontSize: 14,
      paddingHorizontal: 12,
      paddingVertical: 6,
      borderRadius: 16,
      borderWidth: 1,
      borderColor: c.border,
      color: c.text,
    },
  });
}
