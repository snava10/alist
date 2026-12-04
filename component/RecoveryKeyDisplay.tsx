import React, { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import globalStyles from './Core/GlobalStyles';

/** How long a copied recovery key stays on the clipboard before it is cleared. */
export const RECOVERY_KEY_CLIPBOARD_CLEAR_MS = 30_000;

/**
 * One-time recovery-key display. The key is shown grouped, in text
 * the user can select. Tapping the key copies it to the clipboard;
 * the clipboard is cleared 30 seconds later, but only if it still
 * holds this key, so nothing the user copied afterwards is
 * touched. Tapping the button dismisses the dialog, after which
 * the caller must drop the display string. The key itself is never
 * logged or sent anywhere by this component.
 */
export default function RecoveryKeyDisplay({
  displayKey,
  heading,
  description,
  onDone,
}: {
  displayKey: string;
  heading: string;
  description: string;
  onDone: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const clearTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setCopied(false);
  }, [displayKey]);

  const handleCopy = async () => {
    try {
      await Clipboard.setStringAsync(displayKey);
      setCopied(true);
      if (clearTimerRef.current !== null) {
        clearTimeout(clearTimerRef.current);
      }
      // Intentionally not cleared on unmount: the clipboard must
      // still clear even if the dialog is dismissed right away.
      // The callback performs no state updates, so unmounting is
      // safe.
      clearTimerRef.current = setTimeout(() => {
        void (async () => {
          try {
            const current = await Clipboard.getStringAsync();
            if (current === displayKey) {
              await Clipboard.setStringAsync('');
            }
          } catch {
            // Clearing is best-effort: the key is still only in the
            // clipboard because the user copied it.
          }
        })();
      }, RECOVERY_KEY_CLIPBOARD_CLEAR_MS);
    } catch {
      // Clipboard unavailable: the key stays selectable so the user
      // can copy it manually.
    }
  };

  return (
    <View>
      <Text style={styles.heading}>{heading}</Text>
      <Text style={styles.description}>{description}</Text>
      <Pressable
        testID="recovery-key-copy-button"
        accessibilityLabel="Copy recovery key"
        onPress={handleCopy}
      >
        <Text testID="recovery-key-display" selectable style={styles.keyText}>
          {displayKey}
        </Text>
      </Pressable>
      <Text style={styles.copyHint}>
        Tap the key to copy it. The clipboard clears itself after 30 seconds.
      </Text>
      {copied ? (
        <Text testID="recovery-key-copied-message" style={styles.copiedMessage}>
          Copied to clipboard.
        </Text>
      ) : null}
      <Text style={styles.warning}>
        Write this key down somewhere safe, away from this device. It will not be shown again.
        Anyone who has it can open your vault. Do not email it or store it in plain text on this
        device.
      </Text>
      <Pressable
        testID="recovery-key-acknowledge-button"
        accessibilityLabel="I have saved my recovery key"
        style={[globalStyles.button, globalStyles.button.primary.main, styles.acknowledgeButton]}
        onPress={onDone}
      >
        <Text style={globalStyles.button.text.default}>I have saved my recovery key</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  heading: {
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
  keyText: {
    fontSize: 18,
    fontWeight: 'bold',
    textAlign: 'center',
    marginBottom: 8,
  },
  copyHint: {
    fontSize: 14,
    marginBottom: 8,
    textAlign: 'center',
    color: '#6e6e6e',
  },
  copiedMessage: {
    fontSize: 14,
    fontWeight: 'bold',
    marginBottom: 8,
    textAlign: 'center',
    color: '#2e7d32',
  },
  warning: {
    fontSize: 14,
    marginBottom: 24,
    textAlign: 'center',
  },
  acknowledgeButton: {
    marginVertical: 6,
  },
});
