/**
 * DailyChat design tokens — premium teal messenger.
 */
export const colors = {
  primary: '#0B6B5F',
  primaryDark: '#085248',
  accent: '#1FA97A',
  canvas: '#E7F0EE',
  surface: '#FFFFFF',
  surfaceMuted: '#F3F8F6',
  bubbleOwn: '#D4F5E8',
  bubbleOther: '#FFFFFF',
  text: '#12201D',
  textSecondary: '#5A6F69',
  textInverse: '#FFFFFF',
  border: '#D5E4DF',
  danger: '#E05A5A',
  warning: '#C98A2E',
  success: '#1FA97A',
  online: '#1FA97A',
  unread: '#0B6B5F',
  tabInactive: '#8AA19A',
  overlay: 'rgba(18, 32, 29, 0.45)',
};

export const spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24,
  xxl: 32,
};

export const radii = {
  sm: 10,
  md: 16,
  lg: 20,
  xl: 24,
  full: 999,
};

export const shadows = {
  soft: {
    shadowColor: '#0B6B5F',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.12,
    shadowRadius: 14,
    elevation: 6,
  },
  lift: {
    shadowColor: '#085248',
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.18,
    shadowRadius: 18,
    elevation: 10,
  },
};

export const typography = {
  brand: {
    fontFamily: 'PlusJakartaSans_700Bold',
    fontSize: 36,
    letterSpacing: -0.8,
  },
  title: {
    fontFamily: 'PlusJakartaSans_700Bold',
    fontSize: 22,
    letterSpacing: -0.3,
  },
  subtitle: {
    fontFamily: 'PlusJakartaSans_500Medium',
    fontSize: 15,
  },
  body: {
    fontFamily: 'PlusJakartaSans_400Regular',
    fontSize: 15,
  },
  caption: {
    fontFamily: 'PlusJakartaSans_500Medium',
    fontSize: 12,
  },
  label: {
    fontFamily: 'PlusJakartaSans_600SemiBold',
    fontSize: 13,
  },
};

/** Stable pastel from a name string for avatars */
export function avatarColor(seed: string): string {
  const palette = ['#0B6B5F', '#1FA97A', '#2F6FED', '#C45C26', '#7A5AF8', '#B84D7A', '#3D8B8B'];
  let hash = 0;
  for (let i = 0; i < seed.length; i++) hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  return palette[Math.abs(hash) % palette.length];
}

export const theme = { colors, spacing, radii, shadows, typography, avatarColor };
export default theme;
