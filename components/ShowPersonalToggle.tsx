// "Show personal (3)" / "Hide personal": personal tasks are hidden on work
// screens by default; this brings them in on purpose. Renders nothing when
// there's nothing personal to show and they're hidden.
import { Pressable, Text } from 'react-native';
import { useThemeColors } from '../lib/theme';

export function ShowPersonalToggle({
  shown,
  hiddenCount,
  onToggle,
  style,
}: {
  shown: boolean;
  /** How many personal items are hidden right now (only used while hidden). */
  hiddenCount?: number;
  onToggle: () => void;
  style?: object;
}) {
  const c = useThemeColors();
  if (!shown && hiddenCount === 0) return null;
  return (
    <Pressable onPress={onToggle} hitSlop={8} style={style}>
      <Text style={{ fontSize: 13, color: c.link }}>
        {shown ? 'Hide personal' : `Show personal${hiddenCount ? ` (${hiddenCount})` : ''}`}
      </Text>
    </Pressable>
  );
}
