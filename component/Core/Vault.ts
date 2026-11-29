import { utf8ToBytes } from '@noble/hashes/utils.js';
import * as LocalAuthentication from 'expo-local-authentication';
import * as SecureStore from 'expo-secure-store';
import { KdfParams, VaultProfile } from './DataModel';
import {
  base64ToBytes,
  bytesToBase64,
  bytesToCrockfordBase32,
  computeVerifier,
  crockfordBase32ToBytes,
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
 * password is rejected), is never stored or logged, and losing both
 * the master password and the recovery key means the vault is
 * unrecoverable — by design, and the UI must say so.
 *
 * Biometric unlock reuses the same Vault Key through a wrapped copy:
 * biometrics never store the master password, and the SecureStore
 * entry holds only a wrapping key, never the Vault Key itself. The
 * biometric prompt gates every biometric unlock, and any failure
 * falls back to the master-password form. The prompt also offers the
 * device credential (PIN/pattern/password) alongside biometrics, so
 * the device credential can unlock through it too. Residual risk (transformation
 * plan §5.4): until hardware backing is proven on a device, a
 * SecureStore-held wrapping key is exportable by a privileged process.
 * Device enrolment is a separate step; this module knows nothing
 * about it.
 *
 * Remembered unlock is the same wrapped-copy mechanism with no
 * prompt at all: it exists only while auto-lock is off, and it is
 * the deliberate trade-off that makes "remember the vault until
 * auto-lock is turned on" possible after the app process dies.
 * While its wrapping key is in SecureStore and its wrapped copy is
 * in the profile, anyone who can open the app on this device opens
 * the vault. The copy expires 30 days after the master-password
 * unlock that stored it; after that the master password must be
 * typed again to renew it, biometric unlocks do not renew it, and
 * biometric unlock is unavailable until the password is typed.
 * The provider must therefore remove both halves when auto-lock is
 * turned on and on every explicit lock, and must never attempt a
 * remembered restore while the persisted auto-lock preference is
 * on or the copy has expired. This module only stores, reads, and
 * removes the halves; it does not decide when they may be used.
 *
 * The recovery key is a third wrapped copy of the same Vault Key
 * (transformation plan §5.5). It is a fresh 256-bit random key,
 * shown to the user once in grouped Crockford base32 and never
 * stored, logged, or sent anywhere: the profile holds only its
 * wrapped copy. Entering it on any signed-in device unwraps the
 * Vault Key, after which a new master password must be set; that
 * reset replaces the recovery copy, so the used recovery key stops
 * working. Changing the master password while unlocked likewise
 * re-wraps the Vault Key under a new salt and re-issues the
 * recovery key when one was set up. The Vault Key itself never
 * rotates in either flow, so biometric and remembered copies,
 * which wrap the same key, keep working.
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

/** Minimum length for a newly created master password. */
export const MASTER_PASSWORD_MIN_LENGTH = 8;

export type MasterPasswordRequirementKey = 'minLength' | 'uppercase' | 'digit' | 'special';

export type PasswordStrength = 'weak' | 'fair' | 'good' | 'strong';

/**
 * Result of evaluating a candidate master password. The evaluation
 * never echoes the password itself. Strength is an estimate from
 * length and character variety only: it does not detect common,
 * reused, or breached passwords, and strength is not validity — an
 * invalid password can still rate higher than 'weak' on length and
 * variety alone. Character classes are ASCII: uppercase is A–Z,
 * digits are 0–9, and "special" is any character that is not an
 * ASCII letter or digit.
 */
export type MasterPasswordEvaluation = {
  isValid: boolean;
  strength: PasswordStrength;
  meetsMinLength: boolean;
  hasUppercase: boolean;
  hasDigit: boolean;
  hasSpecial: boolean;
  hasLowercase: boolean;
  missingRequirements: MasterPasswordRequirementKey[];
};

