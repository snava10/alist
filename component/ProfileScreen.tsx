import React, { useEffect, useState } from 'react';
import auth from '@react-native-firebase/auth';
import AuthenticationComponent from './Login/AuthenticationComponent';
import { View, Text, Pressable } from 'react-native';
import globalStyles from './Core/GlobalStyles';
import { BackupCadence, HomeTabParamList } from './Core/DataModel';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import ConfirmationModal from './ConfirmationModal';
import { FirebaseAuthTypes } from '@react-native-firebase/auth';
import { deleteVaultItems } from './Core/Storage';
import { useVaultContextOptional } from './Core/VaultContext';
import { exportItemsToCsv } from './Core/CsvExport';
import analytics from '@react-native-firebase/analytics';
import { NavigationProp, useNavigation } from '@react-navigation/native';

type NavigationType = NavigationProp<HomeTabParamList>;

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

  const navigation = useNavigation<NavigationType>();
  const vault = useVaultContextOptional();

  const migrationReport = vault?.migrationReport;
  // The legacy plaintext export was a safety net while migration was
  // incomplete. Hide the Export section once migration reports no
  // pending items; it stays visible while migration has not run,
  // failed, or still has pending items. This reads the report the
  // provider already exposes; no vault or migration logic changes.
  const showLegacyExport = !migrationReport || migrationReport.pending > 0;

  Object.values(BackupCadence).map((i) => {
    if (i === BackupCadence.INSTANT) {
      return {
        label: i,
        value: i,
        disabled: true,
        icon: () => <Ionicons name="ribbon" />,
      };
    }
    return { label: i, value: i };
  });

  const insets = useSafeAreaInsets();

  useEffect(() => {
    setIsLoggedIn(user && !user.isAnonymous);
  });

  const displayNameComponent = () => {
    var displayName = user?.displayName;
    if (!displayName && user?.providerData) {
      for (const userInfo of user?.providerData) {
        displayName = userInfo.displayName;
        if (displayName) {
          console.log(userInfo.providerId);
          break;
        }
      }
    }

    return (
      <View
        style={
          (globalStyles.profileBannerContainer,
          [{ flex: 0.2, justifyContent: 'center', alignItems: 'center' }])
        }
      >
        <Text style={{ fontWeight: 'bold', fontSize: 20 }}>{displayName ?? ''}</Text>
        {__DEV__ && user?.uid ? <Text>Debug UID: {user.uid}</Text> : null}
      </View>
    );
  };

  return (
    <View
      style={[
        {
          paddingHorizontal: 10,
          alignItems: 'center',
          flex: 1,
          backgroundColor: '#fff',
          paddingTop: insets.top,
          paddingBottom: insets.bottom,
          paddingLeft: insets.left,
          paddingRight: insets.right,
        },
      ]}
    >
      {isLoggedIn ? (
        <>
          {displayNameComponent()}
          <View
            style={{
              flex: 0.8,
              flexDirection: 'column',
              alignItems: 'center',
            }}
          >
            {showLegacyExport ? (
              <>
                <View
                  style={{
                    flexDirection: 'row',
                    backgroundColor: '#f0f0f0',
                    width: 350,
                    borderRadius: 8,
                    padding: 10,
                    height: 70,
                    alignContent: 'space-between',
                  }}
                >
                  <View style={{ flex: 0.5, justifyContent: 'center' }}>
                    <Text style={globalStyles.profileTextLabel}>Export</Text>
                  </View>
                  <View style={{ flex: 0.5, justifyContent: 'center' }}>
                    <Pressable
                      disabled={isExporting}
                      style={[globalStyles.button, globalStyles.button.primary.main]}
                      onPress={() => {
                        setShowExportModal(true);
                      }}
                    >
                      <Text style={globalStyles.button.text.default}>Backup Old</Text>
                    </Pressable>
                  </View>
                </View>
                {exportStatus ? (
                  <Text
                    testID="export-status"
                    style={{ marginTop: 10, fontSize: 14, textAlign: 'center' }}
                  >
                    {exportStatus}
                  </Text>
                ) : null}
              </>
            ) : null}
            {vault && vault.locked === false ? (
              <View style={{ marginTop: 16, alignItems: 'center' }}>
                <Pressable
                  testID="biometric-toggle-button"
                  accessibilityLabel={
                    vault.biometricAvailable
                      ? 'Disable biometric unlock'
                      : 'Enable biometric unlock'
                  }
                  style={[globalStyles.button, globalStyles.button.primary.main]}
                  onPress={async () => {
                    try {
                      if (vault.biometricAvailable) {
                        await vault.disableBiometrics();
                        setBiometricStatus('Biometric unlock disabled.');
                      } else {
                        await vault.enableBiometrics();
                        setBiometricStatus('Biometric unlock enabled.');
                      }
                    } catch {
                      setBiometricStatus(
                        'Could not change biometric unlock. Try your master password on the lock screen.'
                      );
                    }
                  }}
                >
                  <Text style={globalStyles.button.text.default}>
                    {vault.biometricAvailable
                      ? 'Disable biometric unlock'
                      : 'Enable biometric unlock'}
                  </Text>
                </Pressable>
                {biometricStatus ? (
                  <Text testID="biometric-status" style={{ marginTop: 8, fontSize: 14 }}>
                    {biometricStatus}
                  </Text>
                ) : null}
                <Text style={{ marginTop: 16, fontSize: 14 }}>Auto-lock after</Text>
                <View style={{ flexDirection: 'row', marginTop: 8 }}>
                  {[
                    { label: '1 min', ms: 60_000, testID: 'auto-lock-1m' },
                    { label: '5 min', ms: 300_000, testID: 'auto-lock-5m' },
                    { label: '15 min', ms: 900_000, testID: 'auto-lock-15m' },
                  ].map((option) => (
                    <Pressable
                      key={option.testID}
                      testID={option.testID}
                      accessibilityLabel={`Auto-lock after ${option.label}`}
                      style={[
                        globalStyles.button,
                        vault.autoLockMs === option.ms
                          ? globalStyles.button.primary.main
                          : globalStyles.button.primary.light,
                        { marginHorizontal: 4 },
                      ]}
                      onPress={() => vault.setAutoLockMs(option.ms)}
                    >
                      <Text style={globalStyles.button.text.default}>{option.label}</Text>
                    </Pressable>
                  ))}
                </View>
                {vault.migrationReport && vault.migrationReport.legacyTotal > 0 ? (
                  <Text testID="migration-status" style={{ marginTop: 16, fontSize: 14 }}>
                    {`${vault.migrationReport.legacyTotal} older items found: ${vault.migrationReport.migrated} moved to the vault, ${vault.migrationReport.quarantined} kept in their original place, ${vault.migrationReport.pending} pending.`}
                  </Text>
                ) : null}
              </View>
            ) : null}
          </View>
        </>
      ) : (
        <></>
      )}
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
