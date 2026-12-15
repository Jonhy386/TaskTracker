// One tap after a meeting: logs its time slot (and marks one-off meetings done).
import { useSQLiteContext } from 'expo-sqlite';
import { useEffect, useState } from 'react';
import { Pressable, Text } from 'react-native';
import { formatHours } from '../lib/format';
import { hapticSuccess } from '../lib/haptics';
import { meetingHours } from '../lib/meetings';
import { isMeetingLogged, logMeeting } from '../lib/queries';
import { useThemeColors } from '../lib/theme';
import type { Task } from '../lib/types';

export function MeetingLogButton({ task, date, onLogged }: { task: Task; date: string; onLogged?: () => void }) {
  const db = useSQLiteContext();
  const c = useThemeColors();
  const [logged, setLogged] = useState<boolean | null>(null);

  useEffect(() => {
    isMeetingLogged(db, task.id, date).then(setLogged);
  }, [db, task.id, date]);

  if (logged === null) return null;
  if (logged) return <Text style={{ color: c.textMuted, fontSize: 13 }}>✓ Logged</Text>;

  const hours = formatHours(meetingHours(task));
  return (
    <Pressable
      hitSlop={6}
      style={{ backgroundColor: c.accent, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 6 }}
      onPress={async () => {
        hapticSuccess();
        await logMeeting(db, task, date);
        setLogged(true);
        onLogged?.();
      }}
    >
      <Text style={{ color: c.accentText, fontWeight: '600', fontSize: 13 }}>
        {task.repeat_days ? `Log ${hours}` : `Done + log ${hours}`}
      </Text>
    </Pressable>
  );
}
