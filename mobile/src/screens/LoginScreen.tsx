import React, { useState } from 'react';
import {
  View,
  Text,
  TextInput,
  StyleSheet,
  ActivityIndicator,
  Platform,
  ScrollView,
} from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { KeyboardAwareScrollView } from 'react-native-keyboard-controller';
import { useAuthStore } from '../store/authStore';
import { PressScale } from '../components/PressScale';
import { colors, radii, spacing, typography } from '../theme/tokens';
import { APP_NAME, APP_TAGLINE } from '../theme/branding';

const LoginScreen: React.FC = () => {
  const [phoneNumber, setPhoneNumber] = useState('');
  const [password, setPassword] = useState('');
  const [otp, setOtp] = useState('');
  const [fullName, setFullName] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);

  const {
    isLoading,
    sendOtp,
    verifyOtp,
    login,
    clearError,
    lastOtp,
    signupStep,
    setSignupStep,
    setPendingOtp,
    pendingPhone,
    pendingOtp,
    resetSignup,
  } = useAuthStore();

  const handleSendOtp = async () => {
    clearError();
    setLocalError(null);
    if (!phoneNumber.trim() || phoneNumber.trim().length < 10) {
      setLocalError('Enter a valid phone number (min 10 digits), e.g. +923001234567');
      return;
    }
    try {
      const code = await sendOtp(phoneNumber.trim());
      if (code) setOtp(code);
      setLocalError(null);
    } catch (err: any) {
      setLocalError(useAuthStore.getState().error || err?.message || 'Cannot reach server');
    }
  };

  const handleContinueFromOtp = () => {
    clearError();
    setLocalError(null);
    const code = (otp || lastOtp || '').trim();
    if (!code || code.length < 4) {
      setLocalError('Enter the 6-digit OTP first');
      return;
    }
    setPendingOtp(code);
    setSignupStep('name');
  };

  const handleSubmitName = async () => {
    clearError();
    setLocalError(null);
    if (!fullName.trim()) {
      setLocalError('Please enter your full name');
      return;
    }
    const phone = pendingPhone || phoneNumber.trim();
    const code = pendingOtp || otp.trim() || lastOtp || '';
    try {
      await verifyOtp(phone, code, fullName.trim());
    } catch (err: any) {
      setLocalError(useAuthStore.getState().error || err?.message || 'Sign up failed');
    }
  };

  const handleLogin = async () => {
    clearError();
    setLocalError(null);
    if (!phoneNumber.trim() || !password.trim()) {
      setLocalError('Enter phone and password');
      return;
    }
    try {
      await login(phoneNumber.trim(), password);
    } catch {
      setLocalError('Login failed. New users: tap Create account / Use OTP (not password).');
    }
  };

  const Scroll = Platform.OS === 'web' ? ScrollView : KeyboardAwareScrollView;

  const shell = (children: React.ReactNode) => (
    <View style={styles.container}>
      <LinearGradient
        colors={['#D8F0E8', colors.canvas, '#F7FBFA']}
        style={StyleSheet.absoluteFill}
      />
      <Scroll contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
        {children}
      </Scroll>
    </View>
  );

  if (signupStep === 'name') {
    return shell(
      <>
        <Text style={styles.brand}>{APP_NAME}</Text>
        <Text style={styles.stepBadge}>Step 3 of 3</Text>
        <Text style={styles.title}>Your full name</Text>
        <Text style={styles.subtitle}>Enter the name your contacts will see.</Text>
        <Text style={styles.fieldLabel}>Full name</Text>
        <TextInput
          style={styles.input}
          placeholder="e.g. Ali Khan"
          placeholderTextColor={colors.textSecondary}
          value={fullName}
          onChangeText={setFullName}
          editable={!isLoading}
          autoFocus
        />
        <PressScale
          style={[styles.button, isLoading && styles.buttonDisabled]}
          onPress={handleSubmitName}
          disabled={isLoading}
        >
          {isLoading ? (
            <ActivityIndicator color="white" />
          ) : (
            <Text style={styles.buttonText}>Finish & enter chat</Text>
          )}
        </PressScale>
        {localError ? <Text style={styles.errorText}>{localError}</Text> : null}
        <PressScale onPress={() => setSignupStep('otp')} disabled={isLoading}>
          <Text style={styles.linkText}>Back to OTP</Text>
        </PressScale>
      </>
    );
  }

  if (signupStep === 'otp') {
    return shell(
      <>
        <Text style={styles.brand}>{APP_NAME}</Text>
        <Text style={styles.stepBadge}>Step 2 of 3</Text>
        <Text style={styles.title}>Enter OTP</Text>
        <Text style={styles.subtitle}>
          Sent to {pendingPhone || phoneNumber}
          {lastOtp ? `\n\nDev OTP: ${lastOtp}` : ''}
        </Text>
        <Text style={styles.fieldLabel}>OTP code</Text>
        <TextInput
          style={styles.input}
          placeholder="6-digit OTP"
          placeholderTextColor={colors.textSecondary}
          value={otp}
          onChangeText={setOtp}
          keyboardType="number-pad"
          maxLength={6}
          editable={!isLoading}
          autoFocus
        />
        <PressScale
          style={[styles.button, isLoading && styles.buttonDisabled]}
          onPress={handleContinueFromOtp}
          disabled={isLoading}
        >
          <Text style={styles.buttonText}>Continue to full name</Text>
        </PressScale>
        {localError ? <Text style={styles.errorText}>{localError}</Text> : null}
        <PressScale onPress={resetSignup} disabled={isLoading}>
          <Text style={styles.linkText}>Back to phone</Text>
        </PressScale>
      </>
    );
  }

  return shell(
    <>
      <Text style={styles.brand}>{APP_NAME}</Text>
      <Text style={styles.tagline}>{APP_TAGLINE}</Text>
      <Text style={styles.stepBadge}>Step 1 of 3</Text>
      <Text style={styles.title}>Welcome in</Text>
      <Text style={styles.subtitle}>Enter your phone number to create an account with OTP.</Text>

      <Text style={styles.fieldLabel}>Phone number</Text>
      <TextInput
        style={styles.input}
        placeholder="e.g. +923001234567"
        placeholderTextColor={colors.textSecondary}
        value={phoneNumber}
        onChangeText={setPhoneNumber}
        keyboardType="phone-pad"
        editable={!isLoading}
      />

      <PressScale
        style={[styles.button, isLoading && styles.buttonDisabled]}
        onPress={handleSendOtp}
        disabled={isLoading}
      >
        {isLoading ? (
          <ActivityIndicator color="white" />
        ) : (
          <Text style={styles.buttonText}>Create account / Use OTP</Text>
        )}
      </PressScale>

      <Text style={styles.orText}>or login with password</Text>

      <TextInput
        style={styles.input}
        placeholder="Password (existing accounts only)"
        placeholderTextColor={colors.textSecondary}
        value={password}
        onChangeText={setPassword}
        secureTextEntry
        editable={!isLoading}
      />

      <PressScale
        style={[styles.secondaryButton, isLoading && styles.buttonDisabled]}
        onPress={handleLogin}
        disabled={isLoading}
      >
        {isLoading ? (
          <ActivityIndicator color={colors.primary} />
        ) : (
          <Text style={styles.secondaryButtonText}>Login with password</Text>
        )}
      </PressScale>

      {localError ? <Text style={styles.errorText}>{localError}</Text> : null}
    </>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.canvas },
  scroll: {
    flexGrow: 1,
    justifyContent: 'center',
    paddingHorizontal: spacing.xl,
    paddingVertical: 48,
  },
  brand: {
    ...typography.brand,
    color: colors.primary,
    textAlign: 'center',
    marginBottom: 4,
  },
  tagline: {
    ...typography.subtitle,
    color: colors.textSecondary,
    textAlign: 'center',
    marginBottom: spacing.xl,
  },
  stepBadge: {
    alignSelf: 'center',
    overflow: 'hidden',
    backgroundColor: colors.surface,
    color: colors.primary,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: radii.full,
    marginBottom: 12,
    ...typography.caption,
  },
  title: {
    ...typography.title,
    color: colors.text,
    textAlign: 'center',
    marginBottom: 8,
  },
  subtitle: {
    ...typography.body,
    color: colors.textSecondary,
    marginBottom: 28,
    textAlign: 'center',
    lineHeight: 22,
  },
  fieldLabel: {
    ...typography.label,
    color: colors.primary,
    marginBottom: 6,
  },
  input: {
    backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    borderRadius: radii.md,
    paddingHorizontal: 16,
    paddingVertical: 14,
    marginBottom: 14,
    ...typography.body,
    color: colors.text,
  },
  button: {
    backgroundColor: colors.primary,
    borderRadius: radii.md,
    paddingVertical: 16,
    alignItems: 'center',
    marginTop: 8,
  },
  buttonDisabled: { opacity: 0.6 },
  buttonText: { ...typography.label, color: colors.textInverse, fontSize: 16 },
  linkText: {
    ...typography.body,
    color: colors.primary,
    textAlign: 'center',
    marginTop: 18,
  },
  orText: {
    textAlign: 'center',
    color: colors.textSecondary,
    marginVertical: 16,
    ...typography.caption,
  },
  secondaryButton: {
    borderWidth: 1.5,
    borderColor: colors.primary,
    borderRadius: radii.md,
    paddingVertical: 14,
    alignItems: 'center',
    backgroundColor: colors.surface,
  },
  secondaryButtonText: { ...typography.label, color: colors.primary, fontSize: 16 },
  errorText: {
    color: colors.danger,
    textAlign: 'center',
    marginTop: 16,
    ...typography.body,
  },
});

export default LoginScreen;
