import { pbkdf2Async } from '@noble/hashes/pbkdf2.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { utf8ToBytes } from '@noble/hashes/utils.js';
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { bytesToUtf8 } from '@noble/ciphers/utils.js';
import { pbkdf2 as nativePbkdf2 } from 'react-native-quick-crypto';
import * as Crypto from 'expo-crypto';
import { decode as base64Decode, encode as base64Encode } from 'base-64';
import { KdfParams, VaultItemDocument } from './DataModel';
import { validateVaultItemPayload } from './Contracts';

/**
 * Vault cryptography: envelope encryption with XChaCha20-Poly1305 and
 * PBKDF2-HMAC-SHA256 key derivation. No key, password, plaintext, or
 * ciphertext is ever logged from this module. Keys are wiped with
 * zeroBytes when they leave use.
 *
 * Dependency review (Step 3 spike):
 * - `@noble/ciphers` 2.4.0: Cure53-audited (Sep 2024, v1.0.0, scope:
 *   everything), actively maintained, pure JS with no native code, so it
 *   runs under Hermes. Provides XChaCha20-Poly1305 here.
 * - `@noble/hashes` 2.4.0: Cure53-audited (Jan 2022, v1.0.0, scope:
 *   everything except blake3, sha3-addons, sha1, and argon2). PBKDF2 and
 *   SHA-256 used here are in scope. Pure JS, no native code.
 * - `expo-crypto` (already a dependency) supplies randomness only via
 *   `getRandomValues`. It exposes no PBKDF2 API, so the KDF cannot come
 *   from it; the KDF comes from `@noble/hashes` instead.
 *
 * KDF spike decision (transformation plan decision D2), revised by the
 * native-KDF spike: Argon2id is preferred but is NOT used. The Argon2
 * implementation in `@noble/hashes` is experimental and explicitly
 * outside the Cure53 audit scope; `react-native-argon2` 2.0.1 is
 * unmaintained (React Native 0.60–0.63, published four years ago); the
 * only newer Expo binding, `@sonnetstationsolutions/expo-argon2` 0.1.1,
 * is unaudited, has a single maintainer, and targets Expo 56 / React
 * Native 0.85 while this project is on Expo 55. The recorded PBKDF2
 * fallback is therefore used, with versioned parameters in the vault
 * profile (Step 2) so the KDF can be upgraded later without
 * re-encrypting everything.
 *
 * Implementation review for the PBKDF2 computation itself: pure-JS
 * PBKDF2 at 600,000 iterations measured over 4 minutes without
 * finishing on the emulator (Hermes), while the same work takes
 * ~0.4s in Node — so derivation runs natively via
 * `react-native-quick-crypto` 1.1.10 (Margelo, actively maintained;
 * releases through Oct 2026 bundling static OpenSSL 3.6.x with
 * verified libsodium sources; pure C++/JSI Nitro modules, New
 * Architecture, installed through its Expo config plugin). No
 * independent third-party audit of that library itself was located;
 * its primitives are OpenSSL/libsodium and it is well-tested per its
 * README. `@noble/hashes` PBKDF2 remains as the fallback when the
 * native module is unavailable (stale dev build, tests without the
 * mock); both paths produce identical output for identical inputs,
 * verified by known-answer vectors and cross-implementation tests.
 * A device benchmark of the native path is part of this spike.
 */

export class VaultCryptoError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VaultCryptoError';
  }
}

export const VAULT_KEY_LENGTH = 32;
export const ITEM_KEY_LENGTH = 32;
export const NONCE_LENGTH = 24;
export const SALT_LENGTH = 16;

/** OWASP iteration count for PBKDF2-HMAC-SHA256. */
export const DEFAULT_KDF_ITERATIONS = 600_000;

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return base64Encode(binary);
}