export function evaluateMasterPassword(password: string): MasterPasswordEvaluation {
  const meetsMinLength = password.length >= MASTER_PASSWORD_MIN_LENGTH;
  const hasUppercase = /[A-Z]/.test(password);
  const hasDigit = /[0-9]/.test(password);
  const hasSpecial = /[^A-Za-z0-9]/.test(password);
  const hasLowercase = /[a-z]/.test(password);
  const missingRequirements: MasterPasswordRequirementKey[] = [];
  if (!meetsMinLength) {
    missingRequirements.push('minLength');
  }
  if (!hasUppercase) {
    missingRequirements.push('uppercase');
  }
  if (!hasDigit) {
    missingRequirements.push('digit');
  }
  if (!hasSpecial) {
    missingRequirements.push('special');
  }
  const variety = [hasLowercase, hasUppercase, hasDigit, hasSpecial].filter(Boolean).length;
  const isValid = missingRequirements.length === 0;
  let strength: PasswordStrength;
  if (password.length >= 16 && variety === 4) {
    strength = 'strong';
  } else if (password.length >= 12 && variety >= 3) {
    strength = 'good';
  } else if (isValid || (password.length >= MASTER_PASSWORD_MIN_LENGTH && variety >= 3)) {
    strength = 'fair';
  } else {
    strength = 'weak';
  }
  return {
    isValid,
    strength,
    meetsMinLength,
    hasUppercase,
    hasDigit,
    hasSpecial,
    hasLowercase,
    missingRequirements,
  };
}

/** AAD binding the biometric-wrapped Vault Key to its purpose. */
export const BIOMETRIC_KEY_WRAP_AAD = 'aguslist:biometric:v1';

/** SecureStore entry holding only the biometric wrapping key, never the Vault Key. */
export const BIOMETRIC_WRAPPING_KEY_ALIAS = 'agus_list_biometric_wrapping_key';

/** AAD binding the recovery-wrapped Vault Key to its purpose. */
export const RECOVERY_KEY_WRAP_AAD = 'aguslist:recovery:v1';

/**
 * Formats a 256-bit recovery key for display and writing down:
 * Crockford base32 in 13 groups of 4 characters, separated by
 * hyphens. The grouped form is display only; `parseRecoveryKey`
 * accepts it with or without separators, in either case.
 */
export function formatRecoveryKey(recoveryKey: Uint8Array): string {
  if (recoveryKey.length !== VAULT_KEY_LENGTH) {
    throw new VaultUnlockError('A recovery key must be 32 bytes.');
  }
  const encoded = bytesToCrockfordBase32(recoveryKey);
  return encoded.match(/.{1,4}/g)?.join('-') ?? '';
}

/**
 * Parses a typed or pasted recovery key back to its 32 bytes.
 * Separators and case are ignored; anything else that does not
 * decode to exactly 32 bytes fails closed with a vault error, and
 * never produces a different key.
 */
export function parseRecoveryKey(text: string): Uint8Array {
  const cleaned = text.replace(/[\s-]/g, '').toUpperCase();
  let bytes: Uint8Array;
  try {
    bytes = crockfordBase32ToBytes(cleaned);
  } catch {
    throw new VaultUnlockError('The recovery key is not valid. Check the key and try again.');
  }
  if (bytes.length !== VAULT_KEY_LENGTH) {
    throw new VaultUnlockError('The recovery key is not valid. Check the key and try again.');
  }
  return bytes;
}

/** AAD binding the remembered-wrapped Vault Key to its purpose. */
export const REMEMBERED_KEY_WRAP_AAD = 'aguslist:remembered:v1';

/** SecureStore entry holding only the remembered wrapping key, never the Vault Key. */
export const REMEMBERED_WRAPPING_KEY_ALIAS = 'agus_list_remembered_wrapping_key';

/** How long a remembered wrapping key stays usable: 30 days from the master-password unlock that stored it. */
export const REMEMBERED_KEY_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * Whether the remembered copy in a profile is expired: no expiry
 * field (written before expiry existed) counts as expired, as does
 * an expiry at or before `nowMs`. Expiry is enforced by the app
 * reading the profile; the AEAD tag itself carries no time bound,
 * so callers must also delete the wrapping key once a copy has
 * expired rather than leaving both halves in place.
 */
