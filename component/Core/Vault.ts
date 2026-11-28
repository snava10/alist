import { utf8ToBytes } from '@noble/hashes/utils.js';
import * as LocalAuthentication from 'expo-local-authentication';
import * as SecureStore from 'expo-secure-store';
import { KdfParams, VaultProfile } from './DataModel';
import {
  base64ToBytes,
  bytesToBase64,
  computeVerifier,
  DEFAULT_KDF_ITERATIONS,
  deriveMasterKey,
  equalBytes,
  randomBytes,
  SALT_LENGTH,
  unwrapKey,
  VAULT_KEY_LENGTH,
  VaultCryptoError,
  wrapKey,
  zeroBytes,
} from './VaultCrypto';

/**
 * Vault unlock with a separate master password. The password is
 * stretched with the versioned KDF in the vault profile to derive a
 * master key, which unwraps a distinct random Vault Key (transformation
 * plan §5.2). The Vault Key — never the master key — wraps per-item
 * keys, and only the Vault Key is held in memory by the vault provider.
 * The master key is wiped as soon as the vault key is unwrapped (or the
 * password is rejected), is never stored or logged, and there is no
 * recovery key or reset in this step: losing the master password means
 * the vault is unrecoverable.
 *
 * Biometric unlock reuses the same Vault Key through a wrapped copy:
 * biometrics never store the master password, and the SecureStore
 * entry holds only a wrapping key, never the Vault Key itself. The
 * biometric prompt gates every biometric unlock, and any failure
 * falls back to the master-password form. Residual risk (transformation
 * plan §5.4): until hardware backing is proven on a device, a
 * SecureStore-held wrapping key is exportable by a privileged process.
 * Device enrolment is a separate step; this module knows nothing
 * about it.
 *
 * Firestore access is injected through VaultProfileStore so unlock
 * stays storage-agnostic and testable without Firebase. Biometric and
 * SecureStore access are likewise injected through VaultDeps; the
 * defaults use expo-local-authentication and expo-secure-store.
 */

export class VaultUnlockError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VaultUnlockError';
  }
}

/** Firestore access for vault profiles, injected so unlock stays storage-agnostic. */
export type VaultProfileStore = {
  getVaultProfile: (userId: string) => Promise<VaultProfile | null>;
  saveVaultProfile: (profile: VaultProfile) => Promise<void>;
};

export type BiometricAdapter = {
  hasHardware: () => Promise<boolean>;
  isEnrolled: () => Promise<boolean>;
  authenticate: (promptMessage: string) => Promise<boolean>;
};

export type SecureStoreAdapter = {
  getItem: (key: string) => Promise<string | null>;
  setItem: (key: string, value: string) => Promise<void>;
  deleteItem: (key: string) => Promise<void>;
};

export type VaultDeps = {
  /** Iteration count for newly created profiles. Tests use a small count. */
  kdfIterations?: number;
  biometric?: BiometricAdapter;
  secureStore?: SecureStoreAdapter;
};

/** AAD binding the wrapped Vault Key to its purpose. */
export const VAULT_KEY_WRAP_AAD = 'aguslist:vault-key:v1';

/** AAD binding the biometric-wrapped Vault Key to its purpose. */
export const BIOMETRIC_KEY_WRAP_AAD = 'aguslist:biometric:v1';

/** SecureStore entry holding only the biometric wrapping key, never the Vault Key. */
export const BIOMETRIC_WRAPPING_KEY_ALIAS = 'agus_list_biometric_wrapping_key';

function defaultBiometricAdapter(): BiometricAdapter {
  return {
    hasHardware: () => LocalAuthentication.hasHardwareAsync(),
    isEnrolled: () => LocalAuthentication.isEnrolledAsync(),
    authenticate: async (promptMessage: string) => {
      const result = await LocalAuthentication.authenticateAsync({
        promptMessage,
        disableDeviceFallback: true,
      });
      return result.success;
    },
  };
}

function defaultSecureStoreAdapter(): SecureStoreAdapter {
  return {
    getItem: (key: string) => SecureStore.getItemAsync(key),
    setItem: (key: string, value: string) => SecureStore.setItemAsync(key, value),
    deleteItem: (key: string) => SecureStore.deleteItemAsync(key),
  };
}

export type UnlockResult = {
  /** Random Vault Key, held in memory only until lock. Never persisted. */
  vaultKey: Uint8Array;
  profile: VaultProfile;
  isNewProfile: boolean;
};

function verifierMatches(masterKey: Uint8Array, verifier: string): boolean {
  return equalBytes(utf8ToBytes(computeVerifier(masterKey)), utf8ToBytes(verifier));
}

