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
import { backupLocalStorageToFirestore, deleteItems } from './Core/Storage';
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
  const [showRestoreFromBackupModal, setShowRestoreFromBackupModal] = useState(false);

  const navigation = useNavigation<NavigationType>();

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
            <View
              style={{
                flexDirection: 'row',
                backgroundColor: '#f0f0f0',
                width: 350,
                borderRadius: 8,
                padding: 10,
                height: 70,
                alignContent: 'space-between',
                marginTop: 10,
              }}
            >
              <View style={{ flex: 0.5, justifyContent: 'center' }}>
                <Text style={globalStyles.profileTextLabel}>Backup</Text>
              </View>
              <View style={{ flex: 0.5, justifyContent: 'center' }}>
                <Pressable
                  style={[globalStyles.button, globalStyles.button.primary.main]}
                  onPress={() => {
                    setShowRestoreFromBackupModal(true);
                  }}
                >
                  <Text style={globalStyles.button.text.default}>Backup Restore</Text>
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
            auth()
              .currentUser?.getIdToken(true)
              .then(() => {
                const currentUser = auth().currentUser as FirebaseAuthTypes.User;
                deleteItems(currentUser.uid).then((deletedCount) => {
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
      {isLoggedIn && showExportModal ? (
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
              const result = await exportItemsToCsv(currentUserId);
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
      {isLoggedIn && showRestoreFromBackupModal ? (
        <ConfirmationModal
          message="This will replace all your data with your latest backup. Would you like to proceed"
          item={null}
          acceptCallbackFn={async () => {
            console.log('Restoring from backup');
            try {
              const restoredItems = await backupLocalStorageToFirestore();
              setShowRestoreFromBackupModal(false);
              await analytics()
                .logEvent('backup_restore', {
                  uid: user.uid,
                  provider: user.providerId,
                  displayName: user.displayName ?? '',
                })
                .catch((_) => console.log('backup log failed'));
              console.info('Restored ', restoredItems.length, ' items');
              // This is needed otherwise the items won't show up on the Home screen.
              setTimeout(
                () => navigation.navigate('Home', { itemsReload: restoredItems.length }),
                1000
              );
            } catch (e) {
              console.log('Restore from backup failed', e);
              setShowRestoreFromBackupModal(false);
            }
          }}
          rejectCallbackFn={() => {
            setShowRestoreFromBackupModal(false);
          }}
          hideModalFn={() => {
            setShowRestoreFromBackupModal(false);
          }}
          visible={showRestoreFromBackupModal}
        ></ConfirmationModal>
      ) : (
        <></>
      )}
    </View>
  );
}
