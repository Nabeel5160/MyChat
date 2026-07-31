import { WithSpringConfig } from 'react-native-reanimated';

export const springSnappy: WithSpringConfig = {
  damping: 16,
  stiffness: 220,
  mass: 0.7,
};

export const springSoft: WithSpringConfig = {
  damping: 18,
  stiffness: 140,
  mass: 0.85,
};
