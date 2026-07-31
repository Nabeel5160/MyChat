import { create } from 'zustand';
import { Alert } from 'react-native';
import { apiService } from '../services/api';
import { wsService } from '../services/websocket';
import {
  WebRtcSession,
  IceServer,
  isWebRtcAvailable,
  getWebRtcUnavailableReason,
  isExpoGo,
  setCallSpeaker,
} from '../services/webrtc';
import { callProcessLog, callErrorLog } from '../crypto/callProcessLog';
import { stopAllCallSounds } from '../services/callRingtone';

export type CallType = 'Voice' | 'Video';
export type CallPhase =
  | 'idle'
  | 'outgoing'
  | 'incoming'
  | 'connecting'
  | 'active'
  | 'ended';

export interface CallSessionInfo {
  id: string;
  callerId: string;
  calleeId: string;
  conversationId?: string;
  type: CallType;
  status: string;
  startedAt: string;
  answeredAt?: string;
  endedAt?: string;
  durationSeconds?: number;
  peer?: { id: string; fullName: string; phoneNumber?: string };
  caller?: { id: string; fullName: string };
  callee?: { id: string; fullName: string };
  direction?: string;
}

function normalizeCall(raw: any): CallSessionInfo {
  return {
    id: String(raw.id),
    callerId: String(raw.callerId),
    calleeId: String(raw.calleeId),
    conversationId: raw.conversationId ? String(raw.conversationId) : undefined,
    type: (raw.type === 'Video' ? 'Video' : 'Voice') as CallType,
    status: raw.status || 'Ringing',
    startedAt: raw.startedAt,
    answeredAt: raw.answeredAt,
    endedAt: raw.endedAt,
    durationSeconds: raw.durationSeconds,
    peer: raw.peer,
    caller: raw.caller,
    callee: raw.callee,
    direction: raw.direction,
  };
}

interface CallStore {
  phase: CallPhase;
  call: CallSessionInfo | null;
  history: CallSessionInfo[];
  muted: boolean;
  cameraOff: boolean;
  speakerOn: boolean;
  localStream: any;
  remoteStream: any;
  error: string | null;
  isCaller: boolean;
  webrtcReady: boolean;

  fetchHistory: () => Promise<void>;
  startOutgoing: (calleeId: string, type: CallType, conversationId?: string) => Promise<void>;
  handleIncoming: (call: CallSessionInfo) => void;
  accept: () => Promise<void>;
  reject: () => Promise<void>;
  cancel: () => Promise<void>;
  end: () => Promise<void>;
  toggleMute: () => void;
  toggleCamera: () => void;
  toggleSpeaker: () => void;
  flipCamera: () => Promise<void>;
  bindSignaling: () => () => void;
  reset: () => void;
}

let session: WebRtcSession | null = null;
let sessionLock: Promise<void> = Promise.resolve();
let pendingRemoteCandidates: Array<{ candidate: string; sdpMid?: string; sdpMLineIndex?: number }> = [];
let remoteDescSet = false;
let pendingOffer: { callId: string; sdp: string } | null = null;
let calleeReady = false;
let callAccepted = false;
let offerSent = false;
/** True after a remote offer was applied and a local answer set. */
let answerApplied = false;
/** True while setRemoteDescription + createAnswer is in flight. */
let answeringInFlight = false;
/** bindSignaling generation — supersede prior registrations to avoid double delivery. */
let bindGeneration = 0;
let signalingUnsubs: Array<() => void> = [];

