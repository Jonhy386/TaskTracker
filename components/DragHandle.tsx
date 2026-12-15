// A grip (≡) that starts a drag as soon as it's touched. Using a dedicated
// handle keeps normal scrolling of the list from starting drags by accident.
import { useRef } from 'react';
import { PanResponder, Platform, Text, View, type ViewStyle } from 'react-native';

export function DragHandle({
  onStart,
  onMove,
  onEnd,
  color,
}: {
  /** y (and x) in window coordinates */
  onStart: (y: number, x: number) => void;
  onMove: (y: number, x: number) => void;
  /** dropped = false when the gesture was interrupted */
  onEnd: (dropped: boolean) => void;
  color: string;
}) {
  const cb = useRef({ onStart, onMove, onEnd });
  cb.current = { onStart, onMove, onEnd };

  const pan = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onStartShouldSetPanResponderCapture: () => true,
      onMoveShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponderCapture: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: (e) => cb.current.onStart(e.nativeEvent.pageY, e.nativeEvent.pageX),
      onPanResponderMove: (e) => cb.current.onMove(e.nativeEvent.pageY, e.nativeEvent.pageX),
      onPanResponderRelease: () => cb.current.onEnd(true),
      onPanResponderTerminate: () => cb.current.onEnd(false),
    })
  ).current;

  const webStyle = (Platform.OS === 'web' ? { touchAction: 'none', cursor: 'grab', userSelect: 'none' } : {}) as ViewStyle;

  return (
    <View
      {...pan.panHandlers}
      accessibilityLabel="Drag to move"
      style={[{ paddingHorizontal: 10, paddingVertical: 10, marginLeft: -4, marginRight: -6 }, webStyle]}
    >
      <Text style={{ color, fontSize: 18, lineHeight: 18 }}>≡</Text>
    </View>
  );
}
