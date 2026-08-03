import React, { useEffect, useState } from 'react';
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
import { getRTCView } from '../services/webrtc';
import {
  startOutgoingRingback,
  stopOutgoingRingback,
  stopAllCallSounds,
} from '../services/callRingtone';
import { PressScale } from '../components/PressScale';
import { Icon } from '../components/Icon';

const { width } = Dimensions.get('window');

const PulseRing: React.FC<{ delay: number; size: number; active: boolean }> = ({
  delay,
  size,
  active,
}) => {
  const progress = useSharedValue(0);
  useEffect(() => {
    if (!active) {
      progress.value = 0;
      return;
    }
    progress.value = withDelay(
      delay,
      withRepeat(
        withTiming(1, { duration: 2000, easing: Easing.out(Easing.cubic) }),
        -1,
        false
      )
    );
  }, [active, delay, progress]);

  const style = useAnimatedStyle(() => ({
    opacity: active ? 0.4 * (1 - progress.value) : 0,
    transform: [{ scale: 0.75 + progress.value * 0.5 }],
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

const CtrlBtn: React.FC<{
  label: string;
  icon: React.ComponentProps<typeof Icon>['name'];
  onPress: () => void;
  danger?: boolean;
  active?: boolean;
}> = ({ label, icon, onPress, danger, active }) => (
  <View style={styles.ctrlCol}>
    <PressScale
      style={[
        styles.ctrlBtn,
        danger && styles.ctrlDanger,
        active && !danger && styles.ctrlActive,
      ]}
      onPress={onPress}
    >
      <Icon name={icon} size={22} color="#fff" />
    </PressScale>
    <Text style={styles.ctrlLabel}>{label}</Text>
  </View>
);

const ActiveCallScreen: React.FC = () => {
  const {
    call,
    phase,
    muted,
    cameraOff,
    speakerOn,
    localStream,
    remoteStream,
    error,
    end,
    cancel,
    toggleMute,
    toggleCamera,
    toggleSpeaker,
    flipCamera,
    isCaller,
  } = useCallStore();
  const [elapsed, setElapsed] = useState(0);
  const [dots, setDots] = useState('');
  /** Caller-only: after brief dialing, show Ringing while ringback plays. */
  const [outgoingRinging, setOutgoingRinging] = useState(false);
  /** Video-only clone for PiP — avoids binding mic track to RTCView. */
  const [localVideoOnlyUrl, setLocalVideoOnlyUrl] = useState<string | null>(null);
  const RTCView = getRTCView();
  const isVideo = call?.type === 'Video';
  const peerName =
    call?.peer?.fullName || call?.caller?.fullName || call?.callee?.fullName || 'Call';
  const initial = (peerName.trim().charAt(0) || '?').toUpperCase();
  const pulsing = phase === 'outgoing' || phase === 'connecting';

  useEffect(() => {
    activateKeepAwakeAsync('active-call').catch(() => {});
    return () => {
      stopAllCallSounds();
      try {
        deactivateKeepAwake('active-call');
      } catch {}
    };
  }, []);

  // Outgoing: Calling → Ringing (~1s) while waiting for peer to answer
  useEffect(() => {
    if (phase === 'outgoing' && isCaller) {
      setOutgoingRinging(false);
      startOutgoingRingback();
      const t = setTimeout(() => setOutgoingRinging(true), 1000);
      return () => {
        clearTimeout(t);
        stopOutgoingRingback();
        setOutgoingRinging(false);
      };
    }
    setOutgoingRinging(false);
    stopOutgoingRingback();
    return undefined;
  }, [phase, isCaller]);

  useEffect(() => {
    if (phase === 'active' || phase === 'connecting') {
      // Hard-stop ringback/ringtone/vibration before media — prevents dual noise
      stopAllCallSounds();
    }
  }, [phase]);

  useEffect(() => {
    if (phase !== 'active') {
      setElapsed(0);
      return;
    }
    const t = setInterval(() => setElapsed((s) => s + 1), 1000);
    return () => clearInterval(t);
  }, [phase]);

  useEffect(() => {
    if (!(phase === 'outgoing' || phase === 'connecting')) {
      setDots('');
      return;
    }
    const t = setInterval(() => {
      setDots((d) => (d.length >= 3 ? '' : `${d}.`));
    }, 450);
    return () => clearInterval(t);
  }, [phase]);

  // Local PiP: video tracks only (no mic) so preview cannot feed acoustic loop.
  useEffect(() => {
    if (!isVideo || !localStream || cameraOff) {
      setLocalVideoOnlyUrl(null);
      return;
    }
    let clone: any = null;
    try {
      const videoTracks = localStream.getVideoTracks?.() || [];
      if (!videoTracks.length) {
        setLocalVideoOnlyUrl(null);
        return;
      }
      // Prefer native MediaStream constructor from the track's stream when available.
      const MS = (localStream as any).constructor;
      if (typeof MS === 'function') {
        clone = new MS(videoTracks);
      } else if (typeof (global as any).MediaStream === 'function') {
        clone = new (global as any).MediaStream(videoTracks);
      }
      if (clone?.toURL) {
        setLocalVideoOnlyUrl(clone.toURL());
      } else {
        // Fallback: full local stream URL if clone unavailable
        setLocalVideoOnlyUrl(localStream.toURL?.() ?? null);
      }
    } catch {
      setLocalVideoOnlyUrl(localStream.toURL?.() ?? null);
    }
    return () => {
      // Do not stop tracks — they belong to localStream for WebRTC.
      setLocalVideoOnlyUrl(null);
    };
  }, [isVideo, localStream, cameraOff]);

  const mm = String(Math.floor(elapsed / 60)).padStart(2, '0');
  const ss = String(elapsed % 60).padStart(2, '0');

  const statusLabel =
    phase === 'outgoing'
      ? outgoingRinging
        ? `Ringing${dots}`
        : `Calling${dots}`
      : phase === 'connecting'
        ? `Connecting${dots}`
        : phase === 'active'
          ? `${mm}:${ss}`
          : phase === 'ended'
            ? 'Call ended'
            : String(phase);

  const kindLabel = isVideo ? 'Video call' : 'Voice call';

  const hangUp = () => {
    stopAllCallSounds();
    if (phase === 'outgoing' && isCaller) cancel();
    else end();
  };

  const showRemoteVideo = !!(isVideo && RTCView && remoteStream);

  // Never bind localStream to fullscreen — remote is edge-to-edge; local is PiP only.
  useEffect(() => {
    if (!isVideo) return;
    console.log(
      `[CALL-PROCESS] video_bind remoteId=${remoteStream?.id || 'none'} localId=${localStream?.id || 'none'} remoteKinds=${
        remoteStream?.getTracks?.()?.map((t: any) => t.kind)?.join(',') || ''
      } localKinds=${localStream?.getTracks?.()?.map((t: any) => t.kind)?.join(',') || ''}`
    );
  }, [isVideo, remoteStream, localStream]);

  return (
    <View style={styles.root}>
      {showRemoteVideo ? (
        <RTCView
          streamURL={remoteStream.toURL()}
          style={styles.remoteVideo}
          objectFit="cover"
          zOrder={0}
        />
      ) : (
        <LinearGradient colors={['#052E29', '#0B6B5F', '#083D36']} style={StyleSheet.absoluteFill} />
      )}

      {!showRemoteVideo ? (
        <View style={styles.hero}>
          <View style={styles.kindPill}>
            <Icon name={isVideo ? 'videocam' : 'call'} size={14} color="#D4F5E8" />
            <Text style={styles.kindText}>{kindLabel}</Text>
          </View>

          <View style={styles.pulseWrap}>
            <PulseRing delay={0} size={210} active={pulsing} />
            <PulseRing delay={650} size={210} active={pulsing} />
            <PulseRing delay={1300} size={210} active={pulsing} />
            <View style={styles.avatar}>
              <Text style={styles.avatarText}>{initial}</Text>
            </View>
          </View>

          <Text style={styles.name} numberOfLines={2}>
            {peerName}
          </Text>
          <Text style={[styles.status, pulsing && styles.statusPulse]}>{statusLabel}</Text>
        </View>
      ) : (
        <View style={styles.videoTop}>
          <Text style={styles.nameLight}>{peerName}</Text>
          <Text style={styles.statusLight}>{statusLabel}</Text>
        </View>
      )}

      {error ? (
        <View style={styles.errorBanner}>
          <Text style={styles.errorText}>{error}</Text>
        </View>
      ) : null}

      {isVideo && RTCView && localVideoOnlyUrl && !cameraOff ? (
        <View style={styles.localWrap}>
          <RTCView
            streamURL={localVideoOnlyUrl}
            style={styles.localVideo}
            objectFit="cover"
            mirror
            zOrder={1}
          />
        </View>
      ) : null}

      <View style={styles.controls}>
        <CtrlBtn
          label={muted ? 'Unmute' : 'Mute'}
          icon={muted ? 'mic-off' : 'mic'}
          onPress={toggleMute}
          active={muted}
        />
        <CtrlBtn
          label={speakerOn ? 'Speaker' : 'Earpiece'}
          icon={speakerOn ? 'volume-high' : 'volume-low'}
          onPress={toggleSpeaker}
          active={speakerOn}
        />
        {isVideo ? (
          <>
            <CtrlBtn
              label={cameraOff ? 'Cam on' : 'Cam off'}
              icon={cameraOff ? 'videocam-off' : 'videocam'}
              onPress={toggleCamera}
              active={cameraOff}
            />
            <CtrlBtn label="Flip" icon="camera-reverse" onPress={() => void flipCamera()} />
          </>
        ) : null}
        <CtrlBtn label="End" icon="call" onPress={hangUp} danger />
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#052E29' },
  remoteVideo: { ...StyleSheet.absoluteFillObject },
  hero: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
    paddingBottom: 40,
  },
  kindPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: 'rgba(255,255,255,0.12)',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
    marginBottom: 28,
  },
  kindText: {
    color: '#D4F5E8',
    fontSize: 13,
    fontFamily: 'PlusJakartaSans_600SemiBold',
  },
  pulseWrap: {
    width: 210,
    height: 210,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 24,
  },
  pulse: {
    position: 'absolute',
    borderWidth: 2,
    borderColor: 'rgba(212,245,232,0.5)',
  },
  avatar: {
    width: 120,
    height: 120,
    borderRadius: 60,
    backgroundColor: 'rgba(8,82,72,0.95)',
    borderWidth: 3,
    borderColor: 'rgba(212,245,232,0.35)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarText: {
    color: '#fff',
    fontSize: 48,
    fontFamily: 'PlusJakartaSans_700Bold',
  },
  name: {
    color: '#fff',
    fontSize: Math.min(30, width * 0.075),
    fontFamily: 'PlusJakartaSans_700Bold',
    textAlign: 'center',
  },
  status: {
    marginTop: 10,
    color: 'rgba(232,245,233,0.92)',
    fontSize: 18,
    fontFamily: 'PlusJakartaSans_500Medium',
    letterSpacing: 0.4,
  },
  statusPulse: { color: '#A8F0D0' },
  errorBanner: {
    position: 'absolute',
    top: 56,
    left: 16,
    right: 16,
    backgroundColor: 'rgba(183,28,28,0.92)',
    padding: 12,
    borderRadius: 12,
    zIndex: 5,
  },
  errorText: {
    color: '#fff',
    fontSize: 13,
    textAlign: 'center',
    fontFamily: 'PlusJakartaSans_500Medium',
  },
  videoTop: { position: 'absolute', top: 56, left: 20, right: 140, zIndex: 2 },
  nameLight: {
    color: '#fff',
    fontSize: 22,
    fontFamily: 'PlusJakartaSans_700Bold',
    textShadowColor: 'rgba(0,0,0,0.45)',
    textShadowRadius: 8,
  },
  statusLight: {
    color: '#e0f2f1',
    marginTop: 4,
    fontSize: 15,
    fontFamily: 'PlusJakartaSans_500Medium',
  },
  localWrap: {
    position: 'absolute',
    top: 52,
    right: 16,
    width: 108,
    height: 152,
    borderRadius: 16,
    overflow: 'hidden',
    borderWidth: 2,
    borderColor: 'rgba(255,255,255,0.25)',
    backgroundColor: '#000',
    zIndex: 3,
  },
  localVideo: { flex: 1 },
  controls: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: 18,
    paddingHorizontal: 20,
    paddingBottom: 44,
    paddingTop: 12,
    backgroundColor: 'rgba(5,46,41,0.55)',
  },
  ctrlCol: { alignItems: 'center', width: 72, gap: 8 },
  ctrlBtn: {
    width: 58,
    height: 58,
    borderRadius: 29,
    backgroundColor: 'rgba(255,255,255,0.16)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  ctrlActive: { backgroundColor: 'rgba(255,255,255,0.32)' },
  ctrlDanger: {
    backgroundColor: '#C94B4B',
    transform: [{ rotate: '135deg' }],
  },
  ctrlLabel: {
    color: 'rgba(255,255,255,0.9)',
    fontSize: 12,
    fontFamily: 'PlusJakartaSans_600SemiBold',
    textAlign: 'center',
  },
});

export default ActiveCallScreen;