async function unlockExistingProfile(password: string, profile: VaultProfile): Promise<Uint8Array> {
  if (profile.kdf.kdf !== 'pbkdf2-hmac-sha256' || profile.kdf.version !== 1) {
    throw new VaultUnlockError('This vault profile version is not supported.');
  }
  if (!profile.wrappedVaultKey || !profile.wrappedVaultKeyNonce) {
    throw new VaultUnlockError('This vault profile is incomplete and cannot be unlocked.');
  }
  let masterKey: Uint8Array;
  try {
    masterKey = await deriveMasterKey(password, base64ToBytes(profile.kdf.salt), {
      iterations: profile.kdf.iterations,
      dkLen: profile.kdf.dkLen,
    });
  } catch (error) {
    if (error instanceof VaultCryptoError) {
      throw new VaultUnlockError('The vault could not be unlocked.');
    }
    throw error;
  }
  try {
    if (!verifierMatches(masterKey, profile.verifier)) {
      throw new VaultUnlockError('The master password is incorrect.');
    }
    return unwrapKey(
      { ciphertext: profile.wrappedVaultKey, nonce: profile.wrappedVaultKeyNonce },
      masterKey,
      VAULT_KEY_WRAP_AAD
    );
  } catch (error) {
    if (error instanceof VaultUnlockError) {
      throw error;
    }
    throw new VaultUnlockError('The vault could not be unlocked.');
  } finally {
    zeroBytes(masterKey);
  }
}

async function createProfile(
  password: string,
  userId: string,
  store: VaultProfileStore,
  deps: VaultDeps
): Promise<UnlockResult> {
  const salt = randomBytes(SALT_LENGTH);
  const kdf: KdfParams = {
    kdf: 'pbkdf2-hmac-sha256',
    salt: bytesToBase64(salt),
    iterations: deps.kdfIterations ?? DEFAULT_KDF_ITERATIONS,
    dkLen: VAULT_KEY_LENGTH,
    version: 1,
  };
  const masterKey = await deriveMasterKey(password, salt, {
    iterations: kdf.iterations,
    dkLen: kdf.dkLen,
  });
  const vaultKey = randomBytes(VAULT_KEY_LENGTH);
  try {
    const wrapped = wrapKey(vaultKey, masterKey, VAULT_KEY_WRAP_AAD);
    const newProfile: VaultProfile = {
      userId,
      schemaVersion: 1,
      kdf,
      verifier: computeVerifier(masterKey),
      wrappedVaultKey: wrapped.ciphertext,
      wrappedVaultKeyNonce: wrapped.nonce,
      biometricEnabled: false,
    };
    await store.saveVaultProfile(newProfile);
    return { vaultKey, profile: newProfile, isNewProfile: true };
  } catch (error) {
    zeroBytes(vaultKey);
    throw error;
  } finally {
    zeroBytes(masterKey);
  }
}

/**
 * Unlocks with the master password. When no vault profile exists yet, this
 * first unlock creates the profile (salt, verifier, wrapped Vault Key)
 * for the signed-in account. A wrong password fails closed and wipes the
 * derived key before throwing; the stored profile is never modified by
 * a failed unlock.
 */
export async function unlockWithPassword(
  password: string,
  userId: string,
  store: VaultProfileStore,
  deps: VaultDeps = {}
): Promise<UnlockResult> {
  if (!userId) {
    throw new VaultUnlockError('A signed-in user is required to unlock the vault.');
  }
  if (!password) {
    throw new VaultUnlockError('A master password is required to unlock the vault.');
  }
  const profile = await store.getVaultProfile(userId);
  if (profile) {
    const vaultKey = await unlockExistingProfile(password, profile);
    return { vaultKey, profile, isNewProfile: false };
  }
  return createProfile(password, userId, store, deps);
}

/**
 * Unlocks with biometrics when biometric unlock was enabled after a
 * master-password unlock. Any failure (unavailable hardware, unenrolled
 * biometrics, failed prompt, missing wrapping key, authentication-tag
 * failure) fails closed; callers fall back to the master-password form.
 * The AEAD authentication tag on the wrapped copy is the verification:
 * a successful unwrap yields exactly the Vault Key that was wrapped.
 */
