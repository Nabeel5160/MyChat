/**
 * WebRTC wrapper. Requires EAS Dev Client — not Expo Go.
 * Never auto-loads native WebRTC in Expo Go (that crashes the app).
 */
import { PermissionsAndroid, Platform } from 'react-native';
import { isExpoGo } from './expoGo';
import { callProcessLog, callErrorLog } from '../crypto/callProcessLog';
import { stopAllCallSounds } from './callRingtone';
import { APP_NAME } from '../theme/branding';

export { isExpoGo };

let webrtc: any = null;
let loadAttempted = false;
let loadError: string | null = null;

export type IceServer = { urls: string | string[]; username?: string; credential?: string };

function loadNative(): boolean {
  if (isExpoGo()) {
    loadError =
      'Calls require a development build. Expo Go cannot run WebRTC. Use: npm run build:dev:android';
    return false;
  }
  if (loadAttempted) return !!(webrtc && webrtc.RTCPeerConnection);
  loadAttempted = true;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('react-native-webrtc');
    if (!mod?.RTCPeerConnection || !mod?.mediaDevices) {
      loadError = 'WebRTC native module incomplete (use EAS development build)';
      webrtc = null;
      return false;
    }
    webrtc = mod;
    if (typeof webrtc.registerGlobals === 'function') {
      webrtc.registerGlobals();
    }
    callProcessLog('webrtc_native_loaded');
    return true;
  } catch (e: any) {
    loadError = e?.message || 'WebRTC native module unavailable';
    webrtc = null;
    callErrorLog('webrtc_native_load_failed', { message: loadError });
    return false;
  }
}

export function isWebRtcAvailable(): boolean {
  if (isExpoGo()) return false;
  return loadNative();
}

export function getWebRtcUnavailableReason(): string {
  if (isExpoGo()) {
    return `Voice/video calls need the ${APP_NAME} development build (not Expo Go). Chat still works here.`;
  }
  if (!loadAttempted) loadNative();
  return (
    loadError ||
    `Calls require the ${APP_NAME} development build. Run: npm run build:dev:android`
  );
}

/**
 * Fails closed: without a real microphone grant the call connects but carries
 * silence, which is indistinguishable from a broken call to the user.
 */
export async function requestCallPermissions(video: boolean): Promise<boolean> {
  if (Platform.OS === 'android') {
    try {
      const wanted = [PermissionsAndroid.PERMISSIONS.RECORD_AUDIO];
      if (video) wanted.push(PermissionsAndroid.PERMISSIONS.CAMERA);
      const result = await PermissionsAndroid.requestMultiple(wanted);
      const denied = wanted.filter(
        (p) => result[p] !== PermissionsAndroid.RESULTS.GRANTED
      );
      if (denied.length) {
        callErrorLog('call_permission_denied', { denied });
        return false;
      }
      return true;
    } catch (e: any) {
      callErrorLog('call_permission_check_failed', { message: e?.message });
      return false;
    }
  }

  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { Audio } = require('expo-av');
    const audio = await Audio.requestPermissionsAsync();
    if (!audio.granted) {
      callErrorLog('call_permission_denied', { denied: ['microphone'] });
      return false;
    }
    if (video) {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const ImagePicker = require('expo-image-picker');
      const cam = await ImagePicker.requestCameraPermissionsAsync();
      if (!cam.granted) {
        callErrorLog('call_permission_denied', { denied: ['camera'] });
        return false;
      }
    }
    return true;
  } catch (e: any) {
    callErrorLog('call_permission_check_failed', { message: e?.message });
    return false;
  }
}

/** Prefer communication AEC/NS/AGC; Android also requests goog* when supported. */
function buildAudioConstraints(): Record<string, unknown> | boolean {
  const base: Record<string, unknown> = {
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
  };
  if (Platform.OS === 'android') {
    return {
      ...base,
      // Chrome/WebRTC Android constraint keys (ignored if unsupported)
      googEchoCancellation: true,
      googNoiseSuppression: true,
      googAutoGainControl: true,
      googHighpassFilter: true,
      googTypingNoiseDetection: true,
    };
  }
  return base;
}

