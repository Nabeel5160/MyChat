import React from 'react';
import { Ionicons } from '@expo/vector-icons';
import { colors } from '../theme/tokens';

type Props = {
  name: keyof typeof Ionicons.glyphMap;
  size?: number;
  color?: string;
};

export const Icon: React.FC<Props> = ({ name, size = 22, color = colors.text }) => (
  <Ionicons name={name} size={size} color={color} />
);

export default Icon;
