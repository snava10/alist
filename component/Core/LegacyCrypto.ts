import * as forge from 'node-forge';
import * as SecureStore from 'expo-secure-store';

/**
 * Legacy RSA decryption ONLY. This module owns the legacy RSA key
 * pair and the only remaining RSA decrypt path in the app. It is
 * imported by the migration job (decrypt) and by Security.ts (key
 * loading for the legacy encrypt path that Step 11 removes). No
 * other module may import it, and it must never encrypt new data:
 * new data is encrypted only with the vault AEAD cipher. The key
 * pair is per-device (SecureStore); only the originating device can
 * decrypt legacy items encrypted under its keys. Key generation
 * behaviour is preserved verbatim from the original Security.ts:
 * 1024-bit keys in production, 512-bit in-memory test keys.
 */

// 1024-bit keys keep first-use key generation fast in pure-JS node-forge.
// This RSA scheme is being replaced, so the weaker size is intentional;
// RSA-OAEP at this size caps values at 86 bytes.
const RSA_KEY_SIZE = 1024;
const PRIVATE_KEY_ALIAS = 'agus_list_rsa_private_key';
const PUBLIC_KEY_ALIAS = 'agus_list_rsa_public_key';

export interface KeyPair {
  public: string;
  private: string;
}

export let PRIVATE_TEST_KEY: string | null = null;
export let PUBLIC_TEST_KEY: string | null = null;

export async function decrypt(hash: string): Promise<string> {
  try {
    const keyPair = await getRSAKeys();
    if (!keyPair) {
      throw 'Failed to get RSA keys';
    }
    const privateKey = forge.pki.privateKeyFromPem(keyPair.private);
    const decoded = forge.util.decode64(hash);
    const decrypted = privateKey.decrypt(decoded, 'RSA-OAEP');
    return forge.util.decodeUtf8(decrypted);
  } catch (e) {
    console.warn('Failed to decrypt value ', e);
    throw `Failed to decrypt value: ${e}`;
  }
}

export async function getRSAKeys(): Promise<KeyPair | null> {
  if (PRIVATE_TEST_KEY && PUBLIC_TEST_KEY) {
    return {
      public: PUBLIC_TEST_KEY,
      private: PRIVATE_TEST_KEY,
    };
  }

  const publicKey = await SecureStore.getItemAsync(PUBLIC_KEY_ALIAS);
  const privateKey = await SecureStore.getItemAsync(PRIVATE_KEY_ALIAS);

  if (publicKey && privateKey) {
    return {
      public: publicKey,
      private: privateKey,
    };
  }

  try {
    return await generateAndStoreKeys();
  } catch (e) {
    console.error(`Failed to generate and store RSA keys ${e}`);
    throw 'Failed to generate and store RSA keys';
  }
}

export async function generateAndStoreKeys(testing: boolean = false): Promise<KeyPair> {
  const bits = testing ? 512 : RSA_KEY_SIZE;
  const keypair = forge.pki.rsa.generateKeyPair({ bits });
  const publicPem = forge.pki.publicKeyToPem(keypair.publicKey);
  const privatePem = forge.pki.privateKeyToPem(keypair.privateKey);

  if (!testing) {
    await SecureStore.setItemAsync(PRIVATE_KEY_ALIAS, privatePem);
    await SecureStore.setItemAsync(PUBLIC_KEY_ALIAS, publicPem);
  } else {
    PRIVATE_TEST_KEY = privatePem;
    PUBLIC_TEST_KEY = publicPem;
  }

  return { public: publicPem, private: privatePem };
}

/**
 * Whether this device holds the legacy RSA private key, checked
 * WITHOUT generating a key pair. A device without the key is not
 * the originating device and must not attempt legacy decryption:
 * generating keys here would only produce undecryptable noise and
 * falsely claim originating status. Test keys set by
 * generateAndStoreKeys(true) count as present.
 */
export async function hasLegacyKeyPair(): Promise<boolean> {
  if (PRIVATE_TEST_KEY) {
    return true;
  }
  const privateKey = await SecureStore.getItemAsync(PRIVATE_KEY_ALIAS);
  return privateKey !== null;
}
