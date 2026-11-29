import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import globalStyles from './Core/GlobalStyles';
import { useVaultContextOptional } from './Core/VaultContext';
import BottomDrawer from './BottomDrawer';
import RecoveryKeyDisplay from './RecoveryKeyDisplay';

const STRENGTH_LABELS = {
  weak: 'Weak',
  fair: 'Fair',
  good: 'Good',
  strong: 'Strong',
} as const;

const REQUIREMENTS = [
  { key: 'minLength', testId: 'requirement-min-length', label: 'At least 8 characters' },
  { key: 'uppercase', testId: 'requirement-uppercase', label: 'A capital letter (A–Z)' },
  { key: 'digit', testId: 'requirement-digit', label: 'A number (0–9)' },
  {
    key: 'special',
    testId: 'requirement-special',
    label: 'A special character (for example !, @, #)',
  },
] as const;

/**
 * Change-password form, shown from Settings while the vault is
 * unlocked. The current password is verified before anything is
 * written, and the new password must meet the same policy as a
 * newly created one. When a recovery key was set up, changing the
 * password re-issues it: the new key is shown once, through
 * RecoveryKeyDisplay, before this screen closes.
 */
export default function ChangePasswordModal({
  visible,
  onClose,
  onChanged,
}: {
  visible: boolean;
  onClose: () => void;
  onChanged: (recoveryKeyDisplay: string | null) => void;
}) {
  const vault = useVaultContextOptional();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [recoveryKeyDisplay, setRecoveryKeyDisplay] = useState<string | null>(null);

  const evaluation = vault?.evaluateMasterPassword(newPassword) ?? null;
  const passwordsMismatch = newPassword !== confirmPassword;
  const showMismatch = confirmPassword.length > 0 && passwordsMismatch;
  const canSubmit =
    currentPassword.length > 0 && (evaluation?.isValid ?? false) && !passwordsMismatch && !working;

  const resetForm = () => {
    setCurrentPassword('');
    setNewPassword('');
    setConfirmPassword('');
    setError(null);
    setRecoveryKeyDisplay(null);
  };

  const handleClose = () => {
    resetForm();
    onClose();
  };

  const handleSubmit = async () => {
    if (!vault || passwordsMismatch) {
      return;
    }
    setWorking(true);
    setError(null);
    try {
      const display = await vault.changeMasterPassword(currentPassword, newPassword);
      if (display !== null) {
        setRecoveryKeyDisplay(display);
      } else {
        resetForm();
        onChanged(null);
      }
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : 'The master password could not be changed.'
      );
    } finally {
      setWorking(false);
    }
  };

  const handleAcknowledged = () => {
    const display = recoveryKeyDisplay;
    resetForm();
    onChanged(display);
  };

  const requirementMet = (key: (typeof REQUIREMENTS)[number]['key']): boolean => {
    if (!evaluation) {
      return false;
    }
    switch (key) {
      case 'minLength':
        return evaluation.meetsMinLength;
      case 'uppercase':
        return evaluation.hasUppercase;
      case 'digit':
        return evaluation.hasDigit;
      case 'special':
        return evaluation.hasSpecial;
    }
  };

  const handleDismissAttempt = () => {
    // While a re-issued key is on screen, the hardware back action
    // and the backdrop must not discard it unseen.
    if (recoveryKeyDisplay === null) {
      handleClose();
    }
  };

  return (
    <BottomDrawer
      testID="change-password-modal"
      visible={visible}
      onRequestClose={handleDismissAttempt}
      onBackdropPress={handleDismissAttempt}
    >
      {recoveryKeyDisplay !== null ? (
        <RecoveryKeyDisplay
          displayKey={recoveryKeyDisplay}
          heading="Save your new recovery key"
          description="Your master password was changed. This is your new recovery key: the previous one no longer works. Save it before continuing — it will not be shown again."
          onDone={handleAcknowledged}
        />
      ) : (
        <View style={styles.form}>
          <Text style={styles.title}>Change master password</Text>
          <TextInput
            testID="current-password-input"
            style={styles.input}
            placeholder="Current master password"
            placeholderTextColor="#6e6e6e"
            secureTextEntry={!showPassword}
            autoCapitalize="none"
            autoCorrect={false}
            value={currentPassword}
            onChangeText={setCurrentPassword}
          />
          <TextInput
            testID="new-password-input"
            style={styles.input}
            placeholder="New master password"
            placeholderTextColor="#6e6e6e"
            secureTextEntry={!showPassword}
            autoCapitalize="none"
            autoCorrect={false}
            value={newPassword}
            onChangeText={setNewPassword}
          />
          <TextInput
            testID="confirm-new-password-input"
            style={styles.input}
            placeholder="Confirm new master password"
            placeholderTextColor="#6e6e6e"
            secureTextEntry={!showPassword}
            autoCapitalize="none"
            autoCorrect={false}
            value={confirmPassword}
            onChangeText={setConfirmPassword}
          />
          <Pressable
            testID="toggle-password-visibility"
            accessibilityLabel={showPassword ? 'Hide passwords' : 'Show passwords'}
            style={styles.textButton}
            onPress={() => setShowPassword(!showPassword)}
          >
            <Text>{showPassword ? 'Hide passwords' : 'Show passwords'}</Text>
          </Pressable>
          {evaluation ? (
            <View testID="change-password-requirements" style={styles.requirements}>
              {REQUIREMENTS.map((requirement) => (
                <Text
                  key={requirement.key}
                  testID={requirement.testId}
                  style={
                    requirementMet(requirement.key)
                      ? styles.requirementMet
                      : styles.requirementUnmet
                  }
                >
                  {requirementMet(requirement.key) ? '✓' : '○'} {requirement.label}
                </Text>
              ))}
              <Text testID="change-password-strength-label" style={styles.strengthLabel}>
                Strength: {STRENGTH_LABELS[evaluation.strength]}
              </Text>
            </View>
          ) : null}
          {showMismatch ? (
            <Text testID="password-mismatch-error" style={styles.error}>
              Passwords do not match.
            </Text>
          ) : null}
          {error ? (
            <Text testID="change-password-error" style={styles.error}>
              {error}
            </Text>
          ) : null}
          <Pressable
            testID="change-password-submit-button"
            accessibilityLabel="Change master password"
            disabled={!canSubmit}
            style={[globalStyles.button, globalStyles.button.primary.main, styles.button]}
            onPress={handleSubmit}
          >
            <Text style={globalStyles.button.text.default}>
              {working ? 'Changing…' : 'Change master password'}
            </Text>
          </Pressable>
          <Pressable
            testID="change-password-cancel-button"
            accessibilityLabel="Cancel"
            style={styles.textButton}
            onPress={handleClose}
          >
            <Text>Cancel</Text>
          </Pressable>
        </View>
      )}
    </BottomDrawer>
  );
}

const styles = StyleSheet.create({
  form: {
    alignSelf: 'stretch',
  },
  title: {
    fontSize: 20,
    fontWeight: 'bold',
    marginBottom: 8,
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
  strengthLabel: {
    fontSize: 14,
    fontWeight: 'bold',
    marginTop: 4,
  },
  error: {
    color: 'red',
    fontSize: 14,
    marginBottom: 8,
    textAlign: 'center',
  },
  button: {
    marginVertical: 6,
  },
});
