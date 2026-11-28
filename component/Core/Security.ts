import * as forge from 'node-forge';
import { getRSAKeys } from './LegacyCrypto';

/**
 * Legacy RSA encryption, retained ONLY for legacy writes
 * (Storage.saveItem and the legacy backup path) until Step 11
 * removes them. New data must never be encrypted here: new data is
 * encrypted only with the vault AEAD cipher in VaultCrypto. Do not
 * import decrypt from this module; decrypt lives in LegacyCrypto.
 */
export async function encrypt(value: string): Promise<string> {
  console.log('Encrypting value ', value);
  try {
    const keyPair = await getRSAKeys();
    if (!keyPair) {
      throw 'Failed to get RSA keys';
    }
    const publicKey = forge.pki.publicKeyFromPem(keyPair.public);
    const encrypted = publicKey.encrypt(forge.util.encodeUtf8(value), 'RSA-OAEP');
    return forge.util.encode64(encrypted);
  } catch (e) {
    console.error('Failed to encrypt value', e);
    throw `Failed to encrypt value: ${e}`;
  }
}
