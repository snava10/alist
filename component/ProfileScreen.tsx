import React, { useEffect, useState } from 'react';
import auth from '@react-native-firebase/auth';
import AuthenticationComponent from './Login/AuthenticationComponent';
import { View, Text, Pressable, ScrollView, StyleSheet, Switch } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import ConfirmationModal from './ConfirmationModal';
import { FirebaseAuthTypes } from '@react-native-firebase/auth';
import { deleteVaultItems } from './Core/Storage';
import { useVaultContextOptional } from './Core/VaultContext';
import { exportItemsToCsv } from './Core/CsvExport';
import analytics from '@react-native-firebase/analytics';

const AUTO_LOCK_OPTIONS = [
  { label: '1 min', ms: 60_000, testID: 'auto-lock-1m' },
  { label: '5 min', ms: 300_000, testID: 'auto-lock-5m' },
  { label: '15 min', ms: 900_000, testID: 'auto-lock-15m' },
] as const;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export default function ProfileScreen({ route }: any) {
  const [user, setUser] = useState(route.params.user);
  const [isLoggedIn, setIsLoggedIn] = useState(false);
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [modalMessage, setModalMessage] = useState(
    'Deleting your account will remove your credentials and all backups. The data will still be available in your phone. Do you wish to proceed?'
  );
  const [showExportModal, setShowExportModal] = useState(false);
  const [exportStatus, setExportStatus] = useState('');
  const [isExporting, setIsExporting] = useState(false);
  const [biometricStatus, setBiometricStatus] = useState('');
  const [autoLockOpen, setAutoLockOpen] = useState(false);

  const vault = useVaultContextOptional();
  const selectedAutoLockLabel = AUTO_LOCK_OPTIONS.find(
    (option) => option.ms === vault?.autoLockMs
  )?.label;

  const migrationReport = vault?.migrationReport;
  // The legacy plaintext export was a safety net while migration was
  // incomplete. Hide the Export section once migration reports no
  // pending items; it stays visible while migration has not run,
  // failed, or still has pending items. This reads the report the
  // provider already exposes; no vault or migration logic changes.
  const showLegacyExport = !migrationReport || migrationReport.pending > 0;

  const insets = useSafeAreaInsets();

  useEffect(() => {
    setIsLoggedIn(user && !user.isAnonymous);
  });

  let displayName = user?.displayName;
  if (!displayName && user?.providerData) {
    for (const userInfo of user.providerData) {
      displayName = userInfo.displayName;
      if (displayName) {
        break;
      }
    }
  }

  return (
    <View
      style={[
        styles.root,
        {
          paddingTop: insets.top,
          paddingBottom: insets.bottom,
          paddingLeft: insets.left,
          paddingRight: insets.right,
        },
      ]}
    >
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
      >
        <Text style={styles.title}>Settings</Text>
        <Text style={styles.sectionTitle}>Profile</Text>
        <View style={styles.card}>
          <SettingsRow
            label="Name"
            value={displayName ?? ''}
            showDivider={Boolean(__DEV__ && user?.uid)}
          />
          {__DEV__ && user?.uid ? (
            <Text style={styles.debugText}>{`Debug UID: ${user.uid}`}</Text>
          ) : null}
        </View>
        {showLegacyExport ? (
          <>
            <View style={styles.card}>
              <SettingsRow
                label="Export"
                value="Backup Old"
                disabled={isExporting}
                onPress={() => {
                  setShowExportModal(true);
                }}
              />
            </View>
            {exportStatus ? (
              <Text testID="export-status" style={styles.statusText}>
                {exportStatus}
              </Text>
            ) : null}
          </>
        ) : null}
        {vault && vault.locked === false ? (
          <>
            <Text style={styles.sectionTitle}>Security</Text>
            <View style={styles.card}>
              <SettingsRow
                label="Biometric unlock"
                toggleValue={vault.biometricAvailable}
                testID="biometric-toggle-button"
                showDivider
                accessibilityLabel={
                  vault.biometricAvailable ? 'Disable biometric unlock' : 'Enable biometric unlock'
                }
                onToggle={async (enabled) => {
                  try {
                    if (enabled) {
                      await vault.enableBiometrics();
                      setBiometricStatus('Biometric unlock enabled.');
                    } else {
                      await vault.disableBiometrics();
                      setBiometricStatus('Biometric unlock disabled.');
                    }
                  } catch {
                    setBiometricStatus(
                      'Could not change biometric unlock. Try your master password on the lock screen.'
                    );
                  }
                }}
              />
              <SettingsRow
                label="Auto-lock after"
                value={selectedAutoLockLabel}
                testID="auto-lock-dropdown"
                accessibilityLabel={`Auto-lock after, currently ${selectedAutoLockLabel ?? 'unset'}`}
                onPress={() => setAutoLockOpen((open) => !open)}
                showDivider={autoLockOpen}
              />
              {autoLockOpen
                ? AUTO_LOCK_OPTIONS.map((option, index, options) => (
                    <SettingsRow
                      key={option.testID}
                      label={option.label}
                      value={vault.autoLockMs === option.ms ? '✓' : undefined}
                      testID={option.testID}
                      accessibilityLabel={`Auto-lock after ${option.label}`}
                      onPress={() => {
                        vault.setAutoLockMs(option.ms);
                        setAutoLockOpen(false);
                      }}
                      showDivider={index < options.length - 1}
                    />
                  ))
                : null}
            </View>
            {biometricStatus ? (
              <Text testID="biometric-status" style={styles.statusText}>
                {biometricStatus}
              </Text>
            ) : null}
          </>
        ) : null}
      </ScrollView>

      <View
        style={
          isLoggedIn
            ? {
                flex: 0.2,
                flexDirection: 'row',
              }
            : {
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }
        }
      >
        <AuthenticationComponent
          isLoggedIn={isLoggedIn}
          successCallbackFn={() => {
            setUser(auth().currentUser);
          }}
          logOutFn={() => {
            vault?.lock();
            setIsLoggedIn(false);
            auth().signOut();
            setUser(null);
          }}
          authProviders={{
            google: true,
            apple: true,
            allowAnonymous: false,
          }}
          deleteAccountFn={() => {
            console.log('deleting account');
            setShowDeleteModal(true);
            console.log(showDeleteModal);
          }}
        ></AuthenticationComponent>
      </View>
      {isLoggedIn && showDeleteModal ? (
        <ConfirmationModal
          message={modalMessage}
          visible={showDeleteModal}
          acceptCallbackFn={() => {
            if (vault?.disableBiometrics) {
              vault.disableBiometrics().catch(() => {
                // Biometric cleanup is best-effort; account deletion
                // continues below and the profile is removed with it.
              });
            }
            vault?.lock();
            auth()
              .currentUser?.getIdToken(true)
              .then(() => {
                const currentUser = auth().currentUser as FirebaseAuthTypes.User;
                deleteVaultItems(currentUser.uid).then((deletedCount) => {
                  console.log(`Deleted ${deletedCount} documents`);
                  currentUser
                    .delete()
                    .then((response) => {
                      console.log('Response', response);
                      setShowDeleteModal(false);
                      setUser(null);
                      setIsLoggedIn(false);
                      analytics()
                        .logEvent('user_delete', {
                          uid: currentUser.uid,
                          provider: currentUser.providerId,
                          displayName: currentUser.displayName ?? '',
                        })
                        .then((_) => console.log('delete user logged'))
                        .catch((_) => console.log('delete user log failed'));
                    })
                    .catch((reason: Error) => {
                      if (reason.message.includes('auth/requires-recent-login')) {
                        analytics()
                          .logEvent('user_delete_error', {
                            uid: currentUser.uid,
                            provider: currentUser.providerId,
                            displayName: currentUser.displayName ?? '',
                          })
                          .then((_) => console.log('delete user error logged'))
                          .catch((_) => console.log('delete user error log failed'));
                        setModalMessage(
                          `${reason.message} \n. Please logout, login and try deleting your account again.`
                        );
                      }
                      console.log('Error', reason);
                    });
                });
              });
          }}
          rejectCallbackFn={() => {
            setShowDeleteModal(false);
          }}
          hideModalFn={() => {
            setShowDeleteModal(false);
          }}
          item={null}
        ></ConfirmationModal>
      ) : (
        <></>
      )}
      {isLoggedIn && showExportModal && showLegacyExport ? (
        <ConfirmationModal
          message="This will save all your items to a file in plain text. Anyone who can open the file can read them. The file will stay on your phone until you delete it. Do not email, upload, or share it. Delete it from Files and Trash after importing. Do you wish to proceed?"
          item={null}
          acceptCallbackFn={async () => {
            setShowExportModal(false);
            setIsExporting(true);
            setExportStatus('Exporting…');
            try {
              const currentUserId = auth().currentUser?.uid ?? user?.uid;
              if (!currentUserId) {
                throw new Error('No signed-in user.');
              }
              const result = await exportItemsToCsv(currentUserId, vault?.vaultKey ?? null);
              setExportStatus(
                `Exported ${result.exportedCount} item${result.exportedCount === 1 ? '' : 's'} to ${result.fileName}. This file contains your information in plain text. Delete it from Files after importing, and do not email or share it.`
              );
            } catch {
              setExportStatus('Export failed. Please try again.');
            } finally {
              setIsExporting(false);
            }
          }}
          rejectCallbackFn={() => {
            setShowExportModal(false);
          }}
          hideModalFn={() => {
            setShowExportModal(false);
          }}
          visible={showExportModal}
        ></ConfirmationModal>
      ) : (
        <></>
      )}
    </View>
  );
}

