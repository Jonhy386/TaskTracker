// The paused-timer stack: what you were doing before the current timer.
// Top entry resumes automatically when the running timer stops.
import { useSQLiteContext } from 'expo-sqlite';
import { Pressable, Text, View } from 'react-native';
import { formatTimeOnly } from '../lib/format';
import { dropPaused, resumePaused, stopAllTimers, type PausedTimer } from '../lib/queries';
import { useThemeColors } from '../lib/theme';

export function PausedTimers({
  paused,
  hasRunning,
  onChange,
  compact = false,
}: {
  paused: PausedTimer[];
  /** Something is running now: the top entry is "next" (resumes on Stop). */
  hasRunning: boolean;
  onChange: () => void;
  compact?: boolean;
}) {
  const db = useSQLiteContext();
  const c = useThemeColors();
  if (paused.length === 0) return null;
  const size = compact ? 12 : 13;

  return (
    <View style={{ gap: compact ? 2 : 4 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center' }}>
        <Text style={{ flex: 1, fontSize: 11, fontWeight: '700', color: c.textMuted, textTransform: 'uppercase', letterSpacing: 0.4 }}>
          ⏸ Paused
        </Text>
        <Pressable
          hitSlop={6}
          onPress={async () => {
            await stopAllTimers(db);
            onChange();
          }}
        >
          <Text style={{ fontSize: 11, color: c.link }}>{hasRunning ? 'Stop all' : 'Clear'}</Text>
        </Pressable>
      </View>
      {paused.map((p, i) => (
        <View key={p.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: compact ? 3 : 5 }}>
          <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: p.color }} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={{ fontSize: size, color: c.text, fontWeight: '500' }} numberOfLines={1}>
              {p.label}
            </Text>
            <Text style={{ fontSize: 11, color: c.textMuted }} numberOfLines={1}>
              {i === 0 && hasRunning ? 'resumes when you stop · ' : ''}since {p.end_time ? formatTimeOnly(p.end_time) : ''}
            </Text>
          </View>
          <Pressable
            hitSlop={6}
            onPress={async () => {
              await resumePaused(db, p.id);
              onChange();
            }}
            style={{ borderWidth: 1, borderColor: c.border, borderRadius: 12, paddingHorizontal: 9, paddingVertical: 3 }}
          >
            <Text style={{ fontSize: 11, color: c.text }}>▶ Resume</Text>
          </Pressable>
          <Pressable
            hitSlop={6}
            accessibilityLabel="Remove from paused"
            onPress={async () => {
              await dropPaused(db, p.id);
              onChange();
            }}
          >
            <Text style={{ fontSize: 13, color: c.textMuted }}>✕</Text>
          </Pressable>
        </View>
      ))}
    </View>
  );
}
