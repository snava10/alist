/* eslint-disable @typescript-eslint/no-explicit-any */
// Mock native modules used by login sub-components
jest.mock('@react-native-google-signin/google-signin', () => ({
  GoogleSignin: {
    configure: jest.fn(),
    hasPlayServices: jest.fn(),
    signIn: jest.fn(),
  },
  GoogleSigninButton: () => null,
}));

jest.mock('@invertase/react-native-apple-authentication', () => ({
  appleAuth: {
    performRequest: jest.fn(),
    Operation: { LOGIN: 0 },
    Scope: { EMAIL: 0, FULL_NAME: 1 },
  },
  AppleButton: () => null,
}));

jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn().mockResolvedValue(null),
  setItemAsync: jest.fn().mockResolvedValue(undefined),
  deleteItemAsync: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('../Login/FacebookLogin', () => ({
  __esModule: true,
  default: () => null,
}));

jest.mock('../Login/GoogleLogin', () => ({
  __esModule: true,
  default: () => null,
}));

jest.mock('../Login/AppleLogin', () => ({
  __esModule: true,
  default: () => null,
}));

jest.mock('../Core/Storage', () => ({
  ...jest.requireActual('../Core/Storage'),
  deleteItems: jest.fn().mockResolvedValue(3),
  backupLocalStorageToFirestore: jest.fn().mockResolvedValue([]),
}));

jest.mock('../Core/CsvExport', () => ({
  exportItemsToCsv: jest.fn(),
}));

const mockLogEvent = jest.fn().mockResolvedValue(undefined);
jest.mock('@react-native-firebase/analytics', () => ({
  __esModule: true,
  default: jest.fn(() => ({
    logEvent: mockLogEvent,
  })),
}));

import React from 'react';
import { render, screen, waitFor, fireEvent, act } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import auth from '@react-native-firebase/auth';
import { backupLocalStorageToFirestore, deleteItems } from '../Core/Storage';
import { exportItemsToCsv } from '../Core/CsvExport';
import { View, Text } from 'react-native';
import ProfileScreen from '../ProfileScreen';

const Stack = createNativeStackNavigator();

const HomeScreen = () => (
  <View>
    <Text>Home</Text>
  </View>
);

const renderProfileScreen = (params: any) =>
  render(
    <SafeAreaProvider>
      <NavigationContainer>
        <Stack.Navigator>
          <Stack.Screen name="Profile" component={ProfileScreen} initialParams={params} />
          <Stack.Screen name="Home" component={HomeScreen} />
        </Stack.Navigator>
      </NavigationContainer>
    </SafeAreaProvider>
  );

