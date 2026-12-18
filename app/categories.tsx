// Categories: the list tasks pick their category from. Add, rename or remove
// one here; renaming or removing also updates every task that uses it
// (removed = those tasks become unclassified). Same as the connector's
// add_category / rename_category / remove_category.
import { useFocusEffect, useRouter } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { showAlert } from '../lib/alert';
import {
  addCategory,
  countTasksByCategory,
  countUnclassifiedTasks,
  listCategories,
  removeCategory,
  renameCategory,
  sameCategory,
} from '../lib/categories';
import { useRemoteRefresh } from '../lib/remoteChanges';
import { useThemeColors, type ThemeColors } from '../lib/theme';

export default function CategoriesScreen() {
  const db = useSQLiteContext();
  const router = useRouter();
  const c = useThemeColors();
  const styles = useMemo(() => createStyles(c), [c]);
  const [list, setList] = useState<string[]>([]);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [unclassified, setUnclassified] = useState(0);
  const [editing, setEditing] = useState<string | null>(null);
  const [editText, setEditText] = useState('');
  const [newText, setNewText] = useState('');
  const [busy, setBusy] = useState(false);

  const reload = useCallback(async () => {
    const [cats, byCat, n] = await Promise.all([listCategories(db), countTasksByCategory(db), countUnclassifiedTasks(db)]);
    setList(cats);
    setCounts(byCat);
    setUnclassified(n);
  }, [db]);

  useRemoteRefresh(reload);
  useFocusEffect(
    useCallback(() => {
      reload();
    }, [reload])
  );

  async function run(fn: () => Promise<unknown>) {
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      showAlert('Could not save', err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
      reload();
    }
  }

  const countOf = (name: string) => counts[name.trim().toLowerCase()] ?? 0;

  function saveRename(from: string) {
    const to = editText.trim();
    setEditing(null);
    if (!to || to === from) return;
    const merging = list.some((x) => sameCategory(x, to) && !sameCategory(x, from));
    const doIt = () => run(() => renameCategory(db, from, to));
    if (merging) {
      showAlert(`Merge into "${to}"?`, `"${to}" already exists. The ${countOf(from)} task(s) in "${from}" move to it.`, [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Merge', onPress: doIt },
      ]);
    } else doIt();
  }

  function confirmRemove(name: string) {
    const n = countOf(name);
    showAlert(`Remove "${name}"?`, n ? `Its ${n} task(s) become unclassified.` : 'No tasks use it.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Remove', style: 'destructive', onPress: () => run(() => removeCategory(db, name)) },
    ]);
  }

  function add() {
    const text = newText.trim();
    setNewText('');
    if (text) run(() => addCategory(db, text));
  }

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      <Text style={styles.intro}>
        Tasks pick their category from this list. Renaming one renames it on all its tasks; renaming it to an existing
        name merges the two.
      </Text>
      {list.map((name) => (
        <View key={name} style={styles.row}>
          {editing === name ? (
            <TextInput
              style={styles.input}
              value={editText}
              onChangeText={setEditText}
              autoFocus
              onSubmitEditing={() => saveRename(name)}
              onBlur={() => saveRename(name)}
              returnKeyType="done"
            />
          ) : (
            <Pressable
              style={{ flex: 1 }}
              disabled={busy}
              onPress={() => {
                setEditing(name);
                setEditText(name);
              }}
            >
              <Text style={styles.name}>{name}</Text>
              <Text style={styles.meta}>{countOf(name) === 1 ? '1 task' : `${countOf(name)} tasks`}</Text>
            </Pressable>
          )}
          {editing !== name && (
            <>
              <Pressable
                hitSlop={8}
                disabled={busy}
                onPress={() => {
                  setEditing(name);
                  setEditText(name);
                }}
              >
                <Text style={styles.link}>Rename</Text>
              </Pressable>
              <Pressable hitSlop={8} disabled={busy} onPress={() => confirmRemove(name)}>
                <Text style={[styles.link, { color: c.danger }]}>Remove</Text>
              </Pressable>
            </>
          )}
        </View>
      ))}
      <View style={[styles.row, { borderBottomWidth: 0 }]}>
        <TextInput
          style={styles.input}
          value={newText}
          onChangeText={setNewText}
          placeholder="New category"
          placeholderTextColor={c.textMuted}
          onSubmitEditing={add}
          returnKeyType="done"
        />
        <Pressable style={styles.addBtn} onPress={add} disabled={busy || !newText.trim()}>
          <Text style={styles.addText}>Add</Text>
        </Pressable>
      </View>
      {unclassified > 0 && (
        <Pressable onPress={() => router.push('/classify')} hitSlop={6}>
          <Text style={[styles.link, { marginTop: 16 }]}>🏷️ {unclassified} unclassified task(s) →</Text>
        </Pressable>
      )}
    </ScrollView>
  );
}

function createStyles(c: ThemeColors) {
  return StyleSheet.create({
    container: { flex: 1, backgroundColor: c.background },
    content: { padding: 16, paddingBottom: 48, width: '100%', maxWidth: 720, alignSelf: 'center' },
    intro: { fontSize: 13, color: c.textSecondary, marginBottom: 8, lineHeight: 18 },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 16,
      paddingVertical: 12,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: c.border,
    },
    name: { fontSize: 15, fontWeight: '500', color: c.text },
    meta: { fontSize: 12, color: c.textMuted, marginTop: 2 },
    link: { fontSize: 13, color: c.link, fontWeight: '500' },
    input: {
      flex: 1,
      fontSize: 15,
      paddingHorizontal: 10,
      paddingVertical: 7,
      borderRadius: 8,
      borderWidth: 1,
      borderColor: c.border,
      color: c.text,
    },
    addBtn: { backgroundColor: c.accent, borderRadius: 8, paddingHorizontal: 14, paddingVertical: 8 },
    addText: { color: c.accentText, fontWeight: '700', fontSize: 13 },
  });
}