function trackSnapshot(track: any) {
  return {
    id: track?.id,
    kind: track?.kind,
    enabled: track?.enabled,
    muted: track?.muted,
    readyState: track?.readyState,
  };
}

/**
 * Communication audio mode.
 *
 * InCallManager owns the audio session on both platforms. Configuring expo-av
 * here too makes the two libraries fight over focus/routing and weakens AEC
 * (silent call or whistle/feedback).
 */
export async function enterCallAudioMode(speaker = false, video = false): Promise<void> {
  // Always kill ringback/ringtone/vibration before any media path.
  stopAllCallSounds();

  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const InCallManager = require('react-native-incall-manager').default;
    // Always use communication `audio` mode (better AEC than `video` media mode).
    // auto:false — we set speaker/earpiece explicitly; auto routing fights AEC.
    // Never pass a non-empty ringback here — media + ringback = dual noise / echo.
    InCallManager.start({ media: 'audio', auto: false, ringback: '' });
    InCallManager.setForceSpeakerphoneOn(speaker);
    InCallManager.setSpeakerphoneOn(speaker);
    callProcessLog('incall_manager_start', {
      speaker,
      video,
      media: 'audio',
      auto: false,
    });
  } catch (e: any) {
    // On Android this is fatal for audio routing, not a nicety — surface it.
    callErrorLog('incall_manager_unavailable', {
      message: e?.message || String(e),
      platform: Platform.OS,
    });
  }
}

export async function exitCallAudioMode(): Promise<void> {
  stopAllCallSounds();
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const InCallManager = require('react-native-incall-manager').default;
    InCallManager.stop();
    callProcessLog('incall_manager_stop');
  } catch {
    /* optional native module until next APK */
  }
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { Audio } = require('expo-av');
    await Audio.setAudioModeAsync({
      allowsRecordingIOS: false,
      playsInSilentModeIOS: true,
      staysActiveInBackground: false,
      shouldDuckAndroid: true,
      playThroughEarpieceAndroid: false,
    });
  } catch {
    /* ignore */
  }
}

/**
 * Route call audio to speaker or earpiece.
 * Stops leftover ring sounds first; never tears down InCallManager mid-call.
 */
export function setCallSpeaker(on: boolean) {
  stopAllCallSounds();
  if (Platform.OS !== 'android') {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { Audio } = require('expo-av');
      void Audio.setAudioModeAsync({
        allowsRecordingIOS: true,
        playsInSilentModeIOS: true,
        staysActiveInBackground: true,
        shouldDuckAndroid: true,
        playThroughEarpieceAndroid: !on,
        interruptionModeIOS: 1,
        interruptionModeAndroid: 1,
      });
    } catch {
      /* ignore */
    }
  }
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const InCallManager = require('react-native-incall-manager').default;
    InCallManager.setForceSpeakerphoneOn(on);
    InCallManager.setSpeakerphoneOn(on);
    callProcessLog('speaker_route', { on });
  } catch {
    /* optional */
  }
}

export class WebRtcSession {
  pc: any = null;
  localStream: any = null;
  remoteStream: any = null;
  private onRemoteStream?: (stream: any) => void;
  private onIceCandidate?: (candidate: any) => void;
  private onIceFailed?: (reason: string) => void;
  private onConnected?: () => void;
  private iceFailedFired = false;
  private iceRestartAttempted = false;
  private connectedFired = false;
  private statsTimer: ReturnType<typeof setInterval> | null = null;
  private lastBytesSent = 0;
  private lastBytesReceived = 0;
  private silentSamples = 0;
  private silenceReported = false;

  constructor(
    private iceServers: IceServer[],
    handlers: {
      onRemoteStream?: (stream: any) => void;
      onIceCandidate?: (candidate: any) => void;
      onIceFailed?: (reason: string) => void;
      onConnected?: () => void;
    } = {}
  ) {
    this.onRemoteStream = handlers.onRemoteStream;
    this.onIceCandidate = handlers.onIceCandidate;
    this.onIceFailed = handlers.onIceFailed;
    this.onConnected = handlers.onConnected;
  }

