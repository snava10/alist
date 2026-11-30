import React from 'react';
import { KeyboardAvoidingView, Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import globalStyles from './Core/GlobalStyles';

/**
 * Bottom drawer: the single popup chrome for the app. The sheet is
 * 80% of the screen height and slides up from the bottom, with
 * rounded top corners and a drag handle; tapping the dimmed
 * backdrop dismisses it unless the caller supplies a backdrop
 * handler that says otherwise (used while a one-time recovery key
 * is on screen). The handle is visual only — there is no drag
 * gesture; the hardware back action and the backdrop are the
 * dismiss paths, plus whatever buttons the content provides.
 *
 * Keyboard handling: the sheet sits in a KeyboardAvoidingView
 * using the `height` behaviour, which shrinks the available height
 * when the keyboard opens instead of pushing the sheet off the
 * top of the screen, and the sheet content scrolls. Together the
 * 80% height and the shrinking keep textboxes above the keyboard
 * and reachable by scrolling. `keyboardShouldPersistTaps` keeps
 * taps working while the keyboard is open.
 */
export default function BottomDrawer({
  visible,
  onRequestClose,
  onBackdropPress,
  testID,
  children,
}: {
  visible: boolean;
  onRequestClose: () => void;
  onBackdropPress?: (() => void) | undefined;
  testID?: string | undefined;
  children: React.ReactNode;
}) {
  const backdropTestId = testID ? `${testID}-backdrop` : 'bottom-drawer-backdrop';
  const sheetTestId = testID ? `${testID}-sheet` : 'bottom-drawer-sheet';
  const handleTestId = testID ? `${testID}-handle` : 'bottom-drawer-handle';
  const keyboardAvoidingTestId = testID
    ? `${testID}-keyboard-avoiding`
    : 'bottom-drawer-keyboard-avoiding';
  const scrollTestId = testID ? `${testID}-scroll` : 'bottom-drawer-scroll';

  return (
    <Modal
      animationType="slide"
      transparent={true}
      visible={visible}
      onRequestClose={onRequestClose}
      {...(testID ? { testID } : {})}
    >
      <KeyboardAvoidingView
        testID={keyboardAvoidingTestId}
        behavior="height"
        style={styles.keyboardAvoiding}
      >
        <View style={globalStyles.drawerBackdrop}>
          <Pressable
            testID={backdropTestId}
            accessibilityLabel="Dismiss"
            style={StyleSheet.absoluteFill}
            onPress={onBackdropPress ?? onRequestClose}
          />
          <View testID={sheetTestId} style={globalStyles.drawerSheet}>
            <View testID={handleTestId} style={globalStyles.drawerHandle} />
            <ScrollView
              testID={scrollTestId}
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}
              style={styles.scroll}
              contentContainerStyle={styles.scrollContent}
            >
              {children}
            </ScrollView>
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  keyboardAvoiding: {
    flex: 1,
  },
  scroll: {
    flex: 1,
  },
  scrollContent: {
    flexGrow: 1,
  },
});
