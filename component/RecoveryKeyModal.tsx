import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import globalStyles from './Core/GlobalStyles';
import { useVaultContextOptional } from './Core/VaultContext';
import BottomDrawer from './BottomDrawer';
import RecoveryKeyDisplay from './RecoveryKeyDisplay';

/**
 * Recovery-key enrolment, shown from Settings while the vault is
 * unlocked. Generation happens only when the user taps the
 * generate button: generating re-issues the key and retires any
 * previous one, so merely opening this screen must not do it.
 * The generated key is shown once, through RecoveryKeyDisplay:
 * tapping it copies it to the clipboard, and tapping the button
 * dismisses the dialog. Closing before generation does nothing.
 */
export default function RecoveryKeyModal({
  visible,
  onClose,
  onDone,
}: {
  visible: boolean;
  onClose: () => void;
  onDone: () => void;
}) {
  const vault = useVaultContextOptional();
  const [displayKey, setDisplayKey] = useState<string | null>(null);
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleGenerate = async () => {
    if (!vault) {
      return;
    }
    setGenerating(true);
    setError(null);
    try {
      const display = await vault.enableRecoveryKey();
      setDisplayKey(display);
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : 'Recovery key could not be set up. Try again.'
      );
    } finally {
      setGenerating(false);
    }
  };

  const handleDone = () => {
    setDisplayKey(null);
    setError(null);
    onDone();
  };

  const handleClose = () => {
    setDisplayKey(null);
    setError(null);
    onClose();
  };

  const handleDismissAttempt = () => {
    // While the generated key is on screen, the hardware back
    // action and the backdrop must not discard it unseen.
    if (displayKey === null) {
      handleClose();
    }
  };

  return (
    <BottomDrawer
      testID="recovery-key-modal"
      visible={visible}
      onRequestClose={handleDismissAttempt}
      onBackdropPress={handleDismissAttempt}
    >
      {displayKey !== null ? (
        <RecoveryKeyDisplay
          displayKey={displayKey}
          heading="Save your recovery key"
          description="This is your recovery key. With it, and your sign-in, you can set a new master password if you forget this one. The previous recovery key, if any, no longer works."
          onDone={handleDone}
        />
      ) : (
        <View style={styles.intro}>
          <Text style={styles.title}>Recovery key</Text>
          <Text style={styles.body}>
            A recovery key lets you set a new master password if you forget it. It is a random key,
            shown once: write it down somewhere safe, away from this device. Anyone who has it can
            open your vault. Setting up a new key replaces any previous one, which then stops
            working.
          </Text>
          {error ? (
            <Text testID="recovery-key-modal-error" style={styles.error}>
              {error}
            </Text>
          ) : null}
          <Pressable
            testID="generate-recovery-key-button"
            accessibilityLabel="Generate recovery key"
            disabled={generating}
            style={[globalStyles.button, globalStyles.button.primary.main, styles.button]}
            onPress={handleGenerate}
          >
            <Text style={globalStyles.button.text.default}>
              {generating ? 'Generating…' : 'Generate recovery key'}
            </Text>
          </Pressable>
          <Pressable
            testID="recovery-key-modal-cancel-button"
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
  intro: {
    alignItems: 'center',
  },
  title: {
    fontSize: 20,
    fontWeight: 'bold',
    marginBottom: 8,
    textAlign: 'center',
  },
  body: {
    fontSize: 14,
    marginBottom: 16,
    textAlign: 'center',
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
  textButton: {
    alignSelf: 'flex-end',
    paddingVertical: 8,
    marginBottom: 8,
  },
});