type SettingsRowProps = {
  label: string;
  value?: string | undefined;
  /** When set, the row trailing control is a Switch driven by this
   * value and `onToggle`, like the React Native Switch example: the
   * Switch itself is the interactive control for the row. */
  toggleValue?: boolean | undefined;
  onToggle?: (value: boolean) => void;
  onPress?: () => void;
  testID?: string;
  accessibilityLabel?: string;
  disabled?: boolean;
  showDivider?: boolean;
};

/** One row in a grouped settings card: label left, value/chevron or Switch right. */
function SettingsRow({
  label,
  value,
  toggleValue,
  onToggle,
  onPress,
  testID,
  accessibilityLabel,
  disabled,
  showDivider,
}: SettingsRowProps) {
  const rowStyle = [styles.row, showDivider ? styles.rowDivider : undefined];
  if (toggleValue !== undefined) {
    return (
      <View style={rowStyle}>
        <Text style={styles.rowLabel}>{label}</Text>
        <View style={styles.rowTrailing}>
          <Switch
            testID={testID}
            accessibilityLabel={accessibilityLabel}
            value={toggleValue}
            onValueChange={onToggle}
            trackColor={{ false: '#767577', true: '#81b0ff' }}
            thumbColor={toggleValue ? '#f5dd4b' : '#f4f3f4'}
            ios_backgroundColor="#3e3e3e"
          />
        </View>
      </View>
    );
  }
  const content = (
    <>
      <Text style={styles.rowLabel}>{label}</Text>
      <View style={styles.rowTrailing}>
        {value !== undefined ? <Text style={styles.rowValue}>{value}</Text> : null}
        {onPress ? <Text style={styles.chevron}>›</Text> : null}
      </View>
    </>
  );
  if (onPress) {
    return (
      <Pressable
        testID={testID}
        accessibilityLabel={accessibilityLabel}
        disabled={disabled}
        onPress={onPress}
        style={rowStyle}
      >
        {content}
      </Pressable>
    );
  }
  return (
    <View testID={testID} accessibilityLabel={accessibilityLabel} style={rowStyle}>
      {content}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#fff',
    paddingHorizontal: 16,
  },
  scroll: {
    flex: 1,
    alignSelf: 'stretch',
  },
  scrollContent: {
    paddingBottom: 16,
    paddingLeft: 16,
    paddingRight: 16,
  },
  title: {
    fontSize: 20,
    fontWeight: '700',
    color: '#000',
    textAlign: 'center',
    marginVertical: 8,
  },
  sectionTitle: {
    fontSize: 22,
    fontWeight: '700',
    color: '#000',
    marginTop: 24,
    marginBottom: 8,
  },
  card: {
    backgroundColor: '#f2f2f7',
    borderRadius: 14,
    overflow: 'hidden',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 52,
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  rowDivider: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#d1d1d6',
  },
  rowLabel: {
    fontSize: 17,
    color: '#000',
  },
  rowTrailing: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  rowValue: {
    fontSize: 17,
    fontWeight: '600',
    color: '#e67e22',
  },
  chevron: {
    fontSize: 20,
    fontWeight: '600',
    color: '#e67e22',
    marginLeft: 6,
  },
  statusText: {
    marginTop: 8,
    fontSize: 14,
    textAlign: 'center',
    color: '#6c6c70',
  },
  debugText: {
    fontSize: 12,
    color: '#6c6c70',
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
});