  /** Log local + remote audio track enabled/muted/readyState for one-way debug. */
  logAudioTrackStates(reason: string) {
    const local =
      this.localStream?.getAudioTracks?.()?.map(trackSnapshot) || [];
    const remote =
      this.remoteStream?.getAudioTracks?.()?.map(trackSnapshot) || [];
    callProcessLog('audio_track_states', { reason, local, remote });
  }

  /** Keep local mic enabled unless user muted (fixes one-way after speaker toggle). */
  ensureLocalAudioEnabled(muted = false) {
    this.localStream?.getAudioTracks?.()?.forEach((t: any) => {
      t.enabled = !muted;
    });
    this.logAudioTrackStates(muted ? 'ensure_local_muted' : 'ensure_local_enabled');
  }

  async startLocal(video: boolean) {
    if (!loadNative() || !webrtc) throw new Error(getWebRtcUnavailableReason());

    const permitted = await requestCallPermissions(video);
    if (!permitted) throw new Error('Microphone/camera permission is required for calls');

    // Speaker on for video; earpiece default for voice (user can toggle).
    await enterCallAudioMode(video, video);

    this.localStream = await webrtc.mediaDevices.getUserMedia({
      audio: buildAudioConstraints(),
      video: video
        ? {
            facingMode: 'user',
            width: { ideal: 640 },
            height: { ideal: 480 },
          }
        : false,
    });

    // Explicitly enable outbound audio — RN WebRTC can leave tracks muted/disabled.
    this.localStream.getAudioTracks?.()?.forEach((t: any) => {
      t.enabled = true;
      try {
        const settings = typeof t.getSettings === 'function' ? t.getSettings() : null;
        callProcessLog('local_audio_settings', {
          echoCancellation: settings?.echoCancellation,
          noiseSuppression: settings?.noiseSuppression,
          autoGainControl: settings?.autoGainControl,
          channelCount: settings?.channelCount,
          sampleRate: settings?.sampleRate,
        });
      } catch {
        /* getSettings optional */
      }
    });

    callProcessLog('local_stream', {
      streamId: this.localStream?.id,
      kinds: this.localStream?.getTracks?.()?.map((t: any) => t.kind) || [],
      audio: this.localStream?.getAudioTracks?.()?.map(trackSnapshot) || [],
    });

    this.pc = new webrtc.RTCPeerConnection({
      iceServers: this.iceServers,
      iceCandidatePoolSize: 4,
    });

    this.localStream.getTracks().forEach((track: any) => {
      track.enabled = track.kind === 'audio' ? true : track.enabled !== false;
      this.pc.addTrack(track, this.localStream);
    });

    this.pc.onicecandidate = (event: any) => {
      if (event.candidate && this.onIceCandidate) {
        this.onIceCandidate(event.candidate);
      }
    };

    const reportIceFailed = async (state: string) => {
      if (this.iceFailedFired) return;
      // One ICE restart before giving up
      if (!this.iceRestartAttempted && this.pc) {
        this.iceRestartAttempted = true;
        callProcessLog('ice_restart_attempt', { state });
        try {
          const offer = await this.pc.createOffer({ iceRestart: true });
          await this.pc.setLocalDescription(offer);
          // Caller of restart must re-send offer via signaling — expose via callback path
          (this as any)._pendingRestartOffer = offer;
          return;
        } catch (e: any) {
          callErrorLog('ice_restart_failed', { message: e?.message });
        }
      }
      this.iceFailedFired = true;
      callErrorLog('ice_failed', { state });
      this.onIceFailed?.(
        `Call could not connect (ICE ${state}). Check network or TURN configuration.`
      );
    };

    const fireConnected = () => {
      if (this.connectedFired) return;
      this.connectedFired = true;
      stopAllCallSounds();
      this.remoteStream?.getAudioTracks?.()?.forEach((t: any) => {
        t.enabled = true;
      });
      this.logAudioTrackStates('connected');
      this.startAudioStatsMonitor();
      this.onConnected?.();
    };

    this.pc.oniceconnectionstatechange = () => {
      const state = this.pc?.iceConnectionState;
      callProcessLog('ice_connection_state', { state });
      if (state === 'connected' || state === 'completed') {
        fireConnected();
      }
      if (state === 'failed') {
        void reportIceFailed(state);
      }
      // Do not hang up on transient 'disconnected'
    };

    this.pc.onconnectionstatechange = () => {
      const state = this.pc?.connectionState;
      callProcessLog('pc_connection_state', { state });
      if (state === 'connected') {
        fireConnected();
      }
      if (state === 'failed') {
        void reportIceFailed(state);
      }
    };

    // Build remote MediaStream via addTrack — don't trust event.streams[0] alone
    // (RN WebRTC can omit/mis-wire streams, causing local mirrored as remote).
    this.pc.ontrack = (event: any) => {
      if (!webrtc?.MediaStream) {
        if (event.streams?.[0]) {
          this.remoteStream = event.streams[0];
          this.onRemoteStream?.(this.remoteStream);
        }
        return;
      }
      if (!this.remoteStream) {
        this.remoteStream = new webrtc.MediaStream();
      }
      const track = event.track;
      if (track) {
        const already = this.remoteStream
          .getTracks()
          .some((t: any) => t.id === track.id);
        if (!already) {
          this.remoteStream.addTrack(track);
        }
        // Ensure remote audio is enabled for two-way voice.
        if (track.kind === 'audio') {
          track.enabled = true;
          // Fallback connect signal if ICE events are slow/missed
          if (!this.connectedFired) {
            callProcessLog('connected_via_remote_audio');
            fireConnected();
          }
        }
      }
      this.remoteStream.getAudioTracks?.()?.forEach((t: any) => {
        t.enabled = true;
      });
      const kinds =
        this.remoteStream.getTracks?.()?.map((t: any) => t.kind) || [];
      callProcessLog('remote_track', {
        remoteStreamId: this.remoteStream.id,
        localStreamId: this.localStream?.id,
        trackId: track?.id,
        trackKind: track?.kind,
        kinds,
        trackCount: kinds.length,
        localAudio: this.localStream?.getAudioTracks?.()?.map(trackSnapshot) || [],
        remoteAudio: this.remoteStream?.getAudioTracks?.()?.map(trackSnapshot) || [],
      });
      this.onRemoteStream?.(this.remoteStream);
    };

    callProcessLog('local_media_started', { video });
    return this.localStream;
  }

