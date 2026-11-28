import React, { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import globalStyles from './Core/GlobalStyles';
import { useVaultContext } from './Core/VaultContext';

const STRENGTH_LABELS = {
  weak: 'Weak',
  fair: 'Fair',
  good: 'Good',
  strong: 'Strong',
} as const;

const STRENGTH_SEGMENTS = {
  weak: 1,
  fair: 2,
  good: 3,
  strong: 4,
} as const;

const STRENGTH_SEGMENT_STYLES = {
  weak: 'strengthSegmentWeak',
  fair: 'strengthSegmentFair',
  good: 'strengthSegmentGood',
  strong: 'strengthSegmentStrong',
} as const;

/**
 * Vault lock screen. With no vault profile yet, it is the master
 * password setup screen: the password must meet the policy
 * (8+ characters with a capital letter, a number, and a special
 * character), the confirmation must match, and a strength indicator
 * encourages a longer, more varied password. The policy is also
 * enforced when the profile is created, so a weak password cannot
 * slip in through any other path; profiles created before the policy
 * still unlock with their original password. A failed unlock falls
 * back to retrying here, and the vault stays locked with no items
 * visible. Copy states plainly that a forgotten master password
 * cannot be recovered, because there is no reset or backdoor.
 *
 * There is no biometric unlock button: when biometric unlock is
 * enabled, the system prompt is shown automatically once per lock
 * session, as soon as the lock screen appears. A failed or cancelled
 * prompt is not retried automatically; the password form remains.
 * If the user starts typing a password first, no automatic prompt
 * appears for that lock session.
 */
export default function LockScreen() {
  const vault = useVaultContext();
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  const isSetup = vault.needsSetup === true;
  const title = isSetup ? 'Create your vault password' : 'Unlock your vault';
  const evaluation = isSetup ? vault.evaluateMasterPassword(password) : null;
  const passwordsMismatch = password !== confirmPassword;
  const showMismatch = isSetup && confirmPassword.length > 0 && passwordsMismatch;
  const canSubmit = isSetup
    ? (evaluation?.isValid ?? false) && !passwordsMismatch
    : password.length > 0;

  const clearForm = () => {
    setPassword('');
    setConfirmPassword('');
  };

  const handleUnlock = async () => {
    if (isSetup && passwordsMismatch) {
      return;
    }
    const ok = await vault.unlockWithPassword(password);
    if (ok) {
      clearForm();
    }
  };

  const handleBiometricUnlock = async () => {
    const ok = await vault.unlockWithBiometrics();
    if (ok) {
      clearForm();
    }
  };

  // Automatic biometric prompt, once per lock session. The ref
  // survives re-renders (including the provider's availability load
  // flipping biometricAvailable from false to true) and resets when
  // the vault unlocks, so the next lock prompts again. It never fires
  // while a password unlock is in flight, after a failed or cancelled
  // prompt, or once the user has started typing a password.
  const biometricPromptAttemptedRef = useRef(false);
  useEffect(() => {
    if (!vault.locked) {
      biometricPromptAttemptedRef.current = false;
      return;
    }
    if (biometricPromptAttemptedRef.current || vault.unlocking || !vault.biometricAvailable) {
      return;
    }
    if (password.length > 0) {
      biometricPromptAttemptedRef.current = true;
      return;
    }
    biometricPromptAttemptedRef.current = true;
    void handleBiometricUnlock();
    // handleBiometricUnlock is intentionally not a dep: it is
    // recreated every render, and the ref above is the once-per-
    // session guard.
  }, [vault.locked, vault.biometricAvailable, vault.unlocking, password]);

  const requirements = evaluation
    ? [
        {
          key: 'minLength',
          testId: 'requirement-min-length',
          label: 'At least 8 characters',
          met: evaluation.meetsMinLength,
        },
        {
          key: 'uppercase',
          testId: 'requirement-uppercase',
          label: 'A capital letter (A–Z)',
          met: evaluation.hasUppercase,
        },
        {
          key: 'digit',
          testId: 'requirement-digit',
          label: 'A number (0–9)',
          met: evaluation.hasDigit,
        },
        {
          key: 'special',
          testId: 'requirement-special',
          label: 'A special character (for example !, @, #)',
          met: evaluation.hasSpecial,
        },
      ]
    : [];

  const strengthHint =
    evaluation?.strength === 'strong'
      ? 'Strong password. Keep it somewhere safe — it cannot be recovered.'
      : evaluation?.strength === 'good'
        ? 'Good. A longer password would be even stronger.'
        : 'A longer password with more kinds of characters is stronger.';

  return (
    <View testID="lock-screen" style={styles.container}>
      <Text style={styles.title}>{title}</Text>
      <Text style={styles.description}>
        {isSetup
          ? 'Choose a master password to protect your vault. It cannot be recovered if you forget it — there is no reset.'
          : 'Your vault is locked. The master password unlocks it on this device only.'}
      </Text>
      <TextInput
        testID="master-password-input"
        style={styles.input}
        placeholder="Master password"
        placeholderTextColor="#6e6e6e"
        secureTextEntry={!showPassword}
        autoCapitalize="none"
        autoCorrect={false}
        value={password}
        onChangeText={setPassword}
      />
      {isSetup ? (
        <TextInput
          testID="confirm-master-password-input"
          style={styles.input}
          placeholder="Confirm master password"
          placeholderTextColor="#6e6e6e"
          secureTextEntry={!showPassword}
          autoCapitalize="none"
          autoCorrect={false}
          value={confirmPassword}
          onChangeText={setConfirmPassword}
        />
      ) : null}
      <Pressable
        testID="toggle-password-visibility"
        accessibilityLabel={showPassword ? 'Hide password' : 'Show password'}
        style={styles.textButton}
        onPress={() => setShowPassword(!showPassword)}
      >
        <Text>{showPassword ? 'Hide password' : 'Show password'}</Text>
      </Pressable>
      {isSetup && evaluation ? (
        <View testID="master-password-requirements" style={styles.requirements}>
          {requirements.map((requirement) => (
            <Text
              key={requirement.key}
              testID={requirement.testId}
              style={requirement.met ? styles.requirementMet : styles.requirementUnmet}
            >
              {requirement.met ? '✓' : '○'} {requirement.label}
            </Text>
          ))}
        </View>
      ) : null}
      {isSetup && evaluation ? (
        <View testID="password-strength-indicator" style={styles.strengthContainer}>
          <Text testID="password-strength-label" style={styles.strengthLabel}>
            Strength: {STRENGTH_LABELS[evaluation.strength]}
          </Text>
          <View style={styles.strengthBar}>
            {[0, 1, 2, 3].map((index) => (
              <View
                key={index}
                testID={`password-strength-segment-${index}`}
                style={[
                  styles.strengthSegment,
                  index < STRENGTH_SEGMENTS[evaluation.strength]
                    ? styles[STRENGTH_SEGMENT_STYLES[evaluation.strength]]
                    : styles.strengthSegmentEmpty,
                ]}
              />
            ))}
          </View>
          <Text testID="password-strength-hint" style={styles.hint}>
            {strengthHint}
          </Text>
        </View>
      ) : null}
      {showMismatch ? (
        <Text testID="setup-error" style={styles.error}>
          Passwords do not match.
        </Text>
      ) : null}
      {vault.unlockError ? (
        <Text testID="lock-error" style={styles.error}>
          {vault.unlockError}
        </Text>
      ) : null}
      <Pressable
        testID="unlock-button"
        accessibilityLabel={isSetup ? 'Create vault password' : 'Unlock vault'}
        disabled={vault.unlocking || !canSubmit}
        style={[globalStyles.button, globalStyles.button.primary.main, styles.unlockButton]}
        onPress={handleUnlock}
      >
        <Text style={globalStyles.button.text.default}>
          {vault.unlocking
            ? isSetup
              ? 'Creating…'
              : 'Unlocking…'
            : isSetup
              ? 'Create vault password'
              : 'Unlock'}
        </Text>
      </Pressable>
      <Text style={styles.warning}>
        If you forget your master password, your vault cannot be recovered. There is no password
        reset.
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    justifyContent: 'center',
    padding: 24,
    backgroundColor: '#fff',
  },
  title: {
    fontSize: 24,
    fontWeight: 'bold',
    marginBottom: 8,
    textAlign: 'center',
  },
  description: {
    fontSize: 16,
    marginBottom: 24,
    textAlign: 'center',
  },
  input: {
    height: 48,
    borderWidth: 1,
    borderColor: 'gray',
    borderRadius: 5,
    paddingLeft: 7,
    fontSize: 18,
    marginBottom: 8,
  },
  textButton: {
    alignSelf: 'flex-end',
    paddingVertical: 8,
    marginBottom: 8,
  },
  requirements: {
    alignSelf: 'stretch',
    marginBottom: 8,
  },
  requirementMet: {
    fontSize: 14,
    color: '#2e7d32',
    marginVertical: 2,
  },
  requirementUnmet: {
    fontSize: 14,
    color: '#6e6e6e',
    marginVertical: 2,
  },
  strengthContainer: {
    alignSelf: 'stretch',
    marginBottom: 8,
  },
  strengthLabel: {
    fontSize: 14,
    fontWeight: 'bold',
    marginBottom: 4,
  },
  strengthBar: {
    flexDirection: 'row',
    marginVertical: 4,
  },
  strengthSegment: {
    flex: 1,
    height: 8,
    borderRadius: 4,
    marginRight: 4,
  },
  strengthSegmentEmpty: {
    backgroundColor: '#e0e0e0',
  },
  strengthSegmentWeak: {
    backgroundColor: '#d32f2f',
  },
  strengthSegmentFair: {
    backgroundColor: '#ed6c02',
  },
  strengthSegmentGood: {
    backgroundColor: '#1976d2',
  },
  strengthSegmentStrong: {
    backgroundColor: '#2e7d32',
  },
  hint: {
    fontSize: 13,
    color: '#6e6e6e',
  },
  error: {
    color: 'red',
    fontSize: 14,
    marginBottom: 8,
    textAlign: 'center',
  },
  unlockButton: {
    marginVertical: 6,
  },
  warning: {
    fontSize: 14,
    marginTop: 24,
    textAlign: 'center',
  },
});