function withSessionMutex<T>(fn: () => Promise<T>): Promise<T> {
  const run = sessionLock.then(fn, fn);
  sessionLock = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

async function loadIceServers(): Promise<IceServer[]> {
  try {
    const res = await apiService.getIceServers();
    if (res.status === 503 || res.data?.success === false) {
      throw new Error(
        res.data?.message ||
          'Call servers are not configured (TURN missing). Try again later.'
      );
    }
    const hasTurn = !!res.data?.hasTurn;
    callProcessLog('ice_servers_loaded', {
      count: (res.data?.iceServers || []).length,
      hasTurn,
    });
    const list = (res.data?.iceServers || []).map((s: any) => ({
      urls: s.urls,
      username: s.username || undefined,
      credential: s.credential || undefined,
    }));
    if (list.length) return list;
  } catch (e: any) {
    const msg =
      e?.response?.data?.message ||
      e?.message ||
      'Could not load call network settings';
    callErrorLog('ice_servers_load_failed', { message: msg });
    if (e?.response?.status === 503 || /TURN|ICE|call servers/i.test(msg)) {
      throw new Error(msg);
    }
  }
  return [{ urls: 'stun:stun.l.google.com:19302' }];
}

/** Create/return session. Caller must NOT hold sessionLock (takes it). */
async function ensureSession(
  video: boolean,
  set: (p: Partial<CallStore>) => void
): Promise<WebRtcSession> {
  return withSessionMutex(() => ensureSessionUnlocked(video, set));
}

/** Create/return session while already inside withSessionMutex. */
async function ensureSessionUnlocked(
  video: boolean,
  set: (p: Partial<CallStore>) => void
): Promise<WebRtcSession> {
  if (session) return session;
  const iceServers = await loadIceServers();
  session = new WebRtcSession(iceServers, {
    onRemoteStream: (stream) => {
      const st = useCallStore.getState();
      // Fallback: remote audio arrived while UI still shows connecting
      const hasRemoteAudio = !!stream?.getAudioTracks?.()?.some(
        (t: any) => t.readyState === 'live' || t.enabled !== false
      );
      if (
        hasRemoteAudio &&
        (st.phase === 'connecting' || st.phase === 'outgoing')
      ) {
        stopAllCallSounds();
        session?.ensureLocalAudioEnabled(st.muted);
        callProcessLog('call_active_via_remote_stream');
        set({ remoteStream: stream, phase: 'active', error: null });
        return;
      }
      set({ remoteStream: stream });
    },
    onIceCandidate: (candidate) => {
      const callId = useCallStore.getState().call?.id;
      if (!callId || !candidate) return;
      wsService
        .sendIceCandidate(
          callId,
          candidate.candidate,
          candidate.sdpMid,
          candidate.sdpMLineIndex
        )
        .catch(() => {});
    },
    onConnected: () => {
      const st = useCallStore.getState();
      stopAllCallSounds();
      session?.ensureLocalAudioEnabled(st.muted);
      session?.logAudioTrackStates('store_on_connected');
      if (
        st.phase === 'connecting' ||
        st.phase === 'outgoing' ||
        st.phase === 'incoming'
      ) {
        callProcessLog('call_media_connected', { fromPhase: st.phase });
        useCallStore.setState({ phase: 'active', error: null });
      } else if (st.phase !== 'active' && st.phase !== 'idle' && st.phase !== 'ended') {
        callProcessLog('call_media_connected_force_active', { fromPhase: st.phase });
        useCallStore.setState({ phase: 'active', error: null });
      }
    },
    onIceFailed: (reason) => {
      const state = useCallStore.getState();
      if (state.phase === 'idle' || state.phase === 'ended') return;
      const restartOffer = session?.consumeRestartOffer();
      if (restartOffer?.sdp && state.isCaller && state.call?.id) {
        callProcessLog('sending_ice_restart_offer');
        wsService.sendOffer(state.call.id, restartOffer.sdp).catch(() => {});
        return;
      }
      callErrorLog('call_ice_failed_end', { reason });
      useCallStore.setState({ error: reason });
      state.end().catch(() => {
        cleanupMedia();
        useCallStore.setState({
          phase: 'idle',
          call: null,
          localStream: null,
          remoteStream: null,
          error: reason,
        });
      });
    },
  });
  const local = await session.startLocal(video);
  set({ localStream: local, speakerOn: video });
  if (video) setCallSpeaker(true);
  return session;
}

async function flushPendingCandidates() {
  if (!session || !remoteDescSet) return;
  for (const c of pendingRemoteCandidates) {
    await session.addIceCandidate(c.candidate, c.sdpMid, c.sdpMLineIndex);
  }
  pendingRemoteCandidates = [];
}

async function tryCreateOffer(set: (p: Partial<CallStore>) => void) {
  const state = useCallStore.getState();
  if (!state.isCaller || !state.call || offerSent) return;
  if (!callAccepted || !calleeReady) {
    callProcessLog('offer_wait', { callAccepted, calleeReady });
    return;
  }
  try {
    stopAllCallSounds();
    const s = await ensureSession(state.call.type === 'Video', set);
    const offer = await s.createOffer();
    s.ensureLocalAudioEnabled(useCallStore.getState().muted);
    offerSent = true;
    await wsService.sendOffer(state.call.id, offer.sdp);
    callProcessLog('offer_sent', { callId: state.call.id });
  } catch (e: any) {
    callErrorLog('offer_failed', { message: e?.message });
    useCallStore.setState({ error: e?.message || 'WebRTC failed' });
    await useCallStore.getState().end();
  }
}

/**
 * Idempotent remote-offer apply. Duplicate ReceiveOffer while PC is stable /
 * answer already applied / answering in-flight is ignored — never end() for that.
 */
async function applyRemoteOffer(
  callId: string,
  sdp: string,
  set: (p: Partial<CallStore>) => void
): Promise<void> {
  if (useCallStore.getState().call?.id !== callId) return;

  if (answerApplied || answeringInFlight) {
    callProcessLog('offer_ignored_duplicate', {
      callId,
      answerApplied,
      answeringInFlight,
    });
    return;
  }

  const earlySig = session?.pc?.signalingState;
  if (remoteDescSet && earlySig === 'stable') {
    callProcessLog('offer_ignored_stable', { callId, signalingState: earlySig });
    answerApplied = true;
    return;
  }

  answeringInFlight = true;
  try {
    await withSessionMutex(async () => {
      if (answerApplied) {
        callProcessLog('offer_ignored_duplicate', { callId, reason: 'answer_applied' });
        return;
      }
      const sig = session?.pc?.signalingState;
      if (remoteDescSet && sig === 'stable') {
        callProcessLog('offer_ignored_stable', { callId, signalingState: sig });
        answerApplied = true;
        return;
      }

      try {
        const video = useCallStore.getState().call?.type === 'Video';
        await ensureSessionUnlocked(!!video, set);
        await session!.setRemoteDescription(sdp, 'offer');
        remoteDescSet = true;
        await flushPendingCandidates();
        const answer = await session!.createAnswer();
        session!.ensureLocalAudioEnabled(useCallStore.getState().muted);
        await wsService.sendAnswer(callId, answer.sdp);
        answerApplied = true;
        callProcessLog('answer_sent', { callId });
        set({ phase: 'connecting' });
      } catch (e: any) {
        const msg = String(e?.message || '');
        // Duplicate apply often surfaces as "wrong state: stable" — never tear down.
        if (/wrong state|stable/i.test(msg)) {
          callProcessLog('offer_ignored_wrong_state', { callId, message: msg });
          answerApplied = true;
          return;
        }
        callErrorLog('offer_apply_failed', { message: msg });
        useCallStore.setState({ error: msg || 'Failed to answer' });
        await useCallStore.getState().end();
      }
    });
  } finally {
    answeringInFlight = false;
  }
}

async function handlePendingOffer(set: (p: Partial<CallStore>) => void) {
  if (!pendingOffer) return;
  const { callId, sdp } = pendingOffer;
  if (useCallStore.getState().call?.id !== callId) return;
  pendingOffer = null;
  await applyRemoteOffer(callId, sdp, set);
}

function cleanupMedia() {
  stopAllCallSounds();
  session?.close();
  session = null;
  pendingRemoteCandidates = [];
  remoteDescSet = false;
  pendingOffer = null;
  calleeReady = false;
  callAccepted = false;
  offerSent = false;
  answerApplied = false;
  answeringInFlight = false;
}

export const useCallStore = create<CallStore>((set, get) => ({
  phase: 'idle',
  call: null,
  history: [],
  muted: false,
  cameraOff: false,
  speakerOn: false,
  localStream: null,
  remoteStream: null,
  error: null,
  isCaller: false,
  webrtcReady: !isExpoGo() && false,

  fetchHistory: async () => {
    try {
      const res = await apiService.getCallHistory();
      set({ history: (res.data || []).map(normalizeCall) });
    } catch (e: any) {
      set({ error: e?.message || 'Failed to load call history' });
    }
  },

  startOutgoing: async (calleeId, type, conversationId) => {
    if (!isWebRtcAvailable()) {
      Alert.alert('Calls unavailable', getWebRtcUnavailableReason());
      return;
    }
    if (get().phase !== 'idle') {
      Alert.alert('Busy', 'You are already in a call');
      return;
    }
    try {
      callProcessLog('outgoing_start', { calleeId, type });
      const res = await apiService.startCall(calleeId, type, conversationId);
      if (!res.data?.success) {
        throw new Error(res.data?.message || 'Could not start call');
      }
      const call = normalizeCall(res.data.call);
      // Defer getUserMedia / PC until CallAccepted + CalleeReady (avoids early ICE + races)
      set({
        call,
        phase: 'outgoing',
        isCaller: true,
        muted: false,
        cameraOff: false,
        speakerOn: type === 'Video',
        error: null,
      });
      callAccepted = false;
      calleeReady = false;
      offerSent = false;
      answerApplied = false;
      answeringInFlight = false;
    } catch (e: any) {
      const msg =
        e?.response?.data?.message || e?.message || 'Failed to start call';
      callErrorLog('outgoing_failed', { message: msg });
      Alert.alert('Call failed', msg);
      cleanupMedia();
      set({ phase: 'idle', call: null, error: msg });
    }
  },

  handleIncoming: (call) => {
    if (get().phase !== 'idle') return;
    callProcessLog('incoming', { callId: call.id, type: call.type });
    set({
      call,
      phase: 'incoming',
      isCaller: false,
      muted: false,
      cameraOff: false,
      speakerOn: call.type === 'Video',
      error: null,
    });
  },

  accept: async () => {
    const { call } = get();
    if (!call) return;
    if (!isWebRtcAvailable()) {
      Alert.alert('Calls unavailable', getWebRtcUnavailableReason());
      return;
    }
    try {
      set({ phase: 'connecting', error: null });
      callProcessLog('accept_begin', { callId: call.id });
      stopAllCallSounds();
      await apiService.acceptCall(call.id);
      const s = await ensureSession(call.type === 'Video', set);
      // Notify caller we have local tracks — then they may createOffer
      await wsService.sendCallReady(call.id);
      callProcessLog('callee_ready_sent', { callId: call.id });
      await handlePendingOffer(set);
      void s;
    } catch (e: any) {
      const msg = e?.response?.data?.message || e?.message || 'Accept failed';
      callErrorLog('accept_failed', { message: msg });
      Alert.alert('Error', msg);
      cleanupMedia();
      set({ phase: 'idle', call: null, error: msg });
    }
  },

  reject: async () => {
    const { call } = get();
    if (!call) return;
    try {
      await apiService.rejectCall(call.id);
    } catch {}
    cleanupMedia();
    set({ phase: 'idle', call: null, localStream: null, remoteStream: null, error: null });
    get().fetchHistory();
  },

  cancel: async () => {
    const { call } = get();
    if (!call) return;
    try {
      await apiService.cancelCall(call.id);
    } catch {}
    cleanupMedia();
    set({ phase: 'idle', call: null, localStream: null, remoteStream: null, error: null });
    get().fetchHistory();
  },

  end: async () => {
    const { call } = get();
    if (!call) return;
    callProcessLog('end', { callId: call.id });
    try {
      await apiService.endCall(call.id);
    } catch {}
    cleanupMedia();
    set({
      phase: 'ended',
      localStream: null,
      remoteStream: null,
    });
    setTimeout(() => set({ phase: 'idle', call: null }), 800);
    get().fetchHistory();
  },

  toggleMute: () => {
    const muted = !get().muted;
    session?.setMuted(muted);
    set({ muted });
  },

  toggleCamera: () => {
    const cameraOff = !get().cameraOff;
    session?.setCameraEnabled(!cameraOff);
    set({ cameraOff });
  },

  toggleSpeaker: () => {
    const speakerOn = !get().speakerOn;
    stopAllCallSounds();
    setCallSpeaker(speakerOn);
    // Speaker route must not leave the mic track disabled
    session?.ensureLocalAudioEnabled(get().muted);
    set({ speakerOn });
  },

  flipCamera: async () => {
    await session?.flipCamera();
  },

  bindSignaling: () => {
    // Tear down any prior registration so listeners never double-fire.
    signalingUnsubs.forEach((u) => u());
    signalingUnsubs = [];
    const gen = ++bindGeneration;

    const offs = [
      wsService.onCallIncoming((raw) => {
        get().handleIncoming(normalizeCall(raw));
      }),
      wsService.onCallAccepted(async (raw) => {
        const call = normalizeCall(raw);
        const state = get();
        if (!state.call || state.call.id !== call.id) return;
        callAccepted = true;
        stopAllCallSounds();
        set({ call, phase: 'connecting' });
        callProcessLog('call_accepted', { callId: call.id, isCaller: state.isCaller });

        if (state.isCaller) {
          // Wait for CalleeReady before offer (media deferred until then)
          await tryCreateOffer(set);
        }
      }),
      wsService.onCallReady(async ({ callId }) => {
        if (get().call?.id !== callId) return;
        calleeReady = true;
        callProcessLog('callee_ready_recv', { callId });
        if (get().isCaller) {
          await tryCreateOffer(set);
        }
      }),
      wsService.onCallRejected(() => {
        cleanupMedia();
        set({ phase: 'idle', call: null, localStream: null, remoteStream: null });
        Alert.alert('Call declined');
        get().fetchHistory();
      }),
      wsService.onCallCancelled(() => {
        cleanupMedia();
        set({ phase: 'idle', call: null, localStream: null, remoteStream: null });
        get().fetchHistory();
      }),
      wsService.onCallEnded(() => {
        cleanupMedia();
        set({ phase: 'idle', call: null, localStream: null, remoteStream: null });
        get().fetchHistory();
      }),
      wsService.onReceiveOffer(async ({ callId, sdp }) => {
        if (get().call?.id !== callId) return;
        callProcessLog('offer_recv', {
          callId,
          hasSession: !!session,
          answerApplied,
          answeringInFlight,
          signalingState: session?.pc?.signalingState,
        });

        if (answerApplied || answeringInFlight) {
          callProcessLog('offer_ignored_duplicate', {
            callId,
            answerApplied,
            answeringInFlight,
          });
          return;
        }

        if (!session) {
          pendingOffer = { callId, sdp };
          callProcessLog('offer_queued');
          // After accept, session may still be creating — handlePendingOffer runs from accept()
          if (get().phase === 'connecting' || get().phase === 'active') {
            await handlePendingOffer(set);
          }
          return;
        }

        await applyRemoteOffer(callId, sdp, set);
      }),
      wsService.onReceiveAnswer(async ({ callId, sdp }) => {
        if (get().call?.id !== callId) return;
        try {
          callProcessLog('answer_recv', { callId });
          await session?.setRemoteDescription(sdp, 'answer');
          remoteDescSet = true;
          await flushPendingCandidates();
          set({ phase: 'connecting' });
          // active set by onConnected
        } catch (e: any) {
          callErrorLog('answer_apply_failed', { message: e?.message });
          set({ error: e?.message || 'Failed to connect' });
          await get().end();
        }
      }),
      wsService.onReceiveIceCandidate(async ({ callId, candidate, sdpMid, sdpMLineIndex }) => {
        if (get().call?.id !== callId || !candidate) return;
        if (!remoteDescSet) {
          pendingRemoteCandidates.push({ candidate, sdpMid, sdpMLineIndex });
          return;
        }
        await session?.addIceCandidate(candidate, sdpMid, sdpMLineIndex);
      }),
    ];

    signalingUnsubs = offs;

    return () => {
      if (gen !== bindGeneration) return;
      offs.forEach((off) => off());
      signalingUnsubs = [];
    };
  },

  reset: () => {
    cleanupMedia();
    set({
      phase: 'idle',
      call: null,
      muted: false,
      cameraOff: false,
      speakerOn: false,
      localStream: null,
      remoteStream: null,
      error: null,
      isCaller: false,
    });
  },
}));
