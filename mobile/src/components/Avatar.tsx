import React from 'react';
import { View, Text, Image, StyleSheet } from 'react-native';
import { mediaAbsoluteUrl } from '../services/api';
import { avatarColor, colors, typography } from '../theme/tokens';

type Props = {
  name: string;
  size?: number;
  /** Relative or absolute profile/group photo URL */
  uri?: string | null;
};

export const Avatar: React.FC<Props> = ({ name, size = 48, uri }) => {
  const bg = avatarColor(name || '?');
  const initial = (name || '?').trim().charAt(0).toUpperCase() || '?';
  const resolved = mediaAbsoluteUrl(uri || undefined);

  return (
    <View
      style={[
        styles.wrap,
        {
          width: size,
          height: size,
          borderRadius: size / 2,
          backgroundColor: bg,
        },
      ]}
    >
      {resolved ? (
        <Image
          source={{ uri: resolved }}
          style={{ width: size, height: size, borderRadius: size / 2 }}
        />
      ) : (
        <Text style={[styles.text, { fontSize: size * 0.4 }]}>{initial}</Text>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  wrap: { alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  text: {
    ...typography.title,
    color: colors.textInverse,
    fontSize: 18,
  },
});

export default Avatar;
