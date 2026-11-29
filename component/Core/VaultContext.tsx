import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { AppState, AppStateStatus } from 'react-native';
import { DEFAULT_AUTO_LOCK_MS, MigrationReport } from './DataModel';
import { runMigration } from './Migration';
import {
  getAutoLockEnabled,
  getVaultProfile,
  saveAutoLockEnabled,
  saveVaultProfile,
} from './Storage';
import {
  MasterPasswordEvaluation,
  VaultDeps,
  VaultProfileStore,
  VaultUnlockError,
  disableBiometrics,
  enableBiometrics,
  revokeRememberedUnlock,
  enableRememberedUnlock,
  evaluateMasterPassword,
  isBiometricUnlockAvailable,
  isRememberedUnlockExpired,
  lockVaultKey,
  unlockWithBiometrics,
  unlockWithPassword,
  unlockWithRememberedKey,
} from './Vault';

export type VaultContextValue = {
  userId: string;
  /** True while the vault key is absent from memory. Decrypted items must be cleared. */
  locked: boolean;
  /** In-memory Vault Key, or null while locked. Never persisted or logged. */
  vaultKey: Uint8Array | null;
  unlocking: boolean;
  unlockError: string | null;
  /** True when no vault profile exists yet; the first unlock creates it. */
  needsSetup: boolean | null;
  /** True when biometric unlock is set up and the device can prompt for it. */
  biometricAvailable: boolean;
  /** Counts-only report from the last one-time legacy migration run, if any. */
  migrationReport: MigrationReport | null;
  /**
   * Whether auto-lock is on. Off by default: the vault stays
   * unlocked after authentication, including after the app is
   * closed and reopened, with no further prompt. Anyone who can
   * open the app on this device can then read the vault until
   * auto-lock is turned on or the vault is locked explicitly.
   */
  autoLockEnabled: boolean;
  /** Turns auto-lock on or off. Turning it on revokes the remembered unlock; locking then follows the timer/background rules. */
  setAutoLockEnabled: (enabled: boolean) => void;
  unlockWithPassword: (password: string) => Promise<boolean>;
  /** Evaluates a candidate master password against the creation policy. */
  evaluateMasterPassword: (password: string) => MasterPasswordEvaluation;
  unlockWithBiometrics: () => Promise<boolean>;
  enableBiometrics: () => Promise<void>;
  disableBiometrics: () => Promise<void>;
  lock: () => void;
  noteActivity: () => void;
  /**
   * Suspends background/inactivity locking until the returned
   * function is called. For the system document picker, which
   * backgrounds the app while it is open.
   */
  suspendAutoLock: () => () => void;
};

const VaultContext = createContext<VaultContextValue | null>(null);

const EMPTY_VAULT_DEPS: VaultDeps = {};

export type MigrationRunner = (userId: string, vaultKey: Uint8Array) => Promise<MigrationReport>;

/** Per-device auto-lock preference storage. Defaults to AsyncStorage via Storage. */
export type AutoLockPreferenceStore = {
  getAutoLockEnabled: (userId: string) => Promise<boolean | null>;
  saveAutoLockEnabled: (userId: string, enabled: boolean) => Promise<void>;
};

export type VaultProviderProps = {
  userId: string;
  /** Whether auto-lock starts on. Off by default. When omitted, the stored per-device preference is loaded. */
  autoLockEnabled?: boolean;
  /** Inactivity delay used when auto-lock is on. Defaults to DEFAULT_AUTO_LOCK_MS (5 minutes). */
  autoLockMs?: number;
  store?: VaultProfileStore;
  /** Per-device auto-lock preference store. Defaults to the Storage layer. */
  autoLockStore?: AutoLockPreferenceStore;
  vaultDeps?: VaultDeps;
  /** One-time legacy migration runner. Defaults to the real migration job. */
  migrationRunner?: MigrationRunner;
  children: React.ReactNode;
};

