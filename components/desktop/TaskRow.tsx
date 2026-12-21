// One compact task line for the desktop screens: tick to finish, click to
// open, ▶ to time it. Actions are always visible (no swipe on desktop).
import { useMemo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { formatDuration, formatHours } from '../../lib/format';
import { formatMeetingTime, isRepeatingTask } from '../../lib/meetings';
import { shortDue } from '../../lib/taskActions';
import { useThemeColors, type ThemeColors } from '../../lib/theme';
import type { Project, Task, TimeSession } from '../../lib/types';
import { toDateKey } from '../../lib/workCalendar';
import { ElapsedTime } from '../ElapsedTime';
import { currentEstimate } from '../../lib/estimate';

export function TaskRow({
  task,
  project,
  running,
  selected,
  due,
  showProject = true,
  compact = false,
  right,
  occurrenceDone = false,
  onSelect,
  onToggleTimer,
  onComplete,
}: {
  task: Task;
  project?: Project;
  running: TimeSession | null;
  selected?: boolean;
  /** Due date to show (already resolved for repeating tasks). */
  due?: string | null;
  showProject?: boolean;
  /** Narrow window: drop the project and time columns. */
  compact?: boolean;
  /** Extra content on the right (e.g. planned hours). */
  right?: React.ReactNode;
  /** Repeating task: the occurrence this row stands for is already ticked done. */
  occurrenceDone?: boolean;
  onSelect: () => void;
  onToggleTimer?: () => void;
  onComplete?: () => void;
}) {
  const c = useThemeColors();
  const s = useMemo(() => createStyles(c), [c]);
  const finished = task.status === 'done' || task.status === 'cancelled' || occurrenceDone;
  const isRunning = running?.task_id === task.id;
  const today = toDateKey(new Date());
  const overdue = !finished && !!due && due < today;
  const meeting = task.task_type === 'meeting';

  return (
    <Pressable
      onPress={onSelect}
      style={(state) => [
        s.row,
        (state as { hovered?: boolean }).hovered && s.rowHover,
        selected && s.rowSelected,
      ]}
    >
      {onComplete && !finished && !meeting ? (
        <Pressable hitSlop={6} onPress={onComplete} style={(st) => [s.check, (st as { hovered?: boolean }).hovered && s.checkHover]}>
          <Text style={s.checkMark}>✓</Text>
        </Pressable>
      ) : (
        <View style={[s.check, s.checkStatic, finished && s.checkDone]}>
          <Text style={[s.checkMark, finished && { opacity: 1, color: c.accentText }]}>{meeting ? '🗓' : finished ? '✓' : ''}</Text>
        </View>
      )}
      <View style={[s.dot, { backgroundColor: project?.color ?? '#999' }]} />
      <Text style={[s.title, finished && s.titleDone]} numberOfLines={1}>
        {task.blocked && !finished ? '🔒 ' : ''}
        {isRepeatingTask(task) ? '🔁 ' : ''}
        {task.title}
        {task.created_by === 'claude' ? '  🤖' : ''}
      </Text>
      {showProject && !compact && (
        <Text style={s.project} numberOfLines={1}>
          {project?.name ?? ''}
        </Text>
      )}
      <Text style={[s.meta, s.dueCol, overdue && s.overdue]} numberOfLines={1}>
        {meeting ? formatMeetingTime(task) : shortDue(due ?? null)}
      </Text>
      {!compact && <Text style={[s.meta, s.timeCol]} numberOfLines={1}>
        {meeting
          ? ''
          : currentEstimate(task) != null
            ? `${task.total_time_seconds > 0 ? formatDuration(task.total_time_seconds) : '0m'} / ${formatHours(currentEstimate(task)!)}`
            : task.total_time_seconds > 0
              ? formatDuration(task.total_time_seconds)
              : ''}
      </Text>}
      {right}
      {onToggleTimer && !finished && !meeting ? (
        <Pressable
          hitSlop={6}
          onPress={onToggleTimer}
          style={(st) => [s.play, isRunning && s.playOn, (st as { hovered?: boolean }).hovered && !isRunning && s.playHover]}
        >
          {isRunning && running ? (
            <ElapsedTime startTime={running.start_time} style={s.playOnText} />
          ) : (
            <Text style={s.playText}>▶</Text>
          )}
        </Pressable>
      ) : (
        <View style={s.playSpacer} />
      )}
    </Pressable>
  );
}

function createStyles(c: ThemeColors) {
  return StyleSheet.create({
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      paddingHorizontal: 10,
      paddingVertical: 8,
      borderRadius: 8,
      borderWidth: 1,
      borderColor: 'transparent',
    },
    rowHover: { backgroundColor: c.surface },
    rowSelected: { backgroundColor: c.surfaceAlt, borderColor: c.border },
    check: {
      width: 18,
      height: 18,
      borderRadius: 9,
      borderWidth: 1.5,
      borderColor: c.textMuted,
      alignItems: 'center',
      justifyContent: 'center',
    },
    checkHover: { borderColor: c.text, backgroundColor: c.surfaceAlt },
    checkStatic: { borderColor: 'transparent' },
    checkDone: { backgroundColor: c.textMuted, borderColor: c.textMuted },
    checkMark: { fontSize: 10, lineHeight: 12, color: c.text, opacity: 0.35 },
    dot: { width: 8, height: 8, borderRadius: 4 },
    title: { flex: 1, minWidth: 0, fontSize: 14, color: c.text, fontWeight: '500' },
    titleDone: { textDecorationLine: 'line-through', color: c.textMuted },
    project: { width: 120, fontSize: 12, color: c.textSecondary },
    meta: { fontSize: 12, color: c.textSecondary, textAlign: 'right' },
    dueCol: { width: 78 },
    timeCol: { width: 82 },
    overdue: { color: c.danger, fontWeight: '600' },
    play: {
      width: 64,
      height: 26,
      borderRadius: 13,
      alignItems: 'center',
      justifyContent: 'center',
      borderWidth: 1,
      borderColor: c.border,
    },
    playHover: { borderColor: c.text, backgroundColor: c.surfaceAlt },
    playOn: { backgroundColor: '#E11D48', borderColor: '#E11D48' },
    playText: { fontSize: 11, color: c.textSecondary },
    playOnText: { fontSize: 12, fontWeight: '700', color: '#fff' },
    playSpacer: { width: 64 },
  });
}
