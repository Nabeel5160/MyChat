import React, { useEffect } from 'react';
import { View, Text, Image, StyleSheet } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';
import { APP_NAME, APP_TAGLINE } from '../theme/branding';
import { colors } from '../theme/tokens';

const logo = require('../../assets/images/icon.png');

type Props = {
  /** Compact spinner for in-screen loads */
  compact?: boolean;
  label?: string;
};

/** Branded boot / loading surface with soft pulse. */
export const BootLoader: React.FC<Props> = ({ compact, label }) => {
  const pulse = useSharedValue(0.92);

  useEffect(() => {
    pulse.value = withRepeat(
      withTiming(1.05, { duration: 1100, easing: Easing.inOut(Easing.sin) }),
      -1,
      true
    );
  }, [pulse]);

  const logoStyle = useAnimatedStyle(() => ({
    transform: [{ scale: pulse.value }],
  }));

  if (compact) {
    return (
      <View style={styles.compactWrap}>
        <Animated.View style={[styles.compactLogoWrap, logoStyle]}>
          <Image source={logo} style={styles.compactLogo} resizeMode="cover" />
        </Animated.View>
        {label ? <Text style={styles.compactLabel}>{label}</Text> : null}
      </View>
    );
  }

  return (
    <LinearGradient colors={['#E7F0EE', '#D4F5E8', '#0B6B5F']} style={styles.root}>
      <Animated.View style={[styles.logoWrap, logoStyle]}>
        <Image source={logo} style={styles.logo} resizeMode="cover" />
      </Animated.View>
      <Text style={styles.brand}>{APP_NAME}</Text>
      <Text style={styles.tagline}>{label || APP_TAGLINE}</Text>
      <View style={styles.barTrack}>
        <Animated.View style={[styles.barFill, logoStyle]} />
      </View>
    </LinearGradient>
  );
};

const styles = StyleSheet.create({
  root: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 32,
  },
  logoWrap: {
    width: 112,
    height: 112,
    borderRadius: 28,
    overflow: 'hidden',
    backgroundColor: colors.surface,
    shadowColor: '#0B6B5F',
    shadowOpacity: 0.25,
    shadowRadius: 20,
    shadowOffset: { width: 0, height: 10 },
    elevation: 8,
  },
  logo: { width: '100%', height: '100%' },
  brand: {
    marginTop: 28,
    fontSize: 36,
    fontWeight: '700',
    color: colors.textInverse,
    letterSpacing: 0.5,
  },
  tagline: {
    marginTop: 8,
    fontSize: 15,
    fontWeight: '500',
    color: 'rgba(255,255,255,0.88)',
    textAlign: 'center',
  },
  barTrack: {
    marginTop: 36,
    width: 120,
    height: 4,
    borderRadius: 2,
    backgroundColor: 'rgba(255,255,255,0.28)',
    overflow: 'hidden',
  },
  barFill: {
    width: '55%',
    height: '100%',
    borderRadius: 2,
    backgroundColor: '#fff',
  },
  compactWrap: { alignItems: 'center', justifyContent: 'center', paddingVertical: 28 },
  compactLogoWrap: {
    width: 48,
    height: 48,
    borderRadius: 14,
    overflow: 'hidden',
  },
  compactLogo: { width: '100%', height: '100%' },
  compactLabel: {
    marginTop: 12,
    fontSize: 13,
    fontWeight: '500',
    color: colors.textSecondary,
  },
});

export default BootLoader;
