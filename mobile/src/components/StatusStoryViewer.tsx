import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Modal,
  View,
  Image,
  Text,
  StyleSheet,
  Pressable,
  Dimensions,
  StatusBar,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { StatusAuthor, StatusUpdateItem, useStatusStore } from '../store/statusStore';
import { statusProcessLog, statusErrorLog } from '../crypto/statusProcessLog';
import { Avatar } from './Avatar';
import { Icon } from './Icon';
import { colors, spacing, typography } from '../theme/tokens';

const SEGMENT_MS = 5000;

type Props = {
  visible: boolean;
  author: StatusAuthor | null;
  onClose: () => void;
  onDelete?: (id: string) => void;
  canDelete?: boolean;
};

export const StatusStoryViewer: React.FC<Props> = ({
  visible,
  author,
  onClose,
  onDelete,
  canDelete,
}) => {
  const insets = useSafeAreaInsets();
  const markSeen = useStatusStore((s) => s.markSeen);
  const [index, setIndex] = useState(0);
  const [progress, setProgress] = useState(0);
  const [mediaFailed, setMediaFailed] = useState(false);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const onCloseRef = useRef(onClose);
  const markSeenRef = useRef(markSeen);
  const advancingRef = useRef(false);
  const { width, height } = Dimensions.get('window');

  onCloseRef.current = onClose;
  markSeenRef.current = markSeen;

  const updates = author?.updates ?? [];
  const current: StatusUpdateItem | undefined = updates[index];

  const clearTimer = () => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
  };

  const closeViewer = useCallback((reason: string) => {
    clearTimer();
    statusProcessLog('viewer_close', {
      reason,
      userId: author?.userId,
      updates: updates.length,
    });
    onCloseRef.current();
  }, [author?.userId, updates.length]);

  const goNextRef = useRef(() => {});
  goNextRef.current = () => {
    if (advancingRef.current) return;
    advancingRef.current = true;
    setIndex((i) => {
      if (i >= updates.length - 1) {
        queueMicrotask(() => {
          advancingRef.current = false;
          closeViewer('end');
        });
        return i;
      }
      setProgress(0);
      setMediaFailed(false);
      queueMicrotask(() => {
        advancingRef.current = false;
      });
      statusProcessLog('viewer_next', {
        userId: author?.userId,
        from: i,
        to: i + 1,
      });
      return i + 1;
    });
  };

  const goNext = useCallback(() => {
    goNextRef.current();
  }, []);

  const goPrev = useCallback(() => {
    advancingRef.current = false;
    setIndex((i) => (i <= 0 ? 0 : i - 1));
    setProgress(0);
    setMediaFailed(false);
  }, []);

  useEffect(() => {
    if (!visible || !author) {
      clearTimer();
      setIndex(0);
      setProgress(0);
      setMediaFailed(false);
      advancingRef.current = false;
      return;
    }
    statusProcessLog('viewer_open', {
      userId: author.userId,
      name: author.fullName,
      updates: author.updates.length,
      firstMedia: author.updates[0]?.mediaUrl?.slice(0, 80),
    });
    setIndex(0);
    setProgress(0);
    setMediaFailed(false);
    advancingRef.current = false;
  }, [visible, author?.userId]);

  // If author has no playable updates, close instead of rendering a blank modal.
  useEffect(() => {
    if (visible && author && updates.length === 0) {
      statusErrorLog('viewer_empty', { userId: author.userId });
      closeViewer('empty');
    }
  }, [visible, author, updates.length, closeViewer]);

  // Progress timer — only restart when the active story segment changes.
  useEffect(() => {
    if (!visible || !current) return;
    void markSeenRef.current([current.id]).catch(() => {});
    clearTimer();
    advancingRef.current = false;
    const started = Date.now();
    let advanced = false;
    const duration = mediaFailed ? 1500 : SEGMENT_MS;
    timerRef.current = setInterval(() => {
      const p = Math.min(1, (Date.now() - started) / duration);
      setProgress(p);
      if (p >= 1 && !advanced) {
        advanced = true;
        clearTimer();
        goNextRef.current();
      }
    }, 50);
    return clearTimer;
  }, [visible, current?.id, mediaFailed]);

  if (!visible) return null;
  if (!author || !current) return null;

  return (
    <Modal visible={visible} animationType="fade" onRequestClose={() => closeViewer('back')} statusBarTranslucent>
      <StatusBar barStyle="light-content" backgroundColor="#000" />
      <View style={styles.root}>
        <Image
          source={{ uri: current.mediaUrl }}
          style={{ width, height }}
          resizeMode="contain"
          onError={() => {
            statusErrorLog('viewer_media_error', {
              statusId: current.id,
              mediaUrl: current.mediaUrl?.slice(0, 120),
            });
            setMediaFailed(true);
          }}
          onLoad={() => {
            statusProcessLog('viewer_media_ok', { statusId: current.id });
            setMediaFailed(false);
          }}
        />

        {mediaFailed ? (
          <View style={styles.mediaFail}>
            <Text style={styles.mediaFailText}>Could not load status photo</Text>
            <Text style={styles.mediaFailHint}>Tap right to continue</Text>
          </View>
        ) : null}

        <View style={[styles.overlay, { paddingTop: insets.top + 8 }]}>
          <View style={styles.progressRow}>
            {updates.map((u, i) => (
              <View key={u.id} style={styles.progressTrack}>
                <View
                  style={[
                    styles.progressFill,
                    {
                      width:
                        i < index ? '100%' : i === index ? `${Math.round(progress * 100)}%` : '0%',
                    },
                  ]}
                />
              </View>
            ))}
          </View>

          <View style={styles.header}>
            <Avatar
              name={author.fullName || '?'}
              size={36}
              uri={author.profilePictureUrl}
            />
            <View style={styles.headerText}>
              <Text style={styles.name} numberOfLines={1}>
                {author.fullName}
              </Text>
              <Text style={styles.time}>
                {new Date(current.createdAt).toLocaleTimeString([], {
                  hour: '2-digit',
                  minute: '2-digit',
                })}
              </Text>
            </View>
            {canDelete ? (
              <Pressable
                onPress={() => onDelete?.(current.id)}
                hitSlop={10}
                style={styles.iconBtn}
              >
                <Icon name="trash-outline" size={22} color={colors.textInverse} />
              </Pressable>
            ) : null}
            <Pressable onPress={() => closeViewer('close_btn')} hitSlop={10} style={styles.iconBtn}>
              <Icon name="close" size={26} color={colors.textInverse} />
            </Pressable>
          </View>

          {current.caption ? (
            <View style={[styles.captionWrap, { bottom: insets.bottom + 48 }]}>
              <Text style={styles.caption}>{current.caption}</Text>
            </View>
          ) : null}

          <Text style={[styles.privacyFoot, { bottom: insets.bottom + 10 }]}>
            Not end-to-end encrypted · contacts only · 24h
          </Text>
        </View>

        <View style={styles.tapZones} pointerEvents="box-none">
          <Pressable style={styles.tapLeft} onPress={goPrev} />
          <Pressable style={styles.tapRight} onPress={goNext} />
        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#000' },
  overlay: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 2,
    paddingHorizontal: spacing.md,
  },
  progressRow: { flexDirection: 'row', gap: 4, marginBottom: 12 },
  progressTrack: {
    flex: 1,
    height: 3,
    borderRadius: 2,
    backgroundColor: 'rgba(255,255,255,0.35)',
    overflow: 'hidden',
  },
  progressFill: { height: '100%', backgroundColor: '#fff' },
  header: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  headerText: { flex: 1 },
  name: { ...typography.subtitle, color: '#fff' },
  time: { ...typography.caption, color: 'rgba(255,255,255,0.75)', marginTop: 2 },
  iconBtn: {
    width: 40,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
  },
  captionWrap: {
    position: 'absolute',
    left: spacing.md,
    right: spacing.md,
    backgroundColor: 'rgba(0,0,0,0.45)',
    borderRadius: 12,
    padding: spacing.md,
  },
  caption: { ...typography.body, color: '#fff', textAlign: 'center' },
  privacyFoot: {
    position: 'absolute',
    left: spacing.md,
    right: spacing.md,
    textAlign: 'center',
    ...typography.caption,
    color: 'rgba(255,255,255,0.65)',
    zIndex: 3,
  },
  tapZones: {
    ...StyleSheet.absoluteFillObject,
    flexDirection: 'row',
    zIndex: 1,
  },
  tapLeft: { flex: 1 },
  tapRight: { flex: 1 },
  mediaFail: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 1,
    paddingHorizontal: 32,
  },
  mediaFailText: { ...typography.subtitle, color: '#fff', textAlign: 'center' },
  mediaFailHint: {
    ...typography.caption,
    color: 'rgba(255,255,255,0.7)',
    marginTop: 8,
  },
});

export default StatusStoryViewer;