/**
 * Holds the Vault Key in memory while unlocked. Locking (inactivity
 * timeout or background/inactive app state while auto-lock is on, or
 * an explicit call) wipes the key bytes. Auto-lock is off by
 * default, so after authentication the vault stays unlocked until
 * the switch is turned on — including across closing the app: while
 * auto-lock is off, a successful unlock also stores a remembered
 * wrapped copy (see Vault.ts), and a fresh provider restores from
 * it with no prompt, but only when the stored per-device preference
 * is off and the copy has not expired (30 days from the
 * master-password unlock that stored it; only another password
 * unlock renews it). Turning auto-lock on, or locking explicitly,
 * removes the remembered copy. Sign-out unmounts the provider, which wipes the
 * in-memory key; the remembered copy is already gone because
 * sign-out locks first. Each successful unlock runs the one-time
 * legacy migration once, in the background: newly migrated items
 * arrive through the live vault subscription, and a failed run
 * leaves everything pending for the next unlock without failing
 * the unlock itself.
 */
export function VaultProvider({
  userId,
  autoLockEnabled: autoLockEnabledProp,
  autoLockMs: initialAutoLockMs = DEFAULT_AUTO_LOCK_MS,
  store: storeProp,
  autoLockStore: autoLockStoreProp,
  vaultDeps = EMPTY_VAULT_DEPS,
  migrationRunner = runMigration,
  children,
}: VaultProviderProps) {
  const store = useMemo<VaultProfileStore>(
    () => storeProp ?? { getVaultProfile, saveVaultProfile },
    [storeProp]
  );
  const autoLockStore = useMemo<AutoLockPreferenceStore>(
    () => autoLockStoreProp ?? { getAutoLockEnabled, saveAutoLockEnabled },
    [autoLockStoreProp]
  );
  const [currentAutoLockMs] = useState(initialAutoLockMs);
  const [autoLockEnabled, setAutoLockEnabledState] = useState(autoLockEnabledProp ?? false);
  // Mirrors state for callbacks that must read the current value
  // without recreating on every toggle.
  const autoLockEnabledRef = useRef(autoLockEnabledProp ?? false);
  useEffect(() => {
    autoLockEnabledRef.current = autoLockEnabled;
  }, [autoLockEnabled]);
  const [vaultKey, setVaultKey] = useState<Uint8Array | null>(null);
  const [locked, setLocked] = useState(true);
  const [unlocking, setUnlocking] = useState(false);
  const [unlockError, setUnlockError] = useState<string | null>(null);
  const [needsSetup, setNeedsSetup] = useState<boolean | null>(null);
  const [biometricAvailable, setBiometricAvailable] = useState(false);
  const [migrationReport, setMigrationReport] = useState<MigrationReport | null>(null);

  const vaultKeyRef = useRef<Uint8Array | null>(null);
  const lockedRef = useRef(true);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const migrationStartedRef = useRef(false);
  const rememberedRestoreAttemptedRef = useRef(false);

  const runMigrationOnce = useCallback(
    (key: Uint8Array) => {
      if (migrationStartedRef.current) {
        return;
      }
      migrationStartedRef.current = true;
      Promise.resolve()
        .then(() => migrationRunner(userId, key))
        .then(
          (report) => {
            setMigrationReport(report);
          },
          (error) => {
            console.warn('Legacy item migration did not complete.', error);
          }
        );
    },
    [migrationRunner, userId]
  );

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  // While true, background/inactivity locking is suspended. The system
  // document picker backgrounds the app, so without this the vault
  // would lock (and wipe the key) the moment the picker opens, and
  // the import waiting on its result could never complete.
  const lockSuspendedRef = useRef(false);

  const lock = useCallback(() => {
    if (lockSuspendedRef.current) {
      return;
    }
    // An explicit lock while auto-lock is off revokes the remembered
    // copy, so signing out (which locks first) and signing back in
    // asks for the master password again. Locks fired by the timer
    // or backgrounding while auto-lock is on skip this: the copy was
    // already removed when auto-lock was turned on. Revocation keeps
    // an expired copy in the profile as the marker that the password
    // is compulsory; only a fresh password unlock clears it.
    if (!autoLockEnabledRef.current) {
      void revokeRememberedUnlock(userId, store, vaultDeps).catch(() => {
        // Best-effort revocation: the wrapping key is deleted
        // first, so a failed profile save still leaves any
        // remaining copy unusable.
      });
    }
    clearTimer();
    lockVaultKey(vaultKeyRef.current);
    vaultKeyRef.current = null;
    setVaultKey(null);
    setLocked(true);
    lockedRef.current = true;
    setUnlockError(null);
    migrationStartedRef.current = false;
  }, [clearTimer, store, userId, vaultDeps]);

  /**
   * Stores (or renews) the remembered copy for the current key,
   * while auto-lock is off. Only the master-password unlock calls
   * this, so the 30-day expiry runs from the last master-password
   * entry and biometric unlocks cannot renew it.
   */
  const rememberUnlockedVault = useCallback(
    async (key: Uint8Array) => {
      if (autoLockEnabledRef.current) {
        return;
      }
      try {
        await enableRememberedUnlock(key, userId, store, vaultDeps);
      } catch (error) {
        console.warn(
          'Remembered unlock could not be stored. The vault will ask for the master password on the next launch.',
          error
        );
      }
    },
    [store, userId, vaultDeps]
  );

  const handleSetAutoLockEnabled = useCallback(
    (enabled: boolean) => {
      autoLockEnabledRef.current = enabled;
      setAutoLockEnabledState(enabled);
      void (async () => {
        try {
          await autoLockStore.saveAutoLockEnabled(userId, enabled);
        } catch (error) {
          console.warn('The auto-lock preference could not be saved.', error);
        }
        if (enabled) {
          try {
            await revokeRememberedUnlock(userId, store, vaultDeps);
          } catch (error) {
            console.warn('The remembered unlock could not be removed.', error);
          }
        } else {
          const key = vaultKeyRef.current;
          if (key) {
            await rememberUnlockedVault(key);
          }
        }
      })();
      // Turning auto-lock on does not lock immediately: the
      // inactivity timer and background listener take over from
      // here. The remembered copy is already revoked above, and
      // the persisted preference gates any later restore.
    },
    [autoLockStore, rememberUnlockedVault, store, userId, vaultDeps]
  );

  const scheduleAutoLock = useCallback(() => {
    clearTimer();
    if (autoLockEnabled && currentAutoLockMs > 0) {
      timerRef.current = setTimeout(() => {
        lock();
      }, currentAutoLockMs);
    }
  }, [autoLockEnabled, currentAutoLockMs, clearTimer, lock]);

  const noteActivity = useCallback(() => {
    if (lockedRef.current) {
      return;
    }
    scheduleAutoLock();
  }, [scheduleAutoLock]);

  const suspendAutoLock = useCallback(() => {
    clearTimer();
    lockSuspendedRef.current = true;
    return () => {
      // Keep suspension for a short grace period: AppState
      // 'inactive' events from returning to the foreground can
      // arrive after the picker result does, and clearing the
      // flag immediately would let one of them lock the vault
      // before the import report is shown.
      setTimeout(() => {
        lockSuspendedRef.current = false;
        noteActivity();
      }, 2000);
    };
  }, [clearTimer, noteActivity]);

  // Key wipe on unmount only. This is a separate effect from the
  // AppState listener below: that effect re-runs (and its cleanup
  // runs) whenever the auto-lock switch changes, and wiping the key
  // there would zero the live key of an unlocked vault just for
  // flipping the switch.
  useEffect(
    () => () => {
      clearTimer();
      lockVaultKey(vaultKeyRef.current);
      vaultKeyRef.current = null;
    },
    [clearTimer]
  );

  // Auto-lock on background/inactive when the switch is on. With
  // auto-lock off, backgrounding never locks.
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state: AppStateStatus) => {
      if (
        autoLockEnabled &&
        (state === 'background' || state === 'inactive') &&
        !lockedRef.current
      ) {
        lock();
      }
    }) as unknown as { remove?: () => void } | (() => void) | undefined;
    return () => {
      if (typeof subscription === 'function') {
        subscription();
      } else {
        subscription?.remove?.();
      }
      clearTimer();
    };
  }, [autoLockEnabled, clearTimer, lock]);

  // Inactivity auto-lock while unlocked.
  useEffect(() => {
    if (!locked) {
      scheduleAutoLock();
    }
    return clearTimer;
  }, [locked, scheduleAutoLock, clearTimer]);

  // Load the stored auto-lock preference (when the provider was
  // not given one), whether a vault profile exists, for the lock
  // screen, and whether biometric unlock can be offered. When the
  // stored preference is off and the profile carries an unexpired
  // remembered copy, restore silently once, with no password and
  // no prompt. The preference is the gate: a stale copy left in the
  // shared profile by a failed revocation is never used while it is
  // on. An expired copy is removed instead of used: deleting the
  // wrapping key is what makes expiry real, since the AEAD tag
  // alone carries no time bound. `unlocking` is held during the
  // attempt so the lock screen's automatic biometric prompt does
  // not race the silent restore.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      let preference: boolean | null = null;
      if (autoLockEnabledProp === undefined) {
        try {
          preference = await autoLockStore.getAutoLockEnabled(userId);
        } catch {
          preference = null;
        }
        if (!cancelled && preference !== null) {
          autoLockEnabledRef.current = preference;
          setAutoLockEnabledState(preference);
        }
      }
      let profile: Awaited<ReturnType<typeof store.getVaultProfile>> = null;
      let profileFailed = false;
      try {
        profile = await store.getVaultProfile(userId);
      } catch {
        profileFailed = true;
      }
      if (cancelled) {
        return;
      }
      setNeedsSetup(profileFailed ? null : profile === null);
      isBiometricUnlockAvailable(userId, store, vaultDeps)
        .then((available) => {
          if (!cancelled) {
            setBiometricAvailable(available);
          }
        })
        .catch(() => {
          if (!cancelled) {
            setBiometricAvailable(false);
          }
        });
      const autoLockIsOff =
        autoLockEnabledProp === undefined ? preference !== true : !autoLockEnabledRef.current;
      const hasRememberedCopy =
        profile !== null &&
        profile.rememberedWrappedKey !== undefined &&
        profile.rememberedWrapNonce !== undefined;
      if (profile !== null && hasRememberedCopy && isRememberedUnlockExpired(profile)) {
        // Expired regardless of the preference: remove the wrapping
        // key now, so the next launch does not have to, and keep the
        // expired copy in the profile as the marker that biometrics
        // stay unavailable until the master password renews it. The
        // user is asked for the master password, which renews it.
        rememberedRestoreAttemptedRef.current = true;
        void revokeRememberedUnlock(userId, store, vaultDeps).catch(() => {
          // Best-effort cleanup; the copy stays expired and unusable
          // through the app, and the next launch retries removal.
        });
      } else if (!rememberedRestoreAttemptedRef.current && autoLockIsOff && hasRememberedCopy) {
        rememberedRestoreAttemptedRef.current = true;
        setUnlocking(true);
        try {
          const result = await unlockWithRememberedKey(userId, store, vaultDeps);
          if (cancelled) {
            lockVaultKey(result.vaultKey);
            return;
          }
          vaultKeyRef.current = result.vaultKey;
          setVaultKey(result.vaultKey);
          setLocked(false);
          lockedRef.current = false;
          setNeedsSetup(false);
          runMigrationOnce(result.vaultKey);
        } catch {
          // Stay locked: the password/biometric form remains.
        } finally {
          if (!cancelled) {
            setUnlocking(false);
          }
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [userId, store, vaultDeps, autoLockEnabledProp, autoLockStore, runMigrationOnce]);

  const refreshBiometricAvailable = useCallback(async () => {
    const available = await isBiometricUnlockAvailable(userId, store, vaultDeps).catch(() => false);
    setBiometricAvailable(available);
  }, [store, userId, vaultDeps]);

  const handleUnlockWithPassword = useCallback(
    async (password: string): Promise<boolean> => {
      setUnlocking(true);
      setUnlockError(null);
      try {
        const result = await unlockWithPassword(password, userId, store, vaultDeps);
        vaultKeyRef.current = result.vaultKey;
        setVaultKey(result.vaultKey);
        setLocked(false);
        lockedRef.current = false;
        setNeedsSetup(false);
        await rememberUnlockedVault(result.vaultKey);
        // The password may have renewed an expired remembered copy,
        // which unblocks biometrics; refresh so the switch and any
        // later prompt reflect the renewed profile.
        await refreshBiometricAvailable();
        runMigrationOnce(result.vaultKey);
        return true;
      } catch (error) {
        setUnlockError(
          error instanceof VaultUnlockError ? error.message : 'Unlock failed. Please try again.'
        );
        return false;
      } finally {
        setUnlocking(false);
      }
    },
    [store, userId, vaultDeps, runMigrationOnce, rememberUnlockedVault, refreshBiometricAvailable]
  );

  const handleUnlockWithBiometrics = useCallback(async (): Promise<boolean> => {
    setUnlocking(true);
    setUnlockError(null);
    try {
      const result = await unlockWithBiometrics(userId, store, vaultDeps);
      vaultKeyRef.current = result.vaultKey;
      setVaultKey(result.vaultKey);
      setLocked(false);
      lockedRef.current = false;
      setNeedsSetup(false);
      // Deliberately no remembered renewal here: the 30-day expiry
      // is anchored to the last master-password entry. This handler
      // cannot run while the copy is expired at all, because the
      // biometric gate in Vault.ts rejects it before any prompt;
      // only the password path renews the copy.
      runMigrationOnce(result.vaultKey);
      return true;
    } catch (error) {
      setUnlockError(
        error instanceof VaultUnlockError
          ? error.message
          : 'Biometric unlock failed. Enter your master password.'
      );
      return false;
    } finally {
      setUnlocking(false);
    }
  }, [store, userId, vaultDeps, runMigrationOnce]);

  const handleEnableBiometrics = useCallback(async () => {
    const key = vaultKeyRef.current;
    if (!key) {
      throw new VaultUnlockError('The vault must be unlocked to enable biometrics.');
    }
    await enableBiometrics(key, userId, store, vaultDeps);
    await refreshBiometricAvailable();
  }, [refreshBiometricAvailable, store, userId, vaultDeps]);

  const handleDisableBiometrics = useCallback(async () => {
    await disableBiometrics(userId, store, vaultDeps);
    setBiometricAvailable(false);
  }, [store, userId, vaultDeps]);

  const value = useMemo<VaultContextValue>(
    () => ({
      userId,
      locked,
      vaultKey,
      unlocking,
      unlockError,
      needsSetup,
      biometricAvailable,
      migrationReport,
      autoLockEnabled,
      setAutoLockEnabled: handleSetAutoLockEnabled,
      unlockWithPassword: handleUnlockWithPassword,
      evaluateMasterPassword,
      unlockWithBiometrics: handleUnlockWithBiometrics,
      enableBiometrics: handleEnableBiometrics,
      disableBiometrics: handleDisableBiometrics,
      lock,
      noteActivity,
      suspendAutoLock,
    }),
    [
      userId,
      locked,
      vaultKey,
      unlocking,
      unlockError,
      needsSetup,
      biometricAvailable,
      migrationReport,
      autoLockEnabled,
      handleSetAutoLockEnabled,
      handleUnlockWithPassword,
      handleUnlockWithBiometrics,
      handleEnableBiometrics,
      handleDisableBiometrics,
      lock,
      noteActivity,
      suspendAutoLock,
    ]
  );

  return <VaultContext.Provider value={value}>{children}</VaultContext.Provider>;
}

export function useVaultContext(): VaultContextValue {
  const context = useContext(VaultContext);
  if (!context) {
    throw new Error('useVaultContext must be used within a VaultProvider');
  }
  return context;
}

/** Returns null outside a VaultProvider, for screens also rendered standalone. */
export function useVaultContextOptional(): VaultContextValue | null {
  return useContext(VaultContext);
}
