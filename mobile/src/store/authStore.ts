import { create } from 'zustand';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { apiService } from '../services/api';
import { bootstrapE2EKeys, replenishPreKeysIfNeeded } from '../crypto';

export interface User {
  id: string;
  phoneNumber: string;
  fullName: string;
  status?: string;
  profilePictureUrl?: string;
  lastSeenAt?: string;
  createdAt: string;
  isPhoneVerified?: boolean;
}

export type SignupStep = 'phone' | 'otp' | 'name';

interface AuthStore {
  user: User | null;
  token: string | null;
  isLoading: boolean;
  error: string | null;
  lastOtp: string | null;
  signupStep: SignupStep;
  pendingPhone: string;
  pendingOtp: string;

  setSignupStep: (step: SignupStep) => void;
  setPendingPhone: (phone: string) => void;
  setPendingOtp: (otp: string) => void;
  sendOtp: (phone: string) => Promise<string | null>;
  verifyOtp: (phone: string, otp: string, fullName: string) => Promise<void>;
  login: (phone: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  restoreToken: () => Promise<void>;
  updateProfile: (name: string, status?: string, profilePictureUrl?: string) => Promise<void>;
  clearError: () => void;
  resetSignup: () => void;
}

const mapUser = (raw: any, fallbackPhone?: string, fallbackName?: string): User => ({
  id: String(raw?.id ?? raw?.Id ?? ''),
  phoneNumber: raw?.phoneNumber ?? raw?.PhoneNumber ?? fallbackPhone ?? '',
  fullName: raw?.fullName ?? raw?.FullName ?? fallbackName ?? fallbackPhone ?? '',
  status: raw?.status ?? raw?.Status,
  profilePictureUrl: raw?.profilePictureUrl ?? raw?.ProfilePictureUrl,
  lastSeenAt: raw?.lastSeenAt ?? raw?.LastSeenAt,
  createdAt: raw?.createdAt ?? raw?.CreatedAt ?? new Date().toISOString(),
  isPhoneVerified: raw?.isPhoneVerified ?? raw?.IsPhoneVerified,
});

export const useAuthStore = create<AuthStore>((set, get) => ({
  user: null,
  token: null,
  isLoading: false,
  error: null,
  lastOtp: null,
  signupStep: 'phone',
  pendingPhone: '',
  pendingOtp: '',

  setSignupStep: (step) => set({ signupStep: step }),
  setPendingPhone: (phone) => set({ pendingPhone: phone }),
  setPendingOtp: (otp) => set({ pendingOtp: otp }),
  resetSignup: () =>
    set({ signupStep: 'phone', pendingPhone: '', pendingOtp: '', lastOtp: null, error: null }),

  sendOtp: async (phone: string) => {
    set({ isLoading: true, error: null });
    try {
      const response = await apiService.sendOtp(phone);
      const otp = response.data?.otp ?? null;
      set({
        isLoading: false,
        lastOtp: otp,
        pendingPhone: phone,
        signupStep: 'otp',
      });
      return otp;
    } catch (error: any) {
      const errorMessage =
        error.response?.data?.message || error.message || 'Failed to send OTP';
      set({ isLoading: false, error: errorMessage });
      throw error;
    }
  },

  verifyOtp: async (phone: string, otp: string, fullName: string) => {
    set({ isLoading: true, error: null });
    try {
      const response = await apiService.verifyOtp(phone, otp, fullName);
      if (!response.data?.success || !response.data?.token) {
        throw new Error(response.data?.message || 'OTP verification failed');
      }

      const token = response.data.token as string;
      const refreshToken = (response.data.refreshToken as string) || null;
      const user = mapUser(response.data.user, phone, fullName);

      await AsyncStorage.setItem('authToken', token);
      if (refreshToken) await AsyncStorage.setItem('refreshToken', refreshToken);
      await AsyncStorage.setItem('user', JSON.stringify(user));
      set({
        isLoading: false,
        token,
        user,
        lastOtp: null,
        signupStep: 'phone',
        pendingPhone: '',
        pendingOtp: '',
      });
      bootstrapE2EKeys().catch((e) => console.warn('E2E bootstrap failed', e));
    } catch (error: any) {
      const errorMessage =
        error.response?.data?.message || error.message || 'Failed to verify OTP';
      set({ isLoading: false, error: errorMessage });
      throw error;
    }
  },

  login: async (phone: string, password: string) => {
    set({ isLoading: true, error: null });
    try {
      const response = await apiService.login(phone, password);
      if (!response.data?.success || !response.data?.token) {
        throw new Error(response.data?.message || 'Login failed');
      }

      const token = response.data.token as string;
      const refreshToken = (response.data.refreshToken as string) || null;
      const user = mapUser(response.data.user, phone);

      await AsyncStorage.setItem('authToken', token);
      if (refreshToken) await AsyncStorage.setItem('refreshToken', refreshToken);
      await AsyncStorage.setItem('user', JSON.stringify(user));
      set({ isLoading: false, token, user });
      bootstrapE2EKeys().catch((e) => console.warn('E2E bootstrap failed', e));
    } catch (error: any) {
      const errorMessage =
        error.response?.data?.message || error.message || 'Login failed';
      set({ isLoading: false, error: errorMessage });
      throw error;
    }
  },

  logout: async () => {
    try {
      const refreshToken = await AsyncStorage.getItem('refreshToken');
      await apiService.logout(refreshToken).catch(() => undefined);
    } finally {
      await AsyncStorage.multiRemove(['authToken', 'refreshToken', 'user']);
      set({ user: null, token: null, signupStep: 'phone' });
    }
  },

  restoreToken: async () => {
    set({ isLoading: true });
    try {
      const token = await AsyncStorage.getItem('authToken');
      const userJson = await AsyncStorage.getItem('user');
      const user = userJson ? JSON.parse(userJson) : null;
      if (!token) {
        set({ isLoading: false, token: null, user: null });
        return;
      }
      set({ token, user });
      try {
        const me = await apiService.getMe();
        const fresh = mapUser(me.data, user?.phoneNumber, user?.fullName);
        await AsyncStorage.setItem('user', JSON.stringify(fresh));
        set({ isLoading: false, token, user: fresh });
        bootstrapE2EKeys()
          .then(() => replenishPreKeysIfNeeded())
          .catch((e) => console.warn('E2E bootstrap failed', e));
      } catch {
        // Try refresh once before forcing re-login
        const refreshToken = await AsyncStorage.getItem('refreshToken');
        if (refreshToken) {
          try {
            const refreshed = await apiService.refresh(refreshToken);
            if (refreshed.data?.success && refreshed.data?.token) {
              await AsyncStorage.setItem('authToken', refreshed.data.token);
              if (refreshed.data.refreshToken) {
                await AsyncStorage.setItem('refreshToken', refreshed.data.refreshToken);
              }
              const me = await apiService.getMe();
              const fresh = mapUser(me.data, user?.phoneNumber, user?.fullName);
              await AsyncStorage.setItem('user', JSON.stringify(fresh));
              set({ isLoading: false, token: refreshed.data.token, user: fresh });
              bootstrapE2EKeys()
                .then(() => replenishPreKeysIfNeeded())
                .catch((e) => console.warn('E2E bootstrap failed', e));
              return;
            }
          } catch {
            /* fall through */
          }
        }
        await AsyncStorage.multiRemove(['authToken', 'refreshToken', 'user']);
        set({ isLoading: false, token: null, user: null });
      }
    } catch {
      set({ isLoading: false });
    }
  },

  updateProfile: async (name: string, status?: string, profilePictureUrl?: string) => {
    set({ isLoading: true, error: null });
    try {
      await apiService.updateProfile(name, status || '', profilePictureUrl);
      const prev = get().user;
      const updated = prev
        ? {
            ...prev,
            fullName: name,
            status,
            ...(profilePictureUrl !== undefined
              ? { profilePictureUrl }
              : {}),
          }
        : null;
      if (updated) {
        await AsyncStorage.setItem('user', JSON.stringify(updated));
      }
      set({ isLoading: false, user: updated });
    } catch (error: any) {
      const errorMessage =
        error.response?.data?.message || error.message || 'Failed to update profile';
      set({ isLoading: false, error: errorMessage });
      throw error;
    }
  },

  clearError: () => set({ error: null }),
}));
