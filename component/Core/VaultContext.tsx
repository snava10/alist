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
import { getVaultProfile, saveVaultProfile } from './Storage';
import {
  MasterPasswordEvaluation,
  VaultDeps,
  VaultProfileStore,
  VaultUnlockError,
  disableBiometrics,
  enableBiometrics,
  evaluateMasterPassword,
  isBiometricUnlockAvailable,
  lockVaultKey,
  unlockWithBiometrics,
  unlockWithPassword,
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
  /** Whether auto-lock is on. Off by default: the vault stays unlocked after authentication. */
  autoLockEnabled: boolean;
  /** Turns auto-lock on or off. */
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

export type VaultProviderProps = {
  userId: string;
  /** Whether auto-lock starts on. Off by default. */
  autoLockEnabled?: boolean;
  /** Inactivity delay used when auto-lock is on. Defaults to DEFAULT_AUTO_LOCK_MS (5 minutes). */
  autoLockMs?: number;
  store?: VaultProfileStore;
  vaultDeps?: VaultDeps;
  /** One-time legacy migration runner. Defaults to the real migration job. */
  migrationRunner?: MigrationRunner;
  children: React.ReactNode;
};

/**
 * Holds the Vault Key in memory only. Locking (inactivity timeout or
 * background/inactive app state while auto-lock is on, sign-out via
 * unmount, or an explicit call) wipes the key bytes. Auto-lock is
 * off by default, so after authentication the vault stays unlocked
 * until the switch is turned on. Each successful unlock runs the one-time
 * legacy migration once, in the background: newly migrated items
 * arrive through the live vault subscription, and a failed run
 * leaves everything pending for the next unlock without failing
 * the unlock itself.
 */
export function VaultProvider({
  userId,
  autoLockEnabled: initialAutoLockEnabled = false,
  autoLockMs: initialAutoLockMs = DEFAULT_AUTO_LOCK_MS,
  store: storeProp,
  vaultDeps = EMPTY_VAULT_DEPS,
  migrationRunner = runMigration,
  children,
}: VaultProviderProps) {
  const store = useMemo<VaultProfileStore>(
    () => storeProp ?? { getVaultProfile, saveVaultProfile },
    [storeProp]
  );
  const [currentAutoLockMs] = useState(initialAutoLockMs);
  const [autoLockEnabled, setAutoLockEnabled] = useState(initialAutoLockEnabled);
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
    clearTimer();
    lockVaultKey(vaultKeyRef.current);
    vaultKeyRef.current = null;
    setVaultKey(null);
    setLocked(true);
    lockedRef.current = true;
    setUnlockError(null);
    migrationStartedRef.current = false;
  }, [clearTimer]);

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

  // Auto-lock on background/inactive when the switch is on, and
  // key wipe on unmount. With auto-lock off, backgrounding never locks.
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
      lockVaultKey(vaultKeyRef.current);
      vaultKeyRef.current = null;
    };
  }, [autoLockEnabled, clearTimer, lock]);

  // Inactivity auto-lock while unlocked.
  useEffect(() => {
    if (!locked) {
      scheduleAutoLock();
    }
    return clearTimer;
  }, [locked, scheduleAutoLock, clearTimer]);

  // Load whether a vault profile exists, for the lock screen, and
  // whether biometric unlock can be offered.
  useEffect(() => {
    let cancelled = false;
    store
      .getVaultProfile(userId)
      .then((profile) => {
        if (!cancelled) {
          setNeedsSetup(profile === null);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setNeedsSetup(null);
        }
      });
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
    return () => {
      cancelled = true;
    };
  }, [userId, store, vaultDeps]);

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
    [store, userId, vaultDeps, runMigrationOnce]
  );

  const refreshBiometricAvailable = useCallback(async () => {
    const available = await isBiometricUnlockAvailable(userId, store, vaultDeps).catch(() => false);
    setBiometricAvailable(available);
  }, [store, userId, vaultDeps]);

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
      setAutoLockEnabled,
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
      setAutoLockEnabled,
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
