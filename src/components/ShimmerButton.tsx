/**
 * Primary action button with animated border shimmer.
 * Uses Pressable + Animated.View (not Animated TouchableOpacity) so border
 * animations do not conflict with native opacity on press.
 */
import React, {useEffect, useRef} from 'react';
import {
  Pressable,
  Animated,
  StyleSheet,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
// Theme import reserved for future theming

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
  const shimmer = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    const anim = Animated.loop(
      Animated.timing(shimmer, {
        toValue: 1,
        duration: 3000,
        useNativeDriver: true,
        isInteraction: false,
      }),
    );
    anim.start();
    return () => anim.stop();
  }, [shimmer]);

  // Native-driver-friendly: animate opacity of a shimmer overlay
  // instead of borderColor (which does not support native driver).
  const shimmerOpacity = shimmer.interpolate({
    inputRange: [0, 0.33, 0.66, 1],
    outputRange: [0.6, 1.0, 0.6, 0.6],
  });

  return (
    <Pressable onPress={onPress} disabled={disabled}>
      {({pressed}) => (
        <Animated.View
          style={[
            style,
            { opacity: pressed ? activeOpacity : 1 },
          ]}>
          <Animated.View
            style={[
              StyleSheet.absoluteFill,
              {
                borderWidth: (style as any)?.borderWidth ?? 1,
                borderColor: '#A855F7',
                borderRadius: (style as any)?.borderRadius ?? 16,
                opacity: shimmerOpacity,
              },
            ]}
            pointerEvents="none"
          />
          {children}
        </Animated.View>
      )}
    </Pressable>
  );
}