export function base64ToBytes(value: string): Uint8Array {
  const binary = base64Decode(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/** Cryptographically secure random bytes from the platform CSPRNG. */
export function randomBytes(length: number): Uint8Array {
  if (!Number.isInteger(length) || length <= 0) {
    throw new VaultCryptoError('randomBytes requires a positive length');
  }
  return Crypto.getRandomValues(new Uint8Array(length));
}

/** Overwrite key material in place. Callers must zero keys when done with them. */
export function zeroBytes(bytes: Uint8Array | null | undefined): void {
  if (bytes) {
    bytes.fill(0);
  }
}

/**
 * Crockford base32 alphabet, without the characters that are easily
 * confused when a user types a key from paper: I, L, O, and U are
 * excluded. This is an encoding only — never encryption — used so a
 * 256-bit recovery key can be written down and typed back. Decoding
 * accepts lowercase input and the I/L/O aliases (I and L read as 1,
 * O reads as 0), as in the Crockford specification.
 */
const CROCKFORD_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

const CROCKFORD_VALUES = new Map<string, number>(
  [...CROCKFORD_ALPHABET].map((char, index) => [char, index] as [string, number])
);
CROCKFORD_VALUES.set('I', 1);
CROCKFORD_VALUES.set('L', 1);
CROCKFORD_VALUES.set('O', 0);

/** Encodes bytes as Crockford base32, without padding or separators. */
export function bytesToCrockfordBase32(bytes: Uint8Array): string {
  let result = '';
  let buffer = 0;
  let bits = 0;
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      result += CROCKFORD_ALPHABET[(buffer >> bits) & 31];
    }
  }
  if (bits > 0) {
    result += CROCKFORD_ALPHABET[(buffer << (5 - bits)) & 31];
  }
  return result;
}

/**
 * Decodes Crockford base32 to bytes. Rejects empty input, characters
 * outside the alphabet, and encodings whose unused trailing bits are
 * not zero, so a mistyped key fails closed instead of decoding to
 * a different key.
 */
export function crockfordBase32ToBytes(value: string): Uint8Array {
  if (value.length === 0) {
    throw new VaultCryptoError('Crockford base32 input must not be empty');
  }
  const bytes: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (const rawChar of value.toUpperCase()) {
    const digit = CROCKFORD_VALUES.get(rawChar);
    if (digit === undefined) {
      throw new VaultCryptoError('Crockford base32 input has an invalid character');
    }
    buffer = (buffer << 5) | digit;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >> bits) & 0xff);
    }
  }
  if (bits > 0 && (buffer & ((1 << bits) - 1)) !== 0) {
    throw new VaultCryptoError('Crockford base32 input has non-zero trailing bits');
  }
  return new Uint8Array(bytes);
}

/** Length-and-content comparison that does not short-circuit on the first difference. */
export function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  }
  return diff === 0;
}

/** Random UUID v4 from the platform CSPRNG. Document IDs never derive from content. */
export function newItemId(): string {
  const bytes = randomBytes(16);
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Derive with the native module (OpenSSL via Nitro/JSI). */
function deriveWithNative(
  password: string,
  salt: Uint8Array,
  iterations: number,
  dkLen: number
): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    try {
      nativePbkdf2(password, salt, iterations, dkLen, 'sha256', (err, derivedKey) => {
        if (err || !derivedKey) {
          reject(err ?? new Error('Native key derivation failed'));
          return;
        }
        resolve(new Uint8Array(derivedKey));
      });
    } catch (error) {
      reject(error);
    }
  });
}

/**
 * Derive the master key from a master password and per-account salt.
 * Derivation runs natively when the native module is linked; when it
 * is unavailable (stale dev build, or a host without it), derivation
 * falls back to the pure-JS implementation with identical output.
 * The async variants keep long derivations off the render path.
 */
export async function deriveMasterKey(
  password: string,
  salt: Uint8Array,
  params: Pick<KdfParams, 'iterations' | 'dkLen'>
): Promise<Uint8Array> {
  if (!password) {
    throw new VaultCryptoError('Master password is required');
  }
  if (salt.length === 0) {
    throw new VaultCryptoError('KDF salt is required');
  }
  // Production salts are always SALT_LENGTH bytes (generated with
  // randomBytes at profile creation in Step 5). Derivation itself accepts
  // any non-empty salt so published KDF vectors remain testable.
  if (!Number.isInteger(params.iterations) || params.iterations <= 0) {
    throw new VaultCryptoError('KDF iteration count is invalid');
  }
  if (!Number.isInteger(params.dkLen) || params.dkLen <= 0) {
    throw new VaultCryptoError('KDF derived key length is invalid');
  }
  try {
    return await deriveWithNative(password, salt, params.iterations, params.dkLen);
  } catch {
    try {
      return await pbkdf2Async(sha256, utf8ToBytes(password), salt, {
        c: params.iterations,
        dkLen: params.dkLen,
      });
    } catch {
      throw new VaultCryptoError('Failed to derive the master key');
    }
  }
}

/** Password verifier: SHA-256 of the derived key, stored in the vault profile. */
export function computeVerifier(masterKey: Uint8Array): string {
  return bytesToBase64(sha256(masterKey));
}

function itemAad(itemId: string, version: number): Uint8Array {
  return utf8ToBytes(`item:${itemId}:${version}`);
}

function itemKeyWrapAad(itemId: string, version: number): string {
  return `item-key:${itemId}:${version}`;
}

export type WrappedKey = {
  ciphertext: string;
  nonce: string;
};

