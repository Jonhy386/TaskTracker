// "Who does it?": me (default) or someone else by name. Someone else's tasks
// are reminders only (see components/OthersTasks.tsx). Names used before
// come back as one-tap chips.
import { useSQLiteContext } from 'expo-sqlite';
import { useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useThemeColors, type ThemeColors } from '../lib/theme';

export function WhoPicker({ value, onChange }: { value: string; onChange: (name: string) => void }) {
  const db = useSQLiteContext();
  const c = useThemeColors();
  const styles = useMemo(() => createStyles(c), [c]);
  const [names, setNames] = useState<string[]>([]);
  const [typing, setTyping] = useState(false);

  useEffect(() => {
    db.getAllAsync<{ assignee: string }>(
      `SELECT assignee FROM tasks WHERE assignee IS NOT NULL AND TRIM(assignee) != ''
       GROUP BY LOWER(TRIM(assignee)) ORDER BY MAX(updated_at) DESC LIMIT 6`
    )
      .then((rows) => setNames(rows.map((r) => r.assignee.trim())))
      .catch(() => {});
  }, [db]);

  const v = value.trim();
  const known = names.some((n) => n.toLowerCase() === v.toLowerCase());
  const showInput = typing || (!!v && !known);

  return (
    <View style={{ gap: 8 }}>
      <View style={styles.row}>
        <Pressable
          style={[styles.chip, !v && !typing && styles.chipOn]}
          onPress={() => {
            setTyping(false);
            onChange('');
          }}
        >
          <Text style={[styles.chipText, !v && !typing && styles.chipTextOn]}>🙋 Me</Text>
        </Pressable>
        {names.map((n) => {
          const on = n.toLowerCase() === v.toLowerCase() && !typing;
          return (
            <Pressable
              key={n}
              style={[styles.chip, on && styles.chipOn]}
              onPress={() => {
                setTyping(false);
                onChange(n);
              }}
            >
              <Text style={[styles.chipText, on && styles.chipTextOn]}>👤 {n}</Text>
            </Pressable>
          );
        })}
        <Pressable
          style={[styles.chip, showInput && styles.chipOn]}
          onPress={() => {
            setTyping(true);
            if (known) onChange('');
          }}
        >
          <Text style={[styles.chipText, showInput && styles.chipTextOn]}>👤 ＋</Text>
        </Pressable>
      </View>
      {showInput && (
        <TextInput
          style={styles.input}
          value={value}
          onChangeText={onChange}
          placeholder="Name"
          placeholderTextColor={c.textMuted}
          autoFocus={typing}
        />
      )}
    </View>
  );
}

function createStyles(c: ThemeColors) {
  return StyleSheet.create({
    row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    chip: {
      paddingHorizontal: 12,
      paddingVertical: 7,
      borderRadius: 16,
      borderWidth: 1,
      borderColor: c.border,
      backgroundColor: c.surface,
    },
    chipOn: { backgroundColor: c.accent, borderColor: c.accent },
    chipText: { fontSize: 13, color: c.text },
    chipTextOn: { color: c.accentText, fontWeight: '600' },
    input: {
      borderWidth: 1,
      borderColor: c.border,
      borderRadius: 8,
      padding: 10,
      fontSize: 15,
      color: c.text,
      backgroundColor: c.surface,
    },
  });
}