export async function unlockWithBiometrics(
  userId: string,
  store: VaultProfileStore,
  deps: VaultDeps = {}
): Promise<UnlockResult> {
  const profile = await store.getVaultProfile(userId);
  if (
    !profile ||
    !profile.biometricEnabled ||
    !profile.biometricWrappedKey ||
    !profile.biometricWrapNonce
  ) {
    throw new VaultUnlockError('Biometric unlock is not set up for this vault.');
  }
  const biometric = deps.biometric ?? defaultBiometricAdapter();
  const secureStore = deps.secureStore ?? defaultSecureStoreAdapter();
  let available = false;
  try {
    available = (await biometric.hasHardware()) && (await biometric.isEnrolled());
  } catch {
    available = false;
  }
  if (!available) {
    throw new VaultUnlockError('Biometrics are not available on this device.');
  }
  let authenticated = false;
  try {
    authenticated = await biometric.authenticate('Unlock your vault');
  } catch {
    authenticated = false;
  }
  if (!authenticated) {
    throw new VaultUnlockError('Biometric authentication did not succeed.');
  }
  const wrappingKeyValue = await secureStore.getItem(BIOMETRIC_WRAPPING_KEY_ALIAS);
  if (!wrappingKeyValue) {
    throw new VaultUnlockError('Biometric unlock is not set up for this vault.');
  }
  try {
    const vaultKey = unwrapKey(
      {
        ciphertext: profile.biometricWrappedKey,
        nonce: profile.biometricWrapNonce,
      },
      base64ToBytes(wrappingKeyValue),
      BIOMETRIC_KEY_WRAP_AAD
    );
    return { vaultKey, profile, isNewProfile: false };
  } catch (error) {
    if (error instanceof VaultCryptoError) {
      throw new VaultUnlockError('Biometric unlock could not verify the vault key.');
    }
    throw error;
  }
}

/**
 * Enables biometric unlock for an already-unlocked vault: a fresh
 * wrapping key is stored in SecureStore and the Vault Key is stored
 * only in wrapped form in the vault profile. If saving the profile
 * fails, the SecureStore entry is removed again so no orphaned
 * wrapping key remains.
 */
export async function enableBiometrics(
  vaultKey: Uint8Array,
  userId: string,
  store: VaultProfileStore,
  deps: VaultDeps = {}
): Promise<VaultProfile> {
  if (vaultKey.length !== VAULT_KEY_LENGTH) {
    throw new VaultUnlockError('The vault must be unlocked to enable biometrics.');
  }
  const secureStore = deps.secureStore ?? defaultSecureStoreAdapter();
  const profile = await store.getVaultProfile(userId);
  if (!profile) {
    throw new VaultUnlockError('Set up the vault with a master password first.');
  }
  const wrappingKey = randomBytes(VAULT_KEY_LENGTH);
  try {
    const wrapped = wrapKey(vaultKey, wrappingKey, BIOMETRIC_KEY_WRAP_AAD);
    await secureStore.setItem(BIOMETRIC_WRAPPING_KEY_ALIAS, bytesToBase64(wrappingKey));
    try {
      const updated: VaultProfile = {
        ...profile,
        biometricEnabled: true,
        biometricWrappedKey: wrapped.ciphertext,
        biometricWrapNonce: wrapped.nonce,
      };
      await store.saveVaultProfile(updated);
      return updated;
    } catch (error) {
      await secureStore.deleteItem(BIOMETRIC_WRAPPING_KEY_ALIAS);
      throw error;
    }
  } finally {
    zeroBytes(wrappingKey);
  }
}

/** Disables biometric unlock: removes the wrapping key and the wrapped copy. */
export async function disableBiometrics(
  userId: string,
  store: VaultProfileStore,
  deps: VaultDeps = {}
): Promise<void> {
  const secureStore = deps.secureStore ?? defaultSecureStoreAdapter();
  await secureStore.deleteItem(BIOMETRIC_WRAPPING_KEY_ALIAS);
  const profile = await store.getVaultProfile(userId);
  if (profile) {
    const updated: VaultProfile = {
      userId: profile.userId,
      schemaVersion: profile.schemaVersion,
      kdf: profile.kdf,
      verifier: profile.verifier,
      biometricEnabled: false,
      ...(profile.wrappedVaultKey !== undefined && profile.wrappedVaultKeyNonce !== undefined
        ? {
            wrappedVaultKey: profile.wrappedVaultKey,
            wrappedVaultKeyNonce: profile.wrappedVaultKeyNonce,
          }
        : {}),
    };
    await store.saveVaultProfile(updated);
  }
}

/** Whether biometric unlock can be attempted right now. Never throws. */
export async function isBiometricUnlockAvailable(
  userId: string,
  store: VaultProfileStore,
  deps: VaultDeps = {}
): Promise<boolean> {
  try {
    const profile = await store.getVaultProfile(userId);
    if (
      !profile ||
      !profile.biometricEnabled ||
      !profile.biometricWrappedKey ||
      !profile.biometricWrapNonce
    ) {
      return false;
    }
    const biometric = deps.biometric ?? defaultBiometricAdapter();
    return (await biometric.hasHardware()) && (await biometric.isEnrolled());
  } catch {
    return false;
  }
}

/** Wipes key material in place. The vault provider calls this on every lock. */
export function lockVaultKey(vaultKey: Uint8Array | null | undefined): void {
  zeroBytes(vaultKey);
}