/**
 * Wrap a key under a wrapping key with a fresh random nonce and
 * caller-supplied AAD. The AAD binds the wrapped key to its purpose
 * (for example, one item at one version); a wrapped key presented with
 * different AAD fails to unwrap.
 */
export function wrapKey(keyToWrap: Uint8Array, wrappingKey: Uint8Array, aad: string): WrappedKey {
  if (wrappingKey.length !== VAULT_KEY_LENGTH) {
    throw new VaultCryptoError('Wrapping key has an unexpected length');
  }
  if (!aad) {
    throw new VaultCryptoError('Key wrapping requires AAD');
  }
  const nonce = randomBytes(NONCE_LENGTH);
  const ciphertext = xchacha20poly1305(wrappingKey, nonce, utf8ToBytes(aad)).encrypt(keyToWrap);
  return { ciphertext: bytesToBase64(ciphertext), nonce: bytesToBase64(nonce) };
}

/** Unwrap a key; any authentication failure rejects without detail. */
export function unwrapKey(wrapped: WrappedKey, wrappingKey: Uint8Array, aad: string): Uint8Array {
  if (wrappingKey.length !== VAULT_KEY_LENGTH) {
    throw new VaultCryptoError('Wrapping key has an unexpected length');
  }
  if (!aad) {
    throw new VaultCryptoError('Key unwrapping requires AAD');
  }
  try {
    return xchacha20poly1305(wrappingKey, base64ToBytes(wrapped.nonce), utf8ToBytes(aad)).decrypt(
      base64ToBytes(wrapped.ciphertext)
    );
  } catch {
    throw new VaultCryptoError('Failed to unwrap the key');
  }
}

export type EncryptedVaultItem = Pick<
  VaultItemDocument,
  'ciphertext' | 'nonce' | 'wrappedItemKey' | 'wrappedKeyNonce'
>;

/**
 * Encrypt one item: a fresh random per-item key encrypts the name and
 * value together with AAD bound to the item ID and version, and the
 * vault key wraps the per-item key with AAD bound to the same item and
 * version. Nonces are never reused: both are freshly random.
 */
export function encryptVaultItem(
  vaultKey: Uint8Array,
  itemId: string,
  version: number,
  name: string,
  value: string
): EncryptedVaultItem {
  if (vaultKey.length !== VAULT_KEY_LENGTH) {
    throw new VaultCryptoError('Vault key has an unexpected length');
  }
  if (!name) {
    throw new VaultCryptoError('Item name is required');
  }
  if (typeof value !== 'string') {
    throw new VaultCryptoError('Item value must be a string');
  }
  const itemKey = randomBytes(ITEM_KEY_LENGTH);
  try {
    const payload = utf8ToBytes(JSON.stringify({ name, value }));
    const nonce = randomBytes(NONCE_LENGTH);
    const ciphertext = xchacha20poly1305(itemKey, nonce, itemAad(itemId, version)).encrypt(payload);
    const wrapped = wrapKey(itemKey, vaultKey, itemKeyWrapAad(itemId, version));
    return {
      ciphertext: bytesToBase64(ciphertext),
      nonce: bytesToBase64(nonce),
      wrappedItemKey: wrapped.ciphertext,
      wrappedKeyNonce: wrapped.nonce,
    };
  } finally {
    zeroBytes(itemKey);
  }
}

/**
 * Decrypt one vault document. AAD, authentication-tag, key, or payload
 * failures all reject as VaultCryptoError so callers quarantine the item
 * instead of treating undecryptable data as plaintext.
 */
export function decryptVaultItem(
  vaultKey: Uint8Array,
  document: VaultItemDocument
): { name: string; value: string } {
  if (vaultKey.length !== VAULT_KEY_LENGTH) {
    throw new VaultCryptoError('Vault key has an unexpected length');
  }
  let itemKey: Uint8Array | null = null;
  try {
    itemKey = unwrapKey(
      { ciphertext: document.wrappedItemKey, nonce: document.wrappedKeyNonce },
      vaultKey,
      itemKeyWrapAad(document.id, document.version)
    );
    const plaintext = xchacha20poly1305(
      itemKey,
      base64ToBytes(document.nonce),
      itemAad(document.id, document.version)
    ).decrypt(base64ToBytes(document.ciphertext));
    const parsed: unknown = JSON.parse(bytesToUtf8(plaintext));
    return validateVaultItemPayload(parsed);
  } catch (error) {
    if (error instanceof VaultCryptoError) {
      throw error;
    }
    throw new VaultCryptoError('Failed to decrypt the vault item');
  } finally {
    zeroBytes(itemKey);
  }
}