export function isRememberedUnlockExpired(
  profile: VaultProfile,
  nowMs: number = Date.now()
): boolean {
  return profile.rememberedExpiresAt === undefined || nowMs >= profile.rememberedExpiresAt;
}

/**
 * Whether a profile carries a remembered copy whose expiry has
 * passed (or that never got an expiry). A profile with no
 * remembered copy at all is not blocked: biometrics keep working
 * for users who never relied on remembered unlock. A blocked
 * profile is a marker that the master password is compulsory:
 * only typing the password and storing a fresh copy clears it.
 */
export function hasExpiredRememberedUnlock(profile: VaultProfile | null): boolean {
  if (
    !profile ||
    profile.rememberedWrappedKey === undefined ||
    profile.rememberedWrapNonce === undefined
  ) {
    return false;
  }
  return isRememberedUnlockExpired(profile);
}

function defaultBiometricAdapter(): BiometricAdapter {
  return {
    hasHardware: () => LocalAuthentication.hasHardwareAsync(),
    isEnrolled: () => LocalAuthentication.isEnrolledAsync(),
    authenticate: async (promptMessage: string) => {
      // biometricsSecurityLevel 'weak' accepts every enrolled
      // biometric the system offers: strong (fingerprint, 3D face)
      // and weak (2D face) alike; the system prompt presents
      // whichever biometrics are enrolled, there is no in-app
      // selector. disableDeviceFallback must stay false: with it
      // true and no cancel label, Android builds a biometric-only
      // prompt with no negative button and no device-credential
      // path, which fails. With it false, the prompt also offers
      // the device credential (PIN/pattern/password) as a fallback.
      // Trade-off, stated plainly: the device credential then also
      // unlocks the vault through this prompt, not only biometrics.
      const result = await LocalAuthentication.authenticateAsync({
        promptMessage,
        disableDeviceFallback: false,
        biometricsSecurityLevel: 'weak',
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
  // The policy gates creation only: a profile created before the
  // policy existed still unlocks with its original password, so
  // existing users are never locked out by this check.
  if (!evaluateMasterPassword(password).isValid) {
    throw new VaultUnlockError(
      'The master password must be at least 8 characters long and include a capital letter, a number, and a special character.'
    );
  }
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
 *
 * Biometrics are unavailable while the profile carries an expired
 * remembered copy: the master password is compulsory then, to force
 * the password to be remembered and to renew the remembered copy.
 * The check runs before any biometric prompt is shown, so an
 * expired copy never prompts.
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
  if (hasExpiredRememberedUnlock(profile)) {
    throw new VaultUnlockError(
      'Remembered unlock has expired. Enter your master password to renew it. Biometric unlock is unavailable until then.'
    );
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
    // Spread preserves the remembered copy (and any other profile
    // fields); only the biometric halves are removed.
    const updated: VaultProfile = { ...profile, biometricEnabled: false };
    delete updated.biometricWrappedKey;
    delete updated.biometricWrapNonce;
    await store.saveVaultProfile(updated);
  }
}

/**
 * Enables remembered unlock for an already-unlocked vault, the
 * no-prompt counterpart of enableBiometrics: a fresh wrapping key
 * is stored in SecureStore and the Vault Key is stored only in
 * wrapped form in the vault profile, with an expiry 30 days ahead.
 * Re-enabling renews both the wrapping key and the expiry. If
 * saving the profile fails, the SecureStore entry is removed again
 * so no orphaned wrapping key remains. Callers must only call this
 * after a master-password unlock while auto-lock is off: biometric
 * unlocks must not call it, or the expiry would drift away from
 * the last master-password entry.
 */
export async function enableRememberedUnlock(
  vaultKey: Uint8Array,
  userId: string,
  store: VaultProfileStore,
  deps: VaultDeps = {}
): Promise<VaultProfile> {
  if (vaultKey.length !== VAULT_KEY_LENGTH) {
    throw new VaultUnlockError('The vault must be unlocked to remember it.');
  }
  const secureStore = deps.secureStore ?? defaultSecureStoreAdapter();
  const profile = await store.getVaultProfile(userId);
  if (!profile) {
    throw new VaultUnlockError('Set up the vault with a master password first.');
  }
  const wrappingKey = randomBytes(VAULT_KEY_LENGTH);
  try {
    const wrapped = wrapKey(vaultKey, wrappingKey, REMEMBERED_KEY_WRAP_AAD);
    await secureStore.setItem(REMEMBERED_WRAPPING_KEY_ALIAS, bytesToBase64(wrappingKey));
    try {
      const updated: VaultProfile = {
        ...profile,
        rememberedWrappedKey: wrapped.ciphertext,
        rememberedWrapNonce: wrapped.nonce,
        rememberedExpiresAt: Date.now() + REMEMBERED_KEY_TTL_MS,
      };
      await store.saveVaultProfile(updated);
      return updated;
    } catch (error) {
      await secureStore.deleteItem(REMEMBERED_WRAPPING_KEY_ALIAS);
      throw error;
    }
  } finally {
    zeroBytes(wrappingKey);
  }
}

/** Removes remembered unlock: the wrapping key and the wrapped copy. */
export async function disableRememberedUnlock(
  userId: string,
  store: VaultProfileStore,
  deps: VaultDeps = {}
): Promise<void> {
  const secureStore = deps.secureStore ?? defaultSecureStoreAdapter();
  // The wrapping key goes first: without it the wrapped copy in the
  // profile cannot be used even if saving the stripped profile fails.
  await secureStore.deleteItem(REMEMBERED_WRAPPING_KEY_ALIAS);
  const profile = await store.getVaultProfile(userId);
  if (profile) {
    const updated: VaultProfile = { ...profile };
    delete updated.rememberedWrappedKey;
    delete updated.rememberedWrapNonce;
    delete updated.rememberedExpiresAt;
    await store.saveVaultProfile(updated);
  }
}

/** Deletes only the remembered wrapping key from SecureStore. The profile copy is left untouched. */
export async function deleteRememberedWrappingKey(deps: VaultDeps = {}): Promise<void> {
  const secureStore = deps.secureStore ?? defaultSecureStoreAdapter();
  await secureStore.deleteItem(REMEMBERED_WRAPPING_KEY_ALIAS);
}

/**
 * Revokes remembered unlock, preserving an expired copy as the
 * marker that the master password is compulsory. When the copy has
 * expired, only the wrapping key is deleted: stripping the profile
 * copy too would erase the marker, and the next launch would offer
 * biometrics again without the password ever being typed. When the
 * copy has not expired, both halves are removed, as before.
 */
export async function revokeRememberedUnlock(
  userId: string,
  store: VaultProfileStore,
  deps: VaultDeps = {}
): Promise<void> {
  const profile = await store.getVaultProfile(userId);
  if (hasExpiredRememberedUnlock(profile)) {
    await deleteRememberedWrappingKey(deps);
    return;
  }
  await disableRememberedUnlock(userId, store, deps);
}

/**
 * Unlocks with the remembered copy, with no password and no
 * biometric prompt. Any failure (never enabled, expired, missing
 * wrapping key, authentication-tag failure) fails closed; callers
 * fall back to the master-password form, and re-entering the master
 * password renews the copy. The AEAD authentication tag on the
 * wrapped copy is the verification: a successful unwrap yields
 * exactly the Vault Key that was wrapped. Callers must only call
 * this while the persisted auto-lock preference is off.
 */
export async function unlockWithRememberedKey(
  userId: string,
  store: VaultProfileStore,
  deps: VaultDeps = {}
): Promise<UnlockResult> {
  const profile = await store.getVaultProfile(userId);
  if (!profile || !profile.rememberedWrappedKey || !profile.rememberedWrapNonce) {
    throw new VaultUnlockError('Remembered unlock is not set up for this vault.');
  }
  if (isRememberedUnlockExpired(profile)) {
    throw new VaultUnlockError(
      'Remembered unlock has expired. Enter your master password to renew it.'
    );
  }
  const secureStore = deps.secureStore ?? defaultSecureStoreAdapter();
  const wrappingKeyValue = await secureStore.getItem(REMEMBERED_WRAPPING_KEY_ALIAS);
  if (!wrappingKeyValue) {
    throw new VaultUnlockError('Remembered unlock is not set up for this vault.');
  }
  try {
    const vaultKey = unwrapKey(
      {
        ciphertext: profile.rememberedWrappedKey,
        nonce: profile.rememberedWrapNonce,
      },
      base64ToBytes(wrappingKeyValue),
      REMEMBERED_KEY_WRAP_AAD
    );
    return { vaultKey, profile, isNewProfile: false };
  } catch (error) {
    if (error instanceof VaultCryptoError) {
      throw new VaultUnlockError('Remembered unlock could not verify the vault key.');
    }
    throw error;
  }
}

/**
 * Whether biometric unlock can be attempted right now. Never throws.
 * An expired remembered copy makes it unavailable: the master
 * password is compulsory until a fresh copy is stored, so callers
 * that auto-prompt on availability must not prompt in that case.
 */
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
    if (hasExpiredRememberedUnlock(profile)) {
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

// ── Recovery key + master-password change ─────────────────────────────────
// The recovery key is a random key, never a password: it needs no KDF
// and is used directly as a wrapping key under its own AAD. Changing
// or resetting the master password derives a fresh master key under
// a fresh salt and re-wraps the same Vault Key, so items, biometric
// copies, and remembered copies keep working. The recovery copy is
// always replaced in the same save, so the previous recovery key
// stops working at the same moment the new password takes effect.

export type RecoveryKeyResult = {
  profile: VaultProfile;
  /** Display form of the recovery key. Shown once; never stored or logged. */
  recoveryKeyDisplay: string;
};

/**
 * Sets up (or re-issues) a recovery key for an already-unlocked
 * vault: a fresh random key wraps the Vault Key, the wrapped copy is
 * stored in the profile, and the display form is returned for the
 * caller to show exactly once. Re-issuing replaces the previous
 * wrapped copy, so the previous recovery key stops working. The
 * generated key bytes are wiped before returning; only the display
 * string leaves this function.
 */
export async function enableRecoveryKey(
  vaultKey: Uint8Array,
  userId: string,
  store: VaultProfileStore,
  _deps: VaultDeps = {}
): Promise<RecoveryKeyResult> {
  if (vaultKey.length !== VAULT_KEY_LENGTH) {
    throw new VaultUnlockError('The vault must be unlocked to set up a recovery key.');
  }
  const profile = await store.getVaultProfile(userId);
  if (!profile) {
    throw new VaultUnlockError('Set up the vault with a master password first.');
  }
  const recoveryKey = randomBytes(VAULT_KEY_LENGTH);
  try {
    const wrapped = wrapKey(vaultKey, recoveryKey, RECOVERY_KEY_WRAP_AAD);
    const updated: VaultProfile = {
      ...profile,
      recoveryWrappedKey: wrapped.ciphertext,
      recoveryWrapNonce: wrapped.nonce,
    };
    await store.saveVaultProfile(updated);
    return { profile: updated, recoveryKeyDisplay: formatRecoveryKey(recoveryKey) };
  } finally {
    zeroBytes(recoveryKey);
  }
}

/**
 * Unlocks with the recovery key: Firebase sign-in (already done by
 * the caller) plus the typed recovery key, on any device. The
 * expired-remembered marker does not block this path — the
 * recovery key is the way back in when the password is forgotten
 * — but the caller must still set a new master password before
 * the vault is usable, which replaces this recovery copy. Any
 * failure (never set up, malformed key, authentication-tag
 * failure) fails closed and wipes the parsed key before throwing.
 */
export async function unlockWithRecoveryKey(
  recoveryKeyText: string,
  userId: string,
  store: VaultProfileStore,
  _deps: VaultDeps = {}
): Promise<UnlockResult> {
  if (!userId) {
    throw new VaultUnlockError('A signed-in user is required to unlock the vault.');
  }
  const recoveryKey = parseRecoveryKey(recoveryKeyText);
  try {
    const profile = await store.getVaultProfile(userId);
    if (!profile || !profile.recoveryWrappedKey || !profile.recoveryWrapNonce) {
      throw new VaultUnlockError('Recovery unlock is not set up for this vault.');
    }
    try {
      const vaultKey = unwrapKey(
        {
          ciphertext: profile.recoveryWrappedKey,
          nonce: profile.recoveryWrapNonce,
        },
        recoveryKey,
        RECOVERY_KEY_WRAP_AAD
      );
      return { vaultKey, profile, isNewProfile: false };
    } catch (error) {
      if (error instanceof VaultCryptoError) {
        throw new VaultUnlockError('The recovery key could not be verified. It may be incorrect.');
      }
      throw error;
    }
  } finally {
    zeroBytes(recoveryKey);
  }
}

const MASTER_PASSWORD_POLICY_MESSAGE =
  'The master password must be at least 8 characters long and include a capital letter, a number, and a special character.';

/**
 * Re-wraps the Vault Key under a new master password: a fresh salt
 * and KDF parameters, a fresh verifier, and a fresh password-wrapped
 * copy. When `reissueRecoveryKey` is true, a fresh recovery key is
 * generated and its wrapped copy replaces any previous one in the
 * same save, and its display form is returned; otherwise the
 * profile's recovery fields are left exactly as they were. The
 * input Vault Key is never wiped by this helper: ownership stays
 * with the caller.
 */
async function saveProfileWithNewPassword(
  vaultKey: Uint8Array,
  newPassword: string,
  profile: VaultProfile,
  store: VaultProfileStore,
  deps: VaultDeps,
  reissueRecoveryKey: boolean
): Promise<{ profile: VaultProfile; recoveryKeyDisplay: string | null }> {
  const salt = randomBytes(SALT_LENGTH);
  const kdf: KdfParams = {
    kdf: 'pbkdf2-hmac-sha256',
    salt: bytesToBase64(salt),
    iterations: deps.kdfIterations ?? DEFAULT_KDF_ITERATIONS,
    dkLen: VAULT_KEY_LENGTH,
    version: 1,
  };
  const masterKey = await deriveMasterKey(newPassword, salt, {
    iterations: kdf.iterations,
    dkLen: kdf.dkLen,
  });
  let recoveryKey: Uint8Array | null = null;
  let recoveryKeyDisplay: string | null = null;
  try {
    const wrapped = wrapKey(vaultKey, masterKey, VAULT_KEY_WRAP_AAD);
    const updated: VaultProfile = {
      ...profile,
      kdf,
      verifier: computeVerifier(masterKey),
      wrappedVaultKey: wrapped.ciphertext,
      wrappedVaultKeyNonce: wrapped.nonce,
    };
    if (reissueRecoveryKey) {
      recoveryKey = randomBytes(VAULT_KEY_LENGTH);
      recoveryKeyDisplay = formatRecoveryKey(recoveryKey);
      const recoveryWrapped = wrapKey(vaultKey, recoveryKey, RECOVERY_KEY_WRAP_AAD);
      updated.recoveryWrappedKey = recoveryWrapped.ciphertext;
      updated.recoveryWrapNonce = recoveryWrapped.nonce;
    }
    await store.saveVaultProfile(updated);
    return { profile: updated, recoveryKeyDisplay };
  } finally {
    zeroBytes(masterKey);
    zeroBytes(recoveryKey);
  }
}

/**
 * Changes the master password from an unlocked vault, after
 * verifying the current password against the stored verifier.
 * A wrong current password or a new password that fails the
 * creation policy leaves the stored profile untouched. When a
 * recovery key was set up, it is re-issued and the display form
 * is returned; the previous recovery key stops working. The
 * Vault Key itself is unchanged, so biometric and remembered
 * copies keep working.
 */
export async function changeMasterPassword(
  currentPassword: string,
  newPassword: string,
  userId: string,
  store: VaultProfileStore,
  deps: VaultDeps = {}
): Promise<{ profile: VaultProfile; recoveryKeyDisplay: string | null }> {
  if (!evaluateMasterPassword(newPassword).isValid) {
    throw new VaultUnlockError(MASTER_PASSWORD_POLICY_MESSAGE);
  }
  const profile = await store.getVaultProfile(userId);
  if (!profile) {
    throw new VaultUnlockError('Set up the vault with a master password first.');
  }
  if (!profile.wrappedVaultKey || !profile.wrappedVaultKeyNonce) {
    throw new VaultUnlockError('This vault profile is incomplete and cannot be unlocked.');
  }
  if (profile.kdf.kdf !== 'pbkdf2-hmac-sha256' || profile.kdf.version !== 1) {
    throw new VaultUnlockError('This vault profile version is not supported.');
  }
  // One derivation proves the current password (verifier) and
  // unwraps the Vault Key; both the derived key and the unwrapped
  // copy are wiped here, never returned.
  let currentMasterKey: Uint8Array;
  try {
    currentMasterKey = await deriveMasterKey(currentPassword, base64ToBytes(profile.kdf.salt), {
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
    if (!verifierMatches(currentMasterKey, profile.verifier)) {
      throw new VaultUnlockError('The current master password is incorrect.');
    }
    let vaultKey: Uint8Array;
    try {
      vaultKey = unwrapKey(
        { ciphertext: profile.wrappedVaultKey, nonce: profile.wrappedVaultKeyNonce },
        currentMasterKey,
        VAULT_KEY_WRAP_AAD
      );
    } catch (error) {
      if (error instanceof VaultCryptoError) {
        throw new VaultUnlockError('The vault could not be unlocked.');
      }
      throw error;
    }
    try {
      return await saveProfileWithNewPassword(
        vaultKey,
        newPassword,
        profile,
        store,
        deps,
        profile.recoveryWrappedKey !== undefined
      );
    } finally {
      zeroBytes(vaultKey);
    }
  } finally {
    zeroBytes(currentMasterKey);
  }
}

/**
 * Sets a new master password after a recovery-key unlock, using the
 * Vault Key the recovery key already unwrapped. The old password
 * stops working and a fresh recovery key is always issued, so the
 * recovery key just used stops working too. The Vault Key itself is
 * unchanged and is never wiped by this function: ownership stays
 * with the caller, which holds it as the unlocked vault key.
 */
export async function resetMasterPasswordAfterRecovery(
  vaultKey: Uint8Array,
  newPassword: string,
  userId: string,
  store: VaultProfileStore,
  deps: VaultDeps = {}
): Promise<{ profile: VaultProfile; recoveryKeyDisplay: string }> {
  if (vaultKey.length !== VAULT_KEY_LENGTH) {
    throw new VaultUnlockError('The vault must be unlocked to reset the master password.');
  }
  if (!evaluateMasterPassword(newPassword).isValid) {
    throw new VaultUnlockError(MASTER_PASSWORD_POLICY_MESSAGE);
  }
  const profile = await store.getVaultProfile(userId);
  if (!profile) {
    throw new VaultUnlockError('Set up the vault with a master password first.');
  }
  const result = await saveProfileWithNewPassword(
    vaultKey,
    newPassword,
    profile,
    store,
    deps,
    true
  );
  // A recovery reset always re-issues, so the display form is
  // always present; the helper's nullable type covers the
  // change-password case, where no recovery key may exist.
  return { profile: result.profile, recoveryKeyDisplay: result.recoveryKeyDisplay as string };
}
