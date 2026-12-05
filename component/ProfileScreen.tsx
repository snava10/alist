import React, { useEffect, useState } from 'react';
import auth from '@react-native-firebase/auth';
import AuthenticationComponent from './Login/AuthenticationComponent';
import { View, Text, Pressable } from 'react-native';
import globalStyles from './Core/GlobalStyles';
import { BackupCadence, HomeTabParamList } from './Core/DataModel';
import { Ionicons } from '@react-native-vector-icons/ionicons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import ConfirmationModal from './ConfirmationModal';
import { FirebaseAuthTypes } from '@react-native-firebase/auth';
import { deleteItems, exportToCSV } from './Core/Storage';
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
  const [showRestoreFromBackupModal, setShowRestoreFromBackupModal] = useState(false);
  const [exportStatus, setExportStatus] = useState<string | null>(null);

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

  const handleExportToCSV = async () => {
    if (!user?.uid) {
      return;
    }
    setExportStatus(null);
    try {
      const uri = await exportToCSV(user.uid);
      if (uri === null) {
        setExportStatus('Export cancelled. No file was saved.');
      } else {
        setExportStatus('Export complete. Your items were saved to the folder you chose.');
      }
    } catch (error) {
      console.error('Failed to export items to CSV', error);
      setExportStatus('Export failed. Please try again.');
    }
  };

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
        style={[globalStyles.profileBannerContainer, { paddingVertical: 16, alignItems: 'center' }]}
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
            testID="profile-sections"
            style={{
              flex: 1,
              width: '100%',
              flexDirection: 'column',
              justifyContent: 'center',
              alignItems: 'center',
              gap: 10,
            }}
          >
            <View
              style={{
                flexDirection: 'row',
                backgroundColor: '#f0f0f0',
                width: '100%',
                maxWidth: 350,
                alignSelf: 'center',
                borderRadius: 8,
                padding: 10,
                height: 70,
                alignContent: 'space-between',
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
            <View
              testID="export-row"
              style={{
                flexDirection: 'row',
                backgroundColor: '#f0f0f0',
                width: '100%',
                maxWidth: 350,
                alignSelf: 'center',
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
                  style={[globalStyles.button, globalStyles.button.primary.main]}
                  onPress={handleExportToCSV}
                >
                  <Text style={globalStyles.button.text.default}>Export to CSV</Text>
                </Pressable>
              </View>
            </View>
            {exportStatus ? <Text style={{ textAlign: 'center' }}>{exportStatus}</Text> : null}
          </View>
        </>
      ) : (
        <></>
      )}
      <View
        testID="profile-auth"
        style={
          isLoggedIn
            ? {
                width: '100%',
                alignItems: 'center',
                paddingVertical: 12,
              }
            : {
                flex: 1,
                width: '100%',
                alignItems: 'center',
                justifyContent: 'center',
                paddingVertical: 12,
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
            setExportStatus(null);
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
      {isLoggedIn && showRestoreFromBackupModal ? (
        <ConfirmationModal
          message="This will replace all your data with your latest backup. Would you like to proceed"
          item={null}
          acceptCallbackFn={async () => {
            console.log('Restoring from backup');
            const currentUser = user as FirebaseAuthTypes.User;
            // await restoreFromBackup(currentUser.uid);
            await analytics().logEvent('backup_restore', {
              provider: currentUser.providerId,
              uid: currentUser.uid,
            });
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
