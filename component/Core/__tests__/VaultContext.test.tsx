import React from 'react';
import { Text } from 'react-native';
import { act, render, waitFor } from '@testing-library/react-native';
import { AppState } from 'react-native';
import { VaultProfile } from '../DataModel';
import { VaultProvider, useVaultContext, VaultContextValue } from '../VaultContext';
import {
  BiometricAdapter,
  SecureStoreAdapter,
  VaultProfileStore,
  enableBiometrics,
  unlockWithPassword,
} from '../Vault';

let captured: VaultContextValue | null = null;

function Probe() {
  captured = useVaultContext();
  return <Text testID="probe">{captured.locked ? 'locked' : 'unlocked'}</Text>;
}

function makeStore() {
  const profiles = new Map<string, VaultProfile>();
  const store: VaultProfileStore = {
    getVaultProfile: async (userId: string) => profiles.get(userId) ?? null,
    saveVaultProfile: async (profile: VaultProfile) => {
      profiles.set(profile.userId, profile);
    },
  };
  return { store, profiles };
}

const TEST_PASSWORD = 'Correct Horse 1!';
const DEPS = { kdfIterations: 100 };
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

describe('VaultProvider', () => {
  beforeEach(() => {
    captured = null;
  });

  it('starts locked with no key and unlocks with the master password', async () => {
    const { store } = makeStore();
    const { getByTestId } = render(
      <VaultProvider userId="u1" store={store} vaultDeps={DEPS}>
        <Probe />
      </VaultProvider>
    );
    expect(captured?.locked).toBe(true);
    expect(captured?.vaultKey).toBeNull();
    expect(getByTestId('probe').children).toEqual(['locked']);
    await waitFor(() => expect(captured?.needsSetup).toBe(true));

    let ok = false;
    await act(async () => {
      ok = await captured!.unlockWithPassword(TEST_PASSWORD);
    });
    expect(ok).toBe(true);
    expect(captured?.locked).toBe(false);
    expect(captured?.vaultKey).toHaveLength(32);
    expect(captured?.needsSetup).toBe(false);
    expect(getByTestId('probe').children).toEqual(['unlocked']);
  });

  it('keeps the vault locked and reports an error on a wrong password', async () => {
    const { store } = makeStore();
    await unlockWithPassword(TEST_PASSWORD, 'u1', store, DEPS);
    render(
      <VaultProvider userId="u1" store={store} vaultDeps={DEPS}>
        <Probe />
      </VaultProvider>
    );

    let ok = true;
    await act(async () => {
      ok = await captured!.unlockWithPassword('wrong horse');
    });
    expect(ok).toBe(false);
    expect(captured?.locked).toBe(true);
    expect(captured?.vaultKey).toBeNull();
    expect(captured?.unlockError).toMatch(/incorrect/i);
  });

  it('stays unlocked when auto-lock is off by default, even after the delay passes', async () => {
    const { store } = makeStore();
    render(
      <VaultProvider userId="u1" store={store} vaultDeps={DEPS} autoLockMs={100}>
        <Probe />
      </VaultProvider>
    );
    await act(async () => {
      await captured!.unlockWithPassword(TEST_PASSWORD);
    });
    expect(captured?.autoLockEnabled).toBe(false);
    const key = captured?.vaultKey as Uint8Array;
    expect(key).toHaveLength(32);
    expect(key.some((b) => b !== 0)).toBe(true);

    await sleep(200);
    expect(captured?.locked).toBe(false);
    expect(captured?.vaultKey).toBe(key);
  });

  it('auto-locks after the delay once auto-lock is turned on, and wipes the key bytes', async () => {
    const { store } = makeStore();
    render(
      <VaultProvider userId="u1" store={store} vaultDeps={DEPS} autoLockMs={100}>
        <Probe />
      </VaultProvider>
    );
    await act(async () => {
      await captured!.unlockWithPassword(TEST_PASSWORD);
    });
    expect(captured?.locked).toBe(false);

    act(() => {
      captured!.setAutoLockEnabled(true);
    });
    expect(captured?.autoLockEnabled).toBe(true);
    const key = captured?.vaultKey as Uint8Array;
    await waitFor(() => expect(captured?.locked).toBe(true), { timeout: 2000 });
    expect(captured?.vaultKey).toBeNull();
    expect(key).toEqual(new Uint8Array(32));
  });

  it('stops auto-locking when auto-lock is turned back off', async () => {
    const { store } = makeStore();
    render(
      <VaultProvider userId="u1" store={store} vaultDeps={DEPS} autoLockMs={100} autoLockEnabled>
        <Probe />
      </VaultProvider>
    );
    await act(async () => {
      await captured!.unlockWithPassword(TEST_PASSWORD);
    });
    act(() => {
      captured!.setAutoLockEnabled(false);
    });
    expect(captured?.autoLockEnabled).toBe(false);
    await sleep(200);
    expect(captured?.locked).toBe(false);
  });

  it('ignores non-positive auto-lock delays even when auto-lock is on', async () => {
    const { store } = makeStore();
    render(
      <VaultProvider userId="u1" store={store} vaultDeps={DEPS} autoLockMs={0} autoLockEnabled>
        <Probe />
      </VaultProvider>
    );
    await act(async () => {
      await captured!.unlockWithPassword(TEST_PASSWORD);
    });
    await sleep(150);
    expect(captured?.locked).toBe(false);
  });

  it('reschedules the auto-lock timer on activity while auto-lock is on', async () => {
    const { store } = makeStore();
    render(
      <VaultProvider userId="u1" store={store} vaultDeps={DEPS} autoLockMs={200} autoLockEnabled>
        <Probe />
      </VaultProvider>
    );
    await act(async () => {
      await captured!.unlockWithPassword(TEST_PASSWORD);
    });
    await sleep(100);
    act(() => {
      captured!.noteActivity();
    });
    await sleep(100);
    expect(captured?.locked).toBe(false);
    await waitFor(() => expect(captured?.locked).toBe(true), { timeout: 2000 });
  });

  it('locks immediately when the app moves to the background while auto-lock is on', async () => {
    const { store } = makeStore();
    let appStateHandler: ((state: string) => void) | null = null;
    const addEventListenerSpy = jest.spyOn(AppState, 'addEventListener').mockImplementation(((
      ...args: unknown[]
    ) => {
      appStateHandler = args[1] as (state: string) => void;
      return { remove: jest.fn() };
    }) as never);
    try {
      render(
        <VaultProvider userId="u1" store={store} vaultDeps={DEPS} autoLockEnabled>
          <Probe />
        </VaultProvider>
      );
      await act(async () => {
        await captured!.unlockWithPassword(TEST_PASSWORD);
      });
      expect(captured?.locked).toBe(false);

      act(() => {
        appStateHandler?.('background');
      });
      expect(captured?.locked).toBe(true);
      expect(captured?.vaultKey).toBeNull();

      await act(async () => {
        await captured!.unlockWithPassword(TEST_PASSWORD);
      });
      act(() => {
        appStateHandler?.('active');
      });
      expect(captured?.locked).toBe(false);
    } finally {
      addEventListenerSpy.mockRestore();
    }
  });

  it('does not lock when the app moves to the background while auto-lock is off', async () => {
    const { store } = makeStore();
    let appStateHandler: ((state: string) => void) | null = null;
    const addEventListenerSpy = jest.spyOn(AppState, 'addEventListener').mockImplementation(((
      ...args: unknown[]
    ) => {
      appStateHandler = args[1] as (state: string) => void;
      return { remove: jest.fn() };
    }) as never);
    try {
      render(
        <VaultProvider userId="u1" store={store} vaultDeps={DEPS}>
          <Probe />
        </VaultProvider>
      );
      await act(async () => {
        await captured!.unlockWithPassword(TEST_PASSWORD);
      });
      expect(captured?.autoLockEnabled).toBe(false);
      act(() => {
        appStateHandler?.('background');
      });
      expect(captured?.locked).toBe(false);
      expect(captured?.vaultKey).not.toBeNull();
    } finally {
      addEventListenerSpy.mockRestore();
    }
  });

  it('does not lock while auto-lock is suspended, and locks again after resuming', async () => {
    const { store } = makeStore();
    let appStateHandler: ((state: string) => void) | null = null;
    const addEventListenerSpy = jest.spyOn(AppState, 'addEventListener').mockImplementation(((
      ...args: unknown[]
    ) => {
      appStateHandler = args[1] as (state: string) => void;
      return { remove: jest.fn() };
    }) as never);
    try {
      render(
        <VaultProvider userId="u1" store={store} vaultDeps={DEPS} autoLockEnabled>
          <Probe />
        </VaultProvider>
      );
      await act(async () => {
        await captured!.unlockWithPassword(TEST_PASSWORD);
      });
      expect(captured?.locked).toBe(false);
      const resume = captured!.suspendAutoLock();
      act(() => {
        appStateHandler?.('background');
      });
      expect(captured?.locked).toBe(false);
      expect(captured?.vaultKey).not.toBeNull();
      act(() => {
        captured!.lock();
      });
      expect(captured?.locked).toBe(false);
      expect(captured?.vaultKey).not.toBeNull();

      act(() => {
        resume();
      });
      // During the grace period after resuming, a late background
      // event from returning to the foreground must not lock.
      act(() => {
        appStateHandler?.('background');
      });
      expect(captured?.locked).toBe(false);
      await sleep(2100);
      act(() => {
        appStateHandler?.('background');
      });
      expect(captured?.locked).toBe(true);
      expect(captured?.vaultKey).toBeNull();
    } finally {
      addEventListenerSpy.mockRestore();
    }
  });

  it('locks on demand and wipes the key bytes', async () => {
    const { store } = makeStore();
    render(
      <VaultProvider userId="u1" store={store} vaultDeps={DEPS}>
        <Probe />
      </VaultProvider>
    );
    await act(async () => {
      await captured!.unlockWithPassword(TEST_PASSWORD);
    });
    const key = captured?.vaultKey as Uint8Array;
    act(() => {
      captured!.lock();
    });
    expect(captured?.locked).toBe(true);
    expect(captured?.vaultKey).toBeNull();
    expect(key).toEqual(new Uint8Array(32));
    expect(captured?.unlockError).toBeNull();
  });

  it('reports needsSetup false when a profile already exists', async () => {
    const { store } = makeStore();
    await unlockWithPassword(TEST_PASSWORD, 'u1', store, DEPS);
    render(
      <VaultProvider userId="u1" store={store} vaultDeps={DEPS}>
        <Probe />
      </VaultProvider>
    );
    await waitFor(() => expect(captured?.needsSetup).toBe(false));
  });

  it('wipes the key bytes on unmount', async () => {
    const { store } = makeStore();
    const { unmount } = render(
      <VaultProvider userId="u1" store={store} vaultDeps={DEPS}>
        <Probe />
      </VaultProvider>
    );
    await act(async () => {
      await captured!.unlockWithPassword(TEST_PASSWORD);
    });
    const key = captured?.vaultKey as Uint8Array;
    unmount();
    expect(key).toEqual(new Uint8Array(32));
  });

  describe('biometrics', () => {
    function makeSecureStore() {
      const map = new Map<string, string>();
      const adapter: SecureStoreAdapter = {
        getItem: async (key: string) => map.get(key) ?? null,
        setItem: async (key: string, value: string) => {
          map.set(key, value);
        },
        deleteItem: async (key: string) => {
          map.delete(key);
        },
      };
      return adapter;
    }

    function makeBiometric(
      overrides: Partial<BiometricAdapter> = {}
    ): BiometricAdapter & { authenticate: jest.Mock } {
      const adapter: BiometricAdapter = {
        hasHardware: async () => true,
        isEnrolled: async () => true,
        authenticate: jest.fn(async () => true),
        ...overrides,
      };
      return adapter as BiometricAdapter & { authenticate: jest.Mock };
    }

    it('reports biometric availability after enablement and unlocks with biometrics', async () => {
      const { store } = makeStore();
      const secureStore = makeSecureStore();
      const biometric = makeBiometric();
      const deps = { ...DEPS, secureStore, biometric };
      render(
        <VaultProvider userId="u1" store={store} vaultDeps={deps}>
          <Probe />
        </VaultProvider>
      );
      await waitFor(() => expect(captured?.biometricAvailable).toBe(false));
      await act(async () => {
        await captured!.unlockWithPassword(TEST_PASSWORD);
        await captured!.enableBiometrics();
      });
      // Copy the bytes: lock() wipes the provider's key in place,
      // which would also zero a shared reference.
      const passwordKey = captured?.vaultKey ? new Uint8Array(captured.vaultKey) : null;
      expect(passwordKey).toHaveLength(32);
      await waitFor(() => expect(captured?.biometricAvailable).toBe(true));
      act(() => {
        captured!.lock();
      });
      expect(captured?.locked).toBe(true);
      let ok = false;
      await act(async () => {
        ok = await captured!.unlockWithBiometrics();
      });
      expect(ok).toBe(true);
      expect(captured?.vaultKey).toEqual(passwordKey);
    });

    it('keeps the vault locked and reports an error when biometric authentication fails', async () => {
      const { store } = makeStore();
      const secureStore = makeSecureStore();
      const unlocked = await unlockWithPassword(TEST_PASSWORD, 'u1', store, DEPS);
      await enableBiometrics(unlocked.vaultKey, 'u1', store, {
        secureStore,
        biometric: makeBiometric(),
      });
      const failing = makeBiometric({ authenticate: jest.fn(async () => false) });
      render(
        <VaultProvider
          userId="u1"
          store={store}
          vaultDeps={{ ...DEPS, secureStore, biometric: failing }}
        >
          <Probe />
        </VaultProvider>
      );
      await waitFor(() => expect(captured?.biometricAvailable).toBe(true));
      let ok = true;
      await act(async () => {
        ok = await captured!.unlockWithBiometrics();
      });
      expect(ok).toBe(false);
      expect(captured?.locked).toBe(true);
      expect(captured?.unlockError).toMatch(/biometric/i);
    });

    it('disables biometric unlock through the provider', async () => {
      const { store } = makeStore();
      const secureStore = makeSecureStore();
      const biometric = makeBiometric();
      render(
        <VaultProvider userId="u1" store={store} vaultDeps={{ ...DEPS, secureStore, biometric }}>
          <Probe />
        </VaultProvider>
      );
      await act(async () => {
        await captured!.unlockWithPassword(TEST_PASSWORD);
        await captured!.enableBiometrics();
      });
      await waitFor(() => expect(captured?.biometricAvailable).toBe(true));
      await act(async () => {
        await captured!.disableBiometrics();
      });
      expect(captured?.biometricAvailable).toBe(false);
    });
  });

  describe('legacy migration', () => {
    it('runs once per unlock and exposes the counts-only report', async () => {
      const { store } = makeStore();
      const runner = jest.fn(async () => ({
        legacyTotal: 2,
        migrated: 2,
        quarantined: 0,
        pending: 0,
        quarantinedItems: [],
      }));
      render(
        <VaultProvider userId="u1" store={store} vaultDeps={DEPS} migrationRunner={runner}>
          <Probe />
        </VaultProvider>
      );
      await act(async () => {
        await captured!.unlockWithPassword(TEST_PASSWORD);
      });
      await waitFor(() =>
        expect(captured?.migrationReport).toEqual({
          legacyTotal: 2,
          migrated: 2,
          quarantined: 0,
          pending: 0,
          quarantinedItems: [],
        })
      );
      expect(runner).toHaveBeenCalledTimes(1);
      expect(runner).toHaveBeenCalledWith('u1', expect.any(Uint8Array));

      act(() => {
        captured!.lock();
      });
      await act(async () => {
        await captured!.unlockWithPassword(TEST_PASSWORD);
      });
      await waitFor(() => expect(runner).toHaveBeenCalledTimes(2));
    });

    it('does not fail the unlock when migration fails', async () => {
      const { store } = makeStore();
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
      const runner = jest.fn(async () => {
        throw new Error('migration unavailable');
      });
      try {
        render(
          <VaultProvider userId="u1" store={store} vaultDeps={DEPS} migrationRunner={runner}>
            <Probe />
          </VaultProvider>
        );
        let ok = false;
        await act(async () => {
          ok = await captured!.unlockWithPassword(TEST_PASSWORD);
        });
        expect(ok).toBe(true);
        expect(captured?.locked).toBe(false);
        await waitFor(() => expect(runner).toHaveBeenCalledTimes(1));
        expect(captured?.migrationReport).toBeNull();
      } finally {
        warn.mockRestore();
      }
    });
  });
});
