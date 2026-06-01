/**
 * Primary action button with animated border shimmer.
 * Uses Pressable + Animated.View (not Animated TouchableOpacity) so border
 * animations do not conflict with native opacity on press.
 */
import React, {useEffect, useRef} from 'react';
import {
  Pressable,
  Animated,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import {T} from '../theme';

type ShimmerButtonProps = {
  onPress?: () => void;
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
  children: React.ReactNode;
  activeOpacity?: number;
};

export function ShimmerButton({
  onPress,
  disabled,
  style,
  children,
  activeOpacity = 0.85,
}: ShimmerButtonProps) {
  const borderShimmer = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    const anim = Animated.loop(
      Animated.timing(borderShimmer, {
        toValue: 1,
        duration: 3000,
        useNativeDriver: false,
      }),
    );
    anim.start();
    return () => anim.stop();
  }, [borderShimmer]);

  const buttonBorderColor = borderShimmer.interpolate({
    inputRange: [0, 0.33, 0.66, 1],
    outputRange: [T.purple, '#A855F7', '#6366F1', T.purple],
  });

  return (
    <Pressable onPress={onPress} disabled={disabled}>
      {({pressed}) => (
        <Animated.View
          style={[
            style,
            {
              borderColor: buttonBorderColor,
              opacity: pressed ? activeOpacity : 1,
            },
          ]}>
          {children}
        </Animated.View>
      )}
    </Pressable>
  );
}
