import React from 'react';
import {
  Modal,
  View,
  Image,
  StyleSheet,
  Pressable,
  StatusBar,
  Dimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Icon } from './Icon';
import { colors } from '../theme/tokens';

type Props = {
  visible: boolean;
  uri: string | null;
  onClose: () => void;
};

/**
 * Full-screen image lightbox for chat media and status stories chrome.
 */
export const FullscreenMediaViewer: React.FC<Props> = ({ visible, uri, onClose }) => {
  const insets = useSafeAreaInsets();
  const { width, height } = Dimensions.get('window');

  return (
    <Modal
      visible={visible && !!uri}
      transparent
      animationType="fade"
      onRequestClose={onClose}
      statusBarTranslucent
    >
      <StatusBar barStyle="light-content" backgroundColor="#000" />
      <View style={styles.root}>
        <Pressable
          style={[styles.closeBtn, { top: insets.top + 8 }]}
          onPress={onClose}
          hitSlop={12}
        >
          <Icon name="close" size={28} color={colors.textInverse} />
        </Pressable>
        <Pressable style={styles.imageWrap} onPress={onClose}>
          {uri ? (
            <Image
              source={{ uri }}
              style={{ width, height: height * 0.85 }}
              resizeMode="contain"
            />
          ) : null}
        </Pressable>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#000',
    justifyContent: 'center',
    alignItems: 'center',
  },
  closeBtn: {
    position: 'absolute',
    right: 16,
    zIndex: 2,
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: 'rgba(0,0,0,0.45)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  imageWrap: {
    flex: 1,
    width: '100%',
    justifyContent: 'center',
    alignItems: 'center',
  },
});

export default FullscreenMediaViewer;