describe('ProfileScreen - Rendering Tests', () => {
  const mockUser = {
    uid: 'test-user-123',
    isAnonymous: false,
    displayName: 'Test User',
    providerData: [{ displayName: 'Test User', providerId: 'google.com' }],
    providerId: 'google.com',
  };

  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
  });

  it('renders all expected elements for a logged-in user', async () => {
    renderProfileScreen({ user: mockUser });

    await waitFor(() => {
      expect(screen.getByText('Test User')).toBeTruthy();
      expect(screen.getByText('Export')).toBeTruthy();
      expect(screen.getByText('Backup Old')).toBeTruthy();
      expect(screen.getByText('Log Out')).toBeTruthy();
      expect(screen.getByText('Delete Account')).toBeTruthy();
    });
  });

  it('falls back to providerData displayName when user.displayName is null', async () => {
    const userWithoutDisplayName = {
      ...mockUser,
      displayName: null,
      providerData: [{ displayName: 'Provider Name', providerId: 'apple.com' }],
    };
    renderProfileScreen({ user: userWithoutDisplayName });

    await waitFor(() => {
      expect(screen.getByText('Provider Name')).toBeTruthy();
    });
  });

  it('renders login view for anonymous user', async () => {
    const anonymousUser = { uid: 'anon-123', isAnonymous: true, displayName: null };
    renderProfileScreen({ user: anonymousUser });

    await waitFor(() => {
      expect(screen.queryByText('Backup Old')).toBeNull();
      expect(screen.queryByText('Log Out')).toBeNull();
    });
  });

  it('logs out when Log Out is pressed', async () => {
    const mockSignOut = jest.fn().mockResolvedValue(undefined);
    (auth as unknown as jest.Mock).mockReturnValue({
      currentUser: mockUser,
      signOut: mockSignOut,
    });

    renderProfileScreen({ user: mockUser });

    await waitFor(() => {
      expect(screen.getByText('Log Out')).toBeTruthy();
    });

    await act(async () => {
      fireEvent.press(screen.getByText('Log Out'));
    });

    expect(mockSignOut).toHaveBeenCalled();
  });

  it('shows delete account confirmation modal and accepts', async () => {
    const mockDelete = jest.fn().mockResolvedValue(undefined);
    const mockGetIdToken = jest.fn().mockResolvedValue('token');
    (auth as unknown as jest.Mock).mockReturnValue({
      currentUser: {
        ...mockUser,
        getIdToken: mockGetIdToken,
        delete: mockDelete,
      },
      signOut: jest.fn(),
    });

    renderProfileScreen({ user: mockUser });

    await waitFor(() => {
      expect(screen.getByText('Delete Account')).toBeTruthy();
    });

    await act(async () => {
      fireEvent.press(screen.getByText('Delete Account'));
    });

    // Delete modal should appear
    await waitFor(() => {
      expect(screen.getByText(/Deleting your account/)).toBeTruthy();
      expect(screen.getByText('Yes')).toBeTruthy();
      expect(screen.getByText('No')).toBeTruthy();
    });

    // Accept deletion
    await act(async () => {
      fireEvent.press(screen.getByText('Yes'));
    });

    await waitFor(() => {
      expect(deleteItems).toHaveBeenCalledWith(mockUser.uid);
      expect(mockGetIdToken).toHaveBeenCalledWith(true);
      expect(mockDelete).toHaveBeenCalled();
    });
  });

  it('shows error message when delete requires recent login', async () => {
    const recentLoginError = new Error(
      '[auth/requires-recent-login] This operation requires recent authentication.'
    );
    const mockDelete = jest.fn().mockRejectedValue(recentLoginError);
    const mockGetIdToken = jest.fn().mockResolvedValue('token');
    (auth as unknown as jest.Mock).mockReturnValue({
      currentUser: {
        ...mockUser,
        getIdToken: mockGetIdToken,
        delete: mockDelete,
      },
      signOut: jest.fn(),
    });

    renderProfileScreen({ user: mockUser });

    await waitFor(() => {
      expect(screen.getByText('Delete Account')).toBeTruthy();
    });

    await act(async () => {
      fireEvent.press(screen.getByText('Delete Account'));
    });

    await waitFor(() => {
      expect(screen.getByText('Yes')).toBeTruthy();
    });

    await act(async () => {
      fireEvent.press(screen.getByText('Yes'));
    });

    await waitFor(() => {
      expect(
        screen.getByText(/Please logout, login and try deleting your account again/)
      ).toBeTruthy();
    });
  });

  it('dismisses delete modal when No is pressed', async () => {
    renderProfileScreen({ user: mockUser });

    await waitFor(() => {
      expect(screen.getByText('Delete Account')).toBeTruthy();
    });

    await act(async () => {
      fireEvent.press(screen.getByText('Delete Account'));
    });

    await waitFor(() => {
      expect(screen.getByText('No')).toBeTruthy();
    });

    await act(async () => {
      fireEvent.press(screen.getByText('No'));
    });

    await waitFor(() => {
      expect(screen.queryByText(/Deleting your account/)).toBeNull();
    });
  });

  it('renders a Backup Restore button', async () => {
    renderProfileScreen({ user: mockUser });

    await waitFor(() => {
      expect(screen.getByText('Backup Old')).toBeTruthy();
    });
    expect(screen.getByText('Backup')).toBeTruthy();
    expect(screen.getByText('Backup Restore')).toBeTruthy();
  });

  it('does not render Backup Restore for an anonymous user', async () => {
    const anonymousUser = { uid: 'anon-123', isAnonymous: true, displayName: null };
    renderProfileScreen({ user: anonymousUser });

    await waitFor(() => {
      expect(screen.queryByText('Log Out')).toBeNull();
    });
    expect(screen.queryByText('Backup Restore')).toBeNull();
    expect(screen.queryByText('Backup')).toBeNull();
  });

  it('shows the restore confirmation modal and restores when Yes is pressed', async () => {
    const restoredItem = {
      name: 'restored',
      value: 'secret',
      timestamp: 1,
      userId: mockUser.uid,
      encrypted: true,
    };
    (backupLocalStorageToFirestore as jest.Mock).mockResolvedValue([restoredItem]);

    renderProfileScreen({ user: mockUser });

    await waitFor(() => {
      expect(screen.getByText('Backup Restore')).toBeTruthy();
    });

    await act(async () => {
      fireEvent.press(screen.getByText('Backup Restore'));
    });

    await waitFor(() => {
      expect(screen.getByText(/replace all your data with your latest backup/)).toBeTruthy();
      expect(screen.getByText('Yes')).toBeTruthy();
    });

    await act(async () => {
      fireEvent.press(screen.getByText('Yes'));
    });

    await waitFor(() => {
      expect(backupLocalStorageToFirestore).toHaveBeenCalled();
      expect(mockLogEvent).toHaveBeenCalledWith(
        'backup_restore',
        expect.objectContaining({
          uid: mockUser.uid,
          provider: mockUser.providerId,
        })
      );
      expect(screen.queryByText(/replace all your data with your latest backup/)).toBeNull();
    });

    await act(async () => {
      jest.advanceTimersByTime(1000);
    });

    await waitFor(() => {
      expect(screen.getByText('Home')).toBeTruthy();
    });
  });

  it('restores nothing when No is pressed in the restore confirmation modal', async () => {
    renderProfileScreen({ user: mockUser });

    await waitFor(() => {
      expect(screen.getByText('Backup Restore')).toBeTruthy();
    });

    await act(async () => {
      fireEvent.press(screen.getByText('Backup Restore'));
    });

    await waitFor(() => {
      expect(screen.getByText('Yes')).toBeTruthy();
    });

    await act(async () => {
      fireEvent.press(screen.getByText('No'));
    });

    await waitFor(() => {
      expect(screen.queryByText(/replace all your data with your latest backup/)).toBeNull();
    });
    expect(backupLocalStorageToFirestore).not.toHaveBeenCalled();
  });

  it('displays empty string when no displayName available anywhere', async () => {
    const userWithNoName = {
      ...mockUser,
      displayName: null,
      providerData: [{ displayName: null, providerId: 'google.com' }],
    };
    renderProfileScreen({ user: userWithNoName });

    await waitFor(() => {
      expect(screen.getByText('Backup Old')).toBeTruthy();
    });
    expect(screen.queryByText('Test User')).toBeNull();
  });

  it('displays empty string when providerData is empty', async () => {
    const userNoProvider = {
      ...mockUser,
      displayName: null,
      providerData: [],
    };
    renderProfileScreen({ user: userNoProvider });

    await waitFor(() => {
      expect(screen.getByText('Backup Old')).toBeTruthy();
    });
    expect(screen.queryByText('Test User')).toBeNull();
  });

  it('logs user_delete analytics event on successful deletion', async () => {
    const mockDelete = jest.fn().mockResolvedValue(undefined);
    const mockGetIdToken = jest.fn().mockResolvedValue('token');
    (auth as unknown as jest.Mock).mockReturnValue({
      currentUser: {
        ...mockUser,
        getIdToken: mockGetIdToken,
        delete: mockDelete,
      },
      signOut: jest.fn(),
    });

    renderProfileScreen({ user: mockUser });

    await waitFor(() => {
      expect(screen.getByText('Delete Account')).toBeTruthy();
    });

    await act(async () => {
      fireEvent.press(screen.getByText('Delete Account'));
    });

    await waitFor(() => {
      expect(screen.getByText('Yes')).toBeTruthy();
    });

    await act(async () => {
      fireEvent.press(screen.getByText('Yes'));
    });

    await waitFor(() => {
      expect(mockLogEvent).toHaveBeenCalledWith(
        'user_delete',
        expect.objectContaining({
          uid: mockUser.uid,
          provider: mockUser.providerId,
        })
      );
    });
  });

  it('logs user_delete_error analytics on auth/requires-recent-login', async () => {
    const recentLoginError = new Error(
      '[auth/requires-recent-login] This operation requires recent authentication.'
    );
    const mockDelete = jest.fn().mockRejectedValue(recentLoginError);
    const mockGetIdToken = jest.fn().mockResolvedValue('token');
    (auth as unknown as jest.Mock).mockReturnValue({
      currentUser: {
        ...mockUser,
        getIdToken: mockGetIdToken,
        delete: mockDelete,
      },
      signOut: jest.fn(),
    });

    renderProfileScreen({ user: mockUser });

    await waitFor(() => {
      expect(screen.getByText('Delete Account')).toBeTruthy();
    });

    await act(async () => {
      fireEvent.press(screen.getByText('Delete Account'));
    });

    await waitFor(() => {
      expect(screen.getByText('Yes')).toBeTruthy();
    });

    await act(async () => {
      fireEvent.press(screen.getByText('Yes'));
    });

    await waitFor(() => {
      expect(mockLogEvent).toHaveBeenCalledWith(
        'user_delete_error',
        expect.objectContaining({
          uid: mockUser.uid,
          provider: mockUser.providerId,
        })
      );
    });
  });

  it('hides export section after logout', async () => {
    const mockSignOut = jest.fn().mockResolvedValue(undefined);
    (auth as unknown as jest.Mock).mockReturnValue({
      currentUser: mockUser,
      signOut: mockSignOut,
    });

    renderProfileScreen({ user: mockUser });

    await waitFor(() => {
      expect(screen.getByText('Backup Old')).toBeTruthy();
    });

    await act(async () => {
      fireEvent.press(screen.getByText('Log Out'));
    });

    await waitFor(() => {
      expect(screen.queryByText('Backup Old')).toBeNull();
    });
  });

  it('renders Backup Old for a logged-in user', async () => {
    renderProfileScreen({ user: mockUser });

    await waitFor(() => {
      expect(screen.getByText('Export')).toBeTruthy();
      expect(screen.getByText('Backup Old')).toBeTruthy();
    });
  });

  it('does not render Backup Old for an anonymous user', async () => {
    const anonymousUser = { uid: 'anon-123', isAnonymous: true, displayName: null };
    renderProfileScreen({ user: anonymousUser });

    await waitFor(() => {
      expect(screen.queryByText('Backup Old')).toBeNull();
    });
  });

  it('shows the export warning modal and exports nothing when No is pressed', async () => {
    renderProfileScreen({ user: mockUser });

    await waitFor(() => {
      expect(screen.getByText('Backup Old')).toBeTruthy();
    });

    await act(async () => {
      fireEvent.press(screen.getByText('Backup Old'));
    });

    await waitFor(() => {
      expect(screen.getByText(/save all your items to a file in plain text/)).toBeTruthy();
      expect(screen.getByText('Yes')).toBeTruthy();
    });

    await act(async () => {
      fireEvent.press(screen.getByText('No'));
    });

    await waitFor(() => {
      expect(screen.queryByText(/save all your items to a file in plain text/)).toBeNull();
    });
    expect(exportItemsToCsv).not.toHaveBeenCalled();
  });

  it('exports to file and shows the file name and count when the warning is accepted', async () => {
    (auth as unknown as jest.Mock).mockReturnValue({
      currentUser: mockUser,
      signOut: jest.fn(),
    });
    (exportItemsToCsv as jest.Mock).mockResolvedValue({
      fileUri: 'file:///documents/alist-export-2026-11-25-10-20-30.csv',
      fileName: 'alist-export-2026-11-25-10-20-30.csv',
      exportedCount: 3,
    });

    renderProfileScreen({ user: mockUser });

    await waitFor(() => {
      expect(screen.getByText('Backup Old')).toBeTruthy();
    });

    await act(async () => {
      fireEvent.press(screen.getByText('Backup Old'));
    });

    await waitFor(() => {
      expect(screen.getByText('Yes')).toBeTruthy();
    });

    await act(async () => {
      fireEvent.press(screen.getByText('Yes'));
    });

    await waitFor(() => {
      expect(exportItemsToCsv).toHaveBeenCalledWith(mockUser.uid);
      expect(screen.getByTestId('export-status')).toHaveTextContent(
        'Exported 3 items to alist-export-2026-11-25-10-20-30.csv'
      );
      expect(screen.getByTestId('export-status')).toHaveTextContent('Delete it from Files');
    });
  });

  it('shows an error when the export fails', async () => {
    (auth as unknown as jest.Mock).mockReturnValue({
      currentUser: mockUser,
      signOut: jest.fn(),
    });
    (exportItemsToCsv as jest.Mock).mockRejectedValue(new Error('write failed'));

    renderProfileScreen({ user: mockUser });

    await waitFor(() => {
      expect(screen.getByText('Backup Old')).toBeTruthy();
    });

    await act(async () => {
      fireEvent.press(screen.getByText('Backup Old'));
    });

    await waitFor(() => {
      expect(screen.getByText('Yes')).toBeTruthy();
    });

    await act(async () => {
      fireEvent.press(screen.getByText('Yes'));
    });

    await waitFor(() => {
      expect(screen.getByTestId('export-status')).toHaveTextContent('Export failed');
    });
  });
});