  /**
   * Samples RTP counters so a silent call is diagnosable: bytes moving in one
   * direction only points at the peer's mic or routing, none in either points
   * at the transport.
   */
  private startAudioStatsMonitor() {
    if (this.statsTimer || !this.pc?.getStats) return;
    this.statsTimer = setInterval(async () => {
      try {
        const report = await this.pc?.getStats();
        if (!report) return;
        let bytesSent = 0;
        let bytesReceived = 0;
        let audioLevel: number | undefined;
        let selectedCandidatePair: string | undefined;

        report.forEach((stat: any) => {
          if (stat.kind === 'audio' || stat.mediaType === 'audio') {
            if (stat.type === 'outbound-rtp') bytesSent += stat.bytesSent || 0;
            if (stat.type === 'inbound-rtp') bytesReceived += stat.bytesReceived || 0;
          }
          if (stat.type === 'media-source' && stat.audioLevel != null) {
            audioLevel = stat.audioLevel;
          }
          if (stat.type === 'candidate-pair' && stat.state === 'succeeded' && stat.nominated) {
            selectedCandidatePair = `${stat.localCandidateId}->${stat.remoteCandidateId}`;
          }
        });

        const sentDelta = bytesSent - this.lastBytesSent;
        const recvDelta = bytesReceived - this.lastBytesReceived;
        this.lastBytesSent = bytesSent;
        this.lastBytesReceived = bytesReceived;

        callProcessLog('audio_flow', {
          sentDelta,
          recvDelta,
          audioLevel,
          selectedCandidatePair,
        });

        if (sentDelta <= 0 || recvDelta <= 0) {
          this.silentSamples += 1;
        } else {
          this.silentSamples = 0;
        }

        // ~12s of one-way or dead audio on an otherwise connected call.
        if (this.silentSamples >= 4 && !this.silenceReported) {
          this.silenceReported = true;
          callErrorLog('audio_silent', {
            sentDelta,
            recvDelta,
            direction:
              sentDelta <= 0 && recvDelta <= 0
                ? 'none'
                : sentDelta <= 0
                  ? 'not_sending'
                  : 'not_receiving',
            localAudio: this.localStream?.getAudioTracks?.()?.map(trackSnapshot) || [],
            remoteAudio: this.remoteStream?.getAudioTracks?.()?.map(trackSnapshot) || [],
          });
        }
      } catch {
        /* stats are best-effort */
      }
    }, 3000);
  }

