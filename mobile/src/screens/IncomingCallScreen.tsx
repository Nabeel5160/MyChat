import React, { useEffect } from 'react';
import { View, Text, StyleSheet, Dimensions } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { useCallStore } from '../store/callStore';
import { startIncomingRingtone, stopIncomingRingtone } from '../services/callRingtone';
import { PressScale } from '../components/PressScale';
import { Icon } from '../components/Icon';

const { width } = Dimensions.get('window');

const PulseRing: React.FC<{ delay: number; size: number }> = ({ delay, size }) => {
  const progress = useSharedValue(0);
  useEffect(() => {
    progress.value = withDelay(
      delay,
      withRepeat(
        withTiming(1, { duration: 2200, easing: Easing.out(Easing.cubic) }),
        -1,
        false
      )
    );
  }, [delay, progress]);

  const style = useAnimatedStyle(() => ({
    opacity: 0.45 * (1 - progress.value),
    transform: [{ scale: 0.72 + progress.value * 0.55 }],
  }));

  return (
    <Animated.View
      pointerEvents="none"
      style={[
        styles.pulse,
        { width: size, height: size, borderRadius: size / 2 },
        style,
      ]}
    />
  );
};

const IncomingCallScreen: React.FC = () => {
  const { call, accept, reject } = useCallStore();
  const name = call?.peer?.fullName || call?.caller?.fullName || 'Incoming call';
  const isVideo = call?.type === 'Video';
  const kind = isVideo ? 'Video call' : 'Voice call';
  const initial = (name.trim().charAt(0) || '?').toUpperCase();

  useEffect(() => {
    activateKeepAwakeAsync('incoming-call').catch(() => {});
    startIncomingRingtone();
    return () => {
      stopIncomingRingtone();
      try {
        deactivateKeepAwake('incoming-call');
      } catch {}
    };
  }, []);

  const onAccept = () => {
    stopIncomingRingtone();
    void accept();
  };
  const onReject = () => {
    stopIncomingRingtone();
    void reject();
  };

  return (
    <LinearGradient colors={['#06352F', '#0B6B5F', '#0E4A42']} style={styles.root}>
      <View style={styles.top}>
        <View style={styles.badge}>
          <Icon name={isVideo ? 'videocam' : 'call'} size={14} color="#D4F5E8" />
          <Text style={styles.badgeText}>{kind}</Text>
        </View>
        <Text style={styles.hint}>Ringing…</Text>
      </View>

      <View style={styles.hero}>
        <View style={styles.pulseWrap}>
          <PulseRing delay={0} size={220} />
          <PulseRing delay={700} size={220} />
          <PulseRing delay={1400} size={220} />
          <View style={styles.avatar}>
            <Text style={styles.avatarText}>{initial}</Text>
          </View>
        </View>
        <Text style={styles.name} numberOfLines={2}>
          {name}
        </Text>
        <Text style={styles.sub}>is calling you</Text>
      </View>

      <View style={styles.actions}>
        <View style={styles.actionCol}>
          <PressScale style={[styles.roundBtn, styles.decline]} onPress={onReject}>
            <Icon name="call" size={28} color="#fff" />
          </PressScale>
          <Text style={styles.actionLabel}>Decline</Text>
        </View>
        <View style={styles.actionCol}>
          <PressScale style={[styles.roundBtn, styles.accept]} onPress={onAccept}>
            <Icon name="call" size={28} color="#fff" />
          </PressScale>
          <Text style={styles.actionLabel}>Accept</Text>
        </View>
      </View>
    </LinearGradient>
  );
};

const styles = StyleSheet.create({
  root: { flex: 1, paddingHorizontal: 28, paddingTop: 64, paddingBottom: 48 },
  top: { alignItems: 'center', gap: 10 },
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: 'rgba(255,255,255,0.12)',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
  },
  badgeText: {
    color: '#D4F5E8',
    fontSize: 13,
    fontFamily: 'PlusJakartaSans_600SemiBold',
    letterSpacing: 0.3,
  },
  hint: {
    color: 'rgba(232,245,233,0.85)',
    fontSize: 15,
    fontFamily: 'PlusJakartaSans_500Medium',
  },
  hero: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  pulseWrap: {
    width: 220,
    height: 220,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 28,
  },
  pulse: {
    position: 'absolute',
    borderWidth: 2,
    borderColor: 'rgba(212,245,232,0.55)',
  },
  avatar: {
    width: 128,
    height: 128,
    borderRadius: 64,
    backgroundColor: 'rgba(8,82,72,0.95)',
    borderWidth: 3,
    borderColor: 'rgba(212,245,232,0.35)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarText: {
    color: '#fff',
    fontSize: 52,
    fontFamily: 'PlusJakartaSans_700Bold',
  },
  name: {
    color: '#fff',
    fontSize: Math.min(32, width * 0.08),
    fontFamily: 'PlusJakartaSans_700Bold',
    textAlign: 'center',
    paddingHorizontal: 12,
  },
  sub: {
    marginTop: 10,
    color: 'rgba(232,245,233,0.9)',
    fontSize: 17,
    fontFamily: 'PlusJakartaSans_500Medium',
  },
  actions: {
    flexDirection: 'row',
    justifyContent: 'space-around',
    paddingHorizontal: 24,
    marginBottom: 12,
  },
  actionCol: { alignItems: 'center', gap: 12 },
  roundBtn: {
    width: 72,
    height: 72,
    borderRadius: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  decline: {
    backgroundColor: '#C94B4B',
    transform: [{ rotate: '135deg' }],
  },
  accept: { backgroundColor: '#1FA97A' },
  actionLabel: {
    color: 'rgba(255,255,255,0.92)',
    fontSize: 14,
    fontFamily: 'PlusJakartaSans_600SemiBold',
  },
});

export default IncomingCallScreen;
