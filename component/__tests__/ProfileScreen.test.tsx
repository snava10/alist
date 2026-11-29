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
  deleteVaultItems: jest.fn().mockResolvedValue(3),
}));

const mockEnableBiometrics = jest.fn().mockResolvedValue(undefined);
const mockDisableBiometrics = jest.fn().mockResolvedValue(undefined);
const mockSetAutoLockEnabled = jest.fn();
const mockVaultLock = jest.fn();
const mockVaultKey = new Uint8Array(32);
let mockMigrationReport: any = null;
let mockBiometricAvailable = false;
let mockAutoLockEnabled = false;
const mockResumeAutoLock = jest.fn();
const mockSuspendAutoLock = jest.fn(() => mockResumeAutoLock);

jest.mock('../Core/VaultContext', () => ({
  useVaultContextOptional: () => ({
    lock: mockVaultLock,
    locked: false,
    vaultKey: mockVaultKey,
    migrationReport: mockMigrationReport,
    suspendAutoLock: mockSuspendAutoLock,
    biometricAvailable: mockBiometricAvailable,
    autoLockEnabled: mockAutoLockEnabled,
    enableBiometrics: mockEnableBiometrics,
    disableBiometrics: mockDisableBiometrics,
    setAutoLockEnabled: mockSetAutoLockEnabled,
  }),
}));

jest.mock('../Core/CsvExport', () => ({
  exportItemsToCsv: jest.fn(),
}));

jest.mock('../Core/CsvImport', () => ({
  previewCsvImport: jest.fn(),
  importCsvItems: jest.fn(),
}));

jest.mock('expo-document-picker', () => ({
  getDocumentAsync: jest.fn(async () => ({ canceled: true, assets: null })),
}));

