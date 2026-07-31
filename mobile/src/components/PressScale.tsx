import React from 'react';
import { Pressable, StyleProp, ViewStyle } from 'react-native';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from 'react-native-reanimated';
import { springSnappy } from '../theme/motion';

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

type Props = {
  children: React.ReactNode;
  onPress?: () => void;
  onLongPress?: () => void;
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
  hitSlop?: number;
};

/** Pressable with a subtle 3D scale spring. */
export const PressScale: React.FC<Props> = ({
  children,
  onPress,
  onLongPress,
  disabled,
  style,
  hitSlop = 8,
}) => {
  const scale = useSharedValue(1);
  const animStyle = useAnimatedStyle(() => ({
    transform: [{ scale: scale.value }],
  }));

  return (
    <AnimatedPressable
      hitSlop={hitSlop}
      disabled={disabled}
      onPress={onPress}
      onLongPress={onLongPress}
      delayLongPress={350}
      onPressIn={() => {
        scale.value = withSpring(0.92, springSnappy);
      }}
      onPressOut={() => {
        scale.value = withSpring(1, springSnappy);
      }}
      style={[animStyle, style]}
    >
      {children}
    </AnimatedPressable>
  );
};

export default PressScale;
