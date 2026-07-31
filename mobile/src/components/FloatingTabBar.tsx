import React from 'react';
import { View, Text, StyleSheet, Platform } from 'react-native';
import { BottomTabBarProps } from '@react-navigation/bottom-tabs';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Animated, {
  useAnimatedStyle,
  withSpring,
  useSharedValue,
} from 'react-native-reanimated';
import { Icon } from './Icon';
import { PressScale } from './PressScale';
import { colors, radii, shadows, spacing, typography } from '../theme/tokens';
import { springSoft } from '../theme/motion';

type IonName = React.ComponentProps<typeof Icon>['name'];

const TAB_META: Record<string, { label: string; icon: IonName; iconActive: IonName }> = {
  ChatList: { label: 'Chats', icon: 'chatbubbles-outline', iconActive: 'chatbubbles' },
  Status: { label: 'Status', icon: 'ellipse-outline', iconActive: 'ellipse' },
  Calls: { label: 'Calls', icon: 'call-outline', iconActive: 'call' },
  Profile: { label: 'Settings', icon: 'settings-outline', iconActive: 'settings' },
};

function TabItem({
  focused,
  routeName,
  onPress,
  onLongPress,
}: {
  focused: boolean;
  routeName: string;
  onPress: () => void;
  onLongPress: () => void;
}) {
  const meta = TAB_META[routeName] || { label: routeName, icon: 'ellipse-outline' as const, iconActive: 'ellipse' as const };
  const lift = useSharedValue(focused ? 1 : 0);

  React.useEffect(() => {
    lift.value = withSpring(focused ? 1 : 0, springSoft);
  }, [focused]);

  const chipStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: -4 * lift.value }, { scale: 1 + 0.06 * lift.value }],
    backgroundColor: focused ? colors.primary : 'transparent',
    shadowOpacity: focused ? 0.2 : 0,
  }));

  return (
    <PressScale onPress={onPress} style={styles.item} hitSlop={4}>
      <Animated.View style={[styles.chip, chipStyle]}>
        <Icon
          name={focused ? meta.iconActive : meta.icon}
          size={22}
          color={focused ? colors.textInverse : colors.tabInactive}
        />
        <Text
          style={[
            styles.label,
            { color: focused ? colors.textInverse : colors.tabInactive },
          ]}
          numberOfLines={1}
        >
          {meta.label}
        </Text>
      </Animated.View>
    </PressScale>
  );
}

export const FloatingTabBar: React.FC<BottomTabBarProps> = ({
  state,
  navigation,
}) => {
  const insets = useSafeAreaInsets();
  const bottom = Math.max(insets.bottom, 10);

  return (
    <View pointerEvents="box-none" style={[styles.wrap, { paddingBottom: bottom }]}>
      <View style={[styles.bar, shadows.lift]}>
        {state.routes.map((route, index) => {
          const focused = state.index === index;

          const onPress = () => {
            const event = navigation.emit({
              type: 'tabPress',
              target: route.key,
              canPreventDefault: true,
            });
            if (!focused && !event.defaultPrevented) {
              navigation.navigate(route.name, route.params);
            }
          };

          const onLongPress = () => {
            navigation.emit({ type: 'tabLongPress', target: route.key });
          };

          return (
            <TabItem
              key={route.key}
              routeName={route.name}
              focused={focused}
              onPress={onPress}
              onLongPress={onLongPress}
            />
          );
        })}
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  wrap: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: spacing.lg,
    alignItems: 'center',
  },
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: colors.surface,
    borderRadius: radii.xl,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.sm,
    width: '100%',
    maxWidth: 420,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  item: {
    flex: 1,
    alignItems: 'center',
    minHeight: 48,
    justifyContent: 'center',
  },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: radii.full,
    ...Platform.select({
      ios: {
        shadowColor: colors.primaryDark,
        shadowOffset: { width: 0, height: 8 },
        shadowRadius: 12,
      },
      android: { elevation: 0 },
      default: {},
    }),
  },
  label: {
    ...typography.caption,
    fontSize: 12,
    fontWeight: '600',
  },
});

export default FloatingTabBar;