jest.mock('expo-file-system/legacy', () => ({
  documentDirectory: 'file:///documents/',
  readAsStringAsync: jest.fn(),
  StorageAccessFramework: {
    requestDirectoryPermissionsAsync: jest.fn().mockResolvedValue({ granted: false }),
    createFileAsync: jest.fn(),
    writeAsStringAsync: jest.fn(),
  },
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
import auth from '@react-native-firebase/auth';
import { deleteVaultItems } from '../Core/Storage';
import { exportItemsToCsv } from '../Core/CsvExport';
import { importCsvItems, previewCsvImport } from '../Core/CsvImport';
import * as DocumentPicker from 'expo-document-picker';
import * as FileSystem from 'expo-file-system/legacy';
import ProfileScreen from '../ProfileScreen';

// ProfileScreen takes its user from the route prop and uses no
// navigation hooks, so render it directly: wrapping it in a real
// stack navigator makes absence queries throw a navigation-context
// error from the navigator internals.
const renderProfileScreen = (params: any) =>
  render(
    <SafeAreaProvider>
      <ProfileScreen route={{ params }} />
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

  it('renders the auto-lock switch off by default and with no delay options', async () => {
    renderProfileScreen({ user: mockUser });

    await waitFor(() => {
      expect(screen.getByTestId('auto-lock-toggle-button')).toBeTruthy();
    });
    expect(screen.getByTestId('auto-lock-toggle-button').props.value).toBe(false);
    expect(screen.queryByTestId('auto-lock-dropdown')).toBeNull();
    expect(screen.queryByTestId('auto-lock-1m')).toBeNull();
  });

  it('turns auto-lock on and off from the switch', async () => {
    renderProfileScreen({ user: mockUser });

    await waitFor(() => {
      expect(screen.getByTestId('auto-lock-toggle-button')).toBeTruthy();
    });
    fireEvent(screen.getByTestId('auto-lock-toggle-button'), 'valueChange', true);
    expect(mockSetAutoLockEnabled).toHaveBeenCalledWith(true);

    mockAutoLockEnabled = true;
    try {
      renderProfileScreen({ user: mockUser });

      await waitFor(() => {
        expect(screen.getByTestId('auto-lock-toggle-button').props.value).toBe(true);
      });
      fireEvent(screen.getByTestId('auto-lock-toggle-button'), 'valueChange', false);
      expect(mockSetAutoLockEnabled).toHaveBeenCalledWith(false);
    } finally {
      mockAutoLockEnabled = false;
    }
  });

  it('enables biometric unlock when the switch is turned on', async () => {
    renderProfileScreen({ user: mockUser });

    await waitFor(() => {
      expect(screen.getByTestId('biometric-toggle-button')).toBeTruthy();
    });
    fireEvent(screen.getByTestId('biometric-toggle-button'), 'valueChange', true);
    await waitFor(() => expect(mockEnableBiometrics).toHaveBeenCalled());
    expect(screen.getByTestId('biometric-status')).toHaveTextContent('Biometric unlock enabled.');
  });

  it('disables biometric unlock when the switch is turned off', async () => {
    mockBiometricAvailable = true;
    try {
      renderProfileScreen({ user: mockUser });

      await waitFor(() => {
        expect(screen.getByTestId('biometric-toggle-button')).toBeTruthy();
      });
      fireEvent(screen.getByTestId('biometric-toggle-button'), 'valueChange', false);
      await waitFor(() => expect(mockDisableBiometrics).toHaveBeenCalled());
      expect(screen.getByTestId('biometric-status')).toHaveTextContent(
        'Biometric unlock disabled.'
      );
    } finally {
      mockBiometricAvailable = false;
    }
  });

  it('renders the biometric row as a switch reflecting availability', async () => {
    renderProfileScreen({ user: mockUser });

    await waitFor(() => {
      expect(screen.getByTestId('biometric-toggle-button')).toBeTruthy();
    });
    expect(screen.getByTestId('biometric-toggle-button').props.value).toBe(false);

    mockBiometricAvailable = true;
    try {
      renderProfileScreen({ user: mockUser });

      await waitFor(() => {
        expect(screen.getByTestId('biometric-toggle-button').props.value).toBe(true);
      });
    } finally {
      mockBiometricAvailable = false;
    }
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
      expect(deleteVaultItems).toHaveBeenCalledWith(mockUser.uid);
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

  it('does not render a Backup Restore button', async () => {
    renderProfileScreen({ user: mockUser });

    await waitFor(() => {
      expect(screen.getByText('Backup Old')).toBeTruthy();
    });
    expect(screen.queryByText('Backup Restore')).toBeNull();
    expect(screen.queryByText('Backup')).toBeNull();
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

  it('renders Backup Old for a logged-in user', async () => {
    renderProfileScreen({ user: mockUser });

    await waitFor(() => {
      expect(screen.getByText('Export')).toBeTruthy();
      expect(screen.getByText('Backup Old')).toBeTruthy();
    });
  });

  it('hides the Export section once migration reports no pending items', async () => {
    mockMigrationReport = {
      legacyTotal: 2,
      migrated: 2,
      quarantined: 0,
      pending: 0,
      quarantinedItems: [],
    };
    try {
      renderProfileScreen({ user: mockUser });

      await waitFor(() => {
        expect(screen.queryByText('Export')).toBeNull();
        expect(screen.queryByText('Backup Old')).toBeNull();
        expect(screen.queryByTestId('export-status')).toBeNull();
      });
      expect(exportItemsToCsv).not.toHaveBeenCalled();
    } finally {
      mockMigrationReport = null;
    }
  });

  it('keeps the Export section while migration still has pending items', async () => {
    mockMigrationReport = {
      legacyTotal: 2,
      migrated: 1,
      quarantined: 0,
      pending: 1,
      quarantinedItems: [],
    };
    try {
      renderProfileScreen({ user: mockUser });

      await waitFor(() => {
        expect(screen.getByText('Backup Old')).toBeTruthy();
      });
    } finally {
      mockMigrationReport = null;
    }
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
      expect(exportItemsToCsv).toHaveBeenCalledWith(mockUser.uid, mockVaultKey);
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

  it('renders the Import row for a signed-in user with an unlocked vault', async () => {
    renderProfileScreen({ user: mockUser });

    await waitFor(() => {
      expect(screen.getByText('Import')).toBeTruthy();
      expect(screen.getByTestId('import-button')).toBeTruthy();
    });
  });

  it('imports nothing when the picker is cancelled', async () => {
    (DocumentPicker.getDocumentAsync as jest.Mock).mockResolvedValue({
      canceled: true,
      assets: null,
    });
    renderProfileScreen({ user: mockUser });

    await act(async () => {
      fireEvent.press(screen.getByTestId('import-button'));
    });
    await waitFor(() => {
      expect(screen.getByText(/choose a CSV file to import/)).toBeTruthy();
    });
    await act(async () => {
      fireEvent.press(screen.getByText('Yes'));
    });

    await waitFor(() => {
      expect(screen.queryByText(/will override existing values/)).toBeNull();
    });
    expect(previewCsvImport).not.toHaveBeenCalled();
    expect(importCsvItems).not.toHaveBeenCalled();
    await waitFor(() => expect(mockSuspendAutoLock).toHaveBeenCalled());
    await waitFor(() => expect(mockResumeAutoLock).toHaveBeenCalled());
  });

  it('shows the pre-import report and writes only after it is confirmed', async () => {
    const preview = {
      rows: [{ name: 'email', value: 'email-secret', line: 2 }],
      malformedLines: [3],
      newCount: 1,
      updateCount: 0,
    };
    (DocumentPicker.getDocumentAsync as jest.Mock).mockResolvedValue({
      canceled: false,
      assets: [{ uri: 'file:///import.csv', name: 'alist-export.csv' }],
    });
    (FileSystem.readAsStringAsync as jest.Mock).mockResolvedValue(
      'key,value\nemail,email-secret\n'
    );
    (previewCsvImport as jest.Mock).mockResolvedValue(preview);
    (importCsvItems as jest.Mock).mockResolvedValue({
      created: 1,
      updated: 0,
      failed: 0,
      imported: 1,
      malformedLines: [3],
    });
    renderProfileScreen({ user: mockUser });

    await act(async () => {
      fireEvent.press(screen.getByTestId('import-button'));
    });
    await act(async () => {
      fireEvent.press(screen.getByText('Yes'));
    });
    await waitFor(() => {
      expect(screen.getByText(/will override existing values/)).toBeTruthy();
      expect(screen.getByText(/1 malformed row.*skipped/)).toBeTruthy();
    });
    expect(importCsvItems).not.toHaveBeenCalled();

    await act(async () => {
      fireEvent.press(screen.getByText('Yes'));
    });
    await waitFor(() => {
      expect(screen.getByTestId('import-status')).toHaveTextContent('Imported 1 item');
      expect(screen.getByTestId('import-status')).toHaveTextContent('1 new, 0 updated');
    });
    expect(importCsvItems).toHaveBeenCalledWith(
      mockUser.uid,
      mockVaultKey,
      preview.rows,
      preview.malformedLines
    );
    expect(mockSuspendAutoLock).toHaveBeenCalled();
    expect(mockResumeAutoLock).toHaveBeenCalled();
    expect(DocumentPicker.getDocumentAsync).toHaveBeenCalledWith({
      type: ['text/csv', 'text/comma-separated-values'],
      copyToCacheDirectory: false,
    });
    expect(FileSystem.readAsStringAsync).toHaveBeenCalledWith('file:///import.csv');
  });

  it('shows an error and writes nothing when the file cannot be parsed', async () => {
    (DocumentPicker.getDocumentAsync as jest.Mock).mockResolvedValue({
      canceled: false,
      assets: [{ uri: 'file:///import.csv', name: 'alist-export.csv' }],
    });
    (FileSystem.readAsStringAsync as jest.Mock).mockResolvedValue('key,value\n"unclosed\n');
    const parseError = new Error('CSV must start with a key,value header');
    parseError.name = 'CsvParseError';
    (previewCsvImport as jest.Mock).mockRejectedValue(parseError);
    renderProfileScreen({ user: mockUser });

    await act(async () => {
      fireEvent.press(screen.getByTestId('import-button'));
    });
    await act(async () => {
      fireEvent.press(screen.getByText('Yes'));
    });

    await waitFor(() => {
      expect(screen.getByTestId('import-status')).toHaveTextContent('Import failed');
    });
    expect(importCsvItems).not.toHaveBeenCalled();
  });
});