  private stopAudioStatsMonitor() {
    if (this.statsTimer) {
      clearInterval(this.statsTimer);
      this.statsTimer = null;
    }
  }

  /** If ICE restart produced a new offer, return it once for signaling. */
  consumeRestartOffer(): any | null {
    const o = (this as any)._pendingRestartOffer;
    (this as any)._pendingRestartOffer = null;
    return o || null;
  }

  async createOffer() {
    // Ensure outbound audio is live before SDP offer
    this.localStream?.getAudioTracks?.()?.forEach((t: any) => {
      t.enabled = true;
    });
    const offer = await this.pc.createOffer({});
    await this.pc.setLocalDescription(offer);
    this.logAudioTrackStates('after_offer');
    callProcessLog('local_offer_set');
    return offer;
  }

  async createAnswer() {
    this.localStream?.getAudioTracks?.()?.forEach((t: any) => {
      t.enabled = true;
    });
    const answer = await this.pc.createAnswer();
    await this.pc.setLocalDescription(answer);
    this.logAudioTrackStates('after_answer');
    callProcessLog('local_answer_set');
    return answer;
  }

  async setRemoteDescription(sdp: string, type: 'offer' | 'answer') {
    const desc = new webrtc.RTCSessionDescription({ sdp, type });
    await this.pc.setRemoteDescription(desc);
    callProcessLog('remote_description_set', { type });
  }

  async addIceCandidate(candidate: string, sdpMid?: string | null, sdpMLineIndex?: number | null) {
    if (!candidate) return;
    try {
      await this.pc.addIceCandidate(
        new webrtc.RTCIceCandidate({
          candidate,
          sdpMid: sdpMid ?? undefined,
          sdpMLineIndex: sdpMLineIndex ?? undefined,
        })
      );
    } catch (e: any) {
      callProcessLog('ice_candidate_early_or_ignored', { message: e?.message });
    }
  }

  setMuted(muted: boolean) {
    this.localStream?.getAudioTracks()?.forEach((t: any) => {
      t.enabled = !muted;
    });
    this.logAudioTrackStates(muted ? 'muted' : 'unmuted');
  }

  setCameraEnabled(enabled: boolean) {
    this.localStream?.getVideoTracks()?.forEach((t: any) => {
      t.enabled = enabled;
    });
  }

  async flipCamera() {
    const videoTrack = this.localStream?.getVideoTracks?.()?.[0];
    if (videoTrack && typeof (videoTrack as any)._switchCamera === 'function') {
      (videoTrack as any)._switchCamera();
    }
  }

  close() {
    this.stopAudioStatsMonitor();
    try {
      this.localStream?.getTracks?.()?.forEach((t: any) => t.stop());
    } catch {}
    try {
      this.pc?.close?.();
    } catch {}
    this.localStream = null;
    this.remoteStream = null;
    this.pc = null;
    void exitCallAudioMode();
  }
}

export function getRTCView() {
  if (isExpoGo()) return null;
  if (!loadAttempted) loadNative();
  return webrtc?.RTCView || null;
}
