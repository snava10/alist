import * as LocalAuthentication from 'expo-local-authentication';
import { VaultProfile } from '../DataModel';
import {
  BIOMETRIC_WRAPPING_KEY_ALIAS,
  MASTER_PASSWORD_MIN_LENGTH,
  REMEMBERED_KEY_TTL_MS,
  REMEMBERED_WRAPPING_KEY_ALIAS,
  VAULT_KEY_WRAP_AAD,
  BiometricAdapter,
  SecureStoreAdapter,
  VaultProfileStore,
  VaultUnlockError,
  changeMasterPassword,
  deleteRememberedWrappingKey,
  disableBiometrics,
  disableRememberedUnlock,
  enableBiometrics,
  enableRecoveryKey,
  enableRememberedUnlock,
  evaluateMasterPassword,
  formatRecoveryKey,
  hasExpiredRememberedUnlock,
  isBiometricUnlockAvailable,
  lockVaultKey,
  parseRecoveryKey,
  resetMasterPasswordAfterRecovery,
  revokeRememberedUnlock,
  unlockWithBiometrics,
  unlockWithPassword,
  unlockWithRecoveryKey,
  unlockWithRememberedKey,
} from '../Vault';
import {
  base64ToBytes,
  bytesToBase64,
  computeVerifier,
  deriveMasterKey,
  randomBytes,
  unwrapKey,
  VAULT_KEY_LENGTH,
  wrapKey,
} from '../VaultCrypto';

const PASSWORD = 'Correct Horse 1!';
const DEPS = { kdfIterations: 100 };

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

describe('unlockWithPassword', () => {
  it('creates a profile on first unlock with a wrapped Vault Key', async () => {
    const { store, profiles } = makeStore();
    const result = await unlockWithPassword(PASSWORD, 'u1', store, DEPS);

    expect(result.vaultKey).toHaveLength(VAULT_KEY_LENGTH);
    expect(result.isNewProfile).toBe(true);
    const saved = profiles.get('u1');
    expect(saved).toBeDefined();
    expect(saved?.schemaVersion).toBe(1);
    expect(saved?.biometricEnabled).toBe(false);
    expect(saved?.kdf).toMatchObject({
      kdf: 'pbkdf2-hmac-sha256',
      iterations: 100,
      dkLen: VAULT_KEY_LENGTH,
      version: 1,
    });
    expect(saved?.wrappedVaultKey).toBeDefined();
    expect(saved?.wrappedVaultKeyNonce).toBeDefined();

    // The stored verifier and wrapped key check out against an
    // independently derived master key: the Vault Key is distinct from
    // the derived key and recoverable only with the right password.
    const masterKey = await deriveMasterKey(PASSWORD, base64ToBytes(saved?.kdf.salt ?? ''), {
      iterations: 100,
      dkLen: VAULT_KEY_LENGTH,
    });
    expect(computeVerifier(masterKey)).toBe(saved?.verifier);
    expect(
      unwrapKey(
        { ciphertext: saved?.wrappedVaultKey ?? '', nonce: saved?.wrappedVaultKeyNonce ?? '' },
        masterKey,
        VAULT_KEY_WRAP_AAD
      )
    ).toEqual(result.vaultKey);
  });

  it('returns the same Vault Key on later unlocks with the same password', async () => {
    const { store } = makeStore();
    const first = await unlockWithPassword(PASSWORD, 'u1', store, DEPS);
    const second = await unlockWithPassword(PASSWORD, 'u1', store, DEPS);
    expect(second.isNewProfile).toBe(false);
    expect(second.vaultKey).toEqual(first.vaultKey);
    expect(second.profile).toEqual(first.profile);
  });

  it('rejects a wrong password and leaves the profile usable', async () => {
    const { store, profiles } = makeStore();
    const first = await unlockWithPassword(PASSWORD, 'u1', store, DEPS);
    const savedBefore = profiles.get('u1');
    await expect(unlockWithPassword('wrong horse', 'u1', store, DEPS)).rejects.toThrow(
      VaultUnlockError
    );
    expect(profiles.get('u1')).toEqual(savedBefore);
    const retry = await unlockWithPassword(PASSWORD, 'u1', store, DEPS);
    expect(retry.vaultKey).toEqual(first.vaultKey);
  });

  it('rejects an empty password and an empty user id', async () => {
    const { store } = makeStore();
    await expect(unlockWithPassword('', 'u1', store, DEPS)).rejects.toThrow(VaultUnlockError);
    await expect(unlockWithPassword(PASSWORD, '', store, DEPS)).rejects.toThrow(VaultUnlockError);
  });

  it('keeps vaults for different users isolated', async () => {
    const { store } = makeStore();
    const first = await unlockWithPassword(PASSWORD, 'u1', store, DEPS);
    const second = await unlockWithPassword(PASSWORD, 'u2', store, DEPS);
    expect(second.vaultKey).not.toEqual(first.vaultKey);
    expect(second.profile.kdf.salt).not.toBe(first.profile.kdf.salt);
  });

  it('rejects a profile with an unsupported KDF without modifying it', async () => {
    const { store, profiles } = makeStore();
    const planted = {
      userId: 'u1',
      schemaVersion: 1,
      kdf: {
        kdf: 'argon2id',
        salt: 'AAAAAAAAAAAAAAAAAAAAAA==',
        iterations: 3,
        dkLen: 32,
        version: 1,
      },
      verifier: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
      biometricEnabled: false,
    } as unknown as VaultProfile;
    profiles.set('u1', planted);
    await expect(unlockWithPassword(PASSWORD, 'u1', store, DEPS)).rejects.toThrow(/not supported/);
    expect(profiles.get('u1')).toBe(planted);
  });

  it('rejects a profile with an unsupported KDF version', async () => {
    const { store, profiles } = makeStore();
    const created = await unlockWithPassword(PASSWORD, 'u1', store, DEPS);
    const planted: VaultProfile = {
      ...created.profile,
      kdf: { ...created.profile.kdf, version: 2 as unknown as 1 },
    };
    profiles.set('u1', planted);
    await expect(unlockWithPassword(PASSWORD, 'u1', store, DEPS)).rejects.toThrow(/not supported/);
  });

  it('rejects a profile missing the wrapped Vault Key', async () => {
    const { store, profiles } = makeStore();
    const created = await unlockWithPassword(PASSWORD, 'u1', store, DEPS);
    const { wrappedVaultKey: _wrapped, wrappedVaultKeyNonce: _nonce, ...rest } = created.profile;
    profiles.set('u1', rest as VaultProfile);
    await expect(unlockWithPassword(PASSWORD, 'u1', store, DEPS)).rejects.toThrow(/incomplete/);
  });

  it('rejects a tampered verifier as an incorrect password', async () => {
    const { store, profiles } = makeStore();
    const created = await unlockWithPassword(PASSWORD, 'u1', store, DEPS);
    profiles.set('u1', {
      ...created.profile,
      verifier: 'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB=',
    });
    await expect(unlockWithPassword(PASSWORD, 'u1', store, DEPS)).rejects.toThrow(/incorrect/);
  });

  it('rejects a tampered wrapped Vault Key', async () => {
    const { store, profiles } = makeStore();
    const created = await unlockWithPassword(PASSWORD, 'u1', store, DEPS);
    const ciphertext = created.profile.wrappedVaultKey ?? '';
    const tampered = (ciphertext[0] === 'A' ? 'B' : 'A') + ciphertext.slice(1);
    profiles.set('u1', { ...created.profile, wrappedVaultKey: tampered });
    await expect(unlockWithPassword(PASSWORD, 'u1', store, DEPS)).rejects.toThrow(VaultUnlockError);
  });

  it('fails closed when saving the new profile fails, storing nothing', async () => {
    const failingStore: VaultProfileStore = {
      getVaultProfile: async () => null,
      saveVaultProfile: async () => {
        throw new Error('store unavailable');
      },
    };
    await expect(unlockWithPassword(PASSWORD, 'u1', failingStore, DEPS)).rejects.toThrow(
      'store unavailable'
    );
    await expect(failingStore.getVaultProfile('u1')).resolves.toBeNull();
  });

  it('uses the configured KDF iteration count for new profiles', async () => {
    const { store } = makeStore();
    const result = await unlockWithPassword(PASSWORD, 'u1', store, { kdfIterations: 1000 });
    expect(result.profile.kdf.iterations).toBe(1000);
  });

  it('lockVaultKey wipes key bytes in place', () => {
    const key = randomBytes(VAULT_KEY_LENGTH);
    lockVaultKey(key);
    expect(key).toEqual(new Uint8Array(VAULT_KEY_LENGTH));
    lockVaultKey(null);
    lockVaultKey(undefined);
  });

  it('unlocks stably with a unicode password and rejects a different one', async () => {
    const { store } = makeStore();
    const first = await unlockWithPassword('Pässwörd 🔑1A!', 'u1', store, DEPS);
    const second = await unlockWithPassword('Pässwörd 🔑1A!', 'u1', store, DEPS);
    expect(second.vaultKey).toEqual(first.vaultKey);
    await expect(unlockWithPassword('password', 'u1', store, DEPS)).rejects.toThrow(/incorrect/);
  });
});

describe('biometric unlock', () => {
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
    return { adapter, map };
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

  async function enableForUser(
    store: VaultProfileStore,
    secureStore: SecureStoreAdapter,
    biometric: BiometricAdapter
  ) {
    const unlocked = await unlockWithPassword(PASSWORD, 'u1', store, DEPS);
    await enableBiometrics(unlocked.vaultKey, 'u1', store, { secureStore, biometric });
    return unlocked;
  }

  it('unlocks with biometrics after enablement and returns the same Vault Key', async () => {
    const { store, profiles } = makeStore();
    const { adapter, map } = makeSecureStore();
    const biometric = makeBiometric();
    const unlocked = await enableForUser(store, adapter, biometric);
    const profile = profiles.get('u1');
    expect(profile?.biometricEnabled).toBe(true);
    expect(profile?.biometricWrappedKey).toBeDefined();
    expect(profile?.biometricWrapNonce).toBeDefined();
    // SecureStore holds only the wrapping key, never the Vault Key itself.
    const storedWrappingKey = map.get(BIOMETRIC_WRAPPING_KEY_ALIAS);
    expect(storedWrappingKey).toBeDefined();
    expect(base64ToBytes(storedWrappingKey as string)).toHaveLength(VAULT_KEY_LENGTH);
    expect(base64ToBytes(storedWrappingKey as string)).not.toEqual(unlocked.vaultKey);

    const result = await unlockWithBiometrics('u1', store, {
      secureStore: adapter,
      biometric,
    });
    expect(result.vaultKey).toEqual(unlocked.vaultKey);
    expect(result.isNewProfile).toBe(false);
    expect(biometric.authenticate).toHaveBeenCalledWith('Unlock your vault');
  });

  it('rejects biometric unlock when it was never enabled', async () => {
    const { store } = makeStore();
    await unlockWithPassword(PASSWORD, 'u1', store, DEPS);
    const { adapter } = makeSecureStore();
    await expect(
      unlockWithBiometrics('u1', store, { secureStore: adapter, biometric: makeBiometric() })
    ).rejects.toThrow(/not set up/);
  });

  it('rejects biometric unlock when authentication fails and keeps the password path', async () => {
    const { store } = makeStore();
    const { adapter } = makeSecureStore();
    const failing = makeBiometric({ authenticate: jest.fn(async () => false) });
    await enableForUser(store, adapter, makeBiometric());
    await expect(
      unlockWithBiometrics('u1', store, { secureStore: adapter, biometric: failing })
    ).rejects.toThrow(/did not succeed/);
    const retry = await unlockWithPassword(PASSWORD, 'u1', store, DEPS);
    expect(retry.vaultKey).toHaveLength(VAULT_KEY_LENGTH);
  });

  it('rejects biometric unlock without hardware or enrolment', async () => {
    const { store } = makeStore();
    const { adapter } = makeSecureStore();
    await enableForUser(store, adapter, makeBiometric());
    await expect(
      unlockWithBiometrics('u1', store, {
        secureStore: adapter,
        biometric: makeBiometric({ hasHardware: async () => false }),
      })
    ).rejects.toThrow(/not available/);
    await expect(
      unlockWithBiometrics('u1', store, {
        secureStore: adapter,
        biometric: makeBiometric({ isEnrolled: async () => false }),
      })
    ).rejects.toThrow(/not available/);
  });

  it('rejects biometric unlock when the wrapping key is missing from SecureStore', async () => {
    const { store } = makeStore();
    const { adapter, map } = makeSecureStore();
    await enableForUser(store, adapter, makeBiometric());
    map.delete(BIOMETRIC_WRAPPING_KEY_ALIAS);
    await expect(
      unlockWithBiometrics('u1', store, { secureStore: adapter, biometric: makeBiometric() })
    ).rejects.toThrow(/not set up/);
  });

  it('rejects biometric unlock without prompting when the remembered copy has expired', async () => {
    const { store, profiles } = makeStore();
    const { adapter, map } = makeSecureStore();
    const unlocked = await enableForUser(store, adapter, makeBiometric());
    await enableRememberedUnlock(unlocked.vaultKey, 'u1', store, { secureStore: adapter });
    const profile = profiles.get('u1') as VaultProfile;
    expect(hasExpiredRememberedUnlock(profile)).toBe(false);
    profiles.set('u1', { ...profile, rememberedExpiresAt: 1 });
    expect(hasExpiredRememberedUnlock(profiles.get('u1') as VaultProfile)).toBe(true);
    const biometric = makeBiometric();
    await expect(
      unlockWithBiometrics('u1', store, { secureStore: adapter, biometric })
    ).rejects.toThrow(/expired.*master password/i);
    expect(biometric.authenticate).not.toHaveBeenCalled();
    expect(map.has(REMEMBERED_WRAPPING_KEY_ALIAS)).toBe(true);
  });

  it('rejects biometric unlock without prompting when the remembered copy has no expiry', async () => {
    const { store, profiles } = makeStore();
    const { adapter } = makeSecureStore();
    const unlocked = await enableForUser(store, adapter, makeBiometric());
    await enableRememberedUnlock(unlocked.vaultKey, 'u1', store, { secureStore: adapter });
    const profile = profiles.get('u1') as VaultProfile;
    const { rememberedExpiresAt: _expiry, ...withoutExpiry } = profile;
    profiles.set('u1', withoutExpiry as VaultProfile);
    const biometric = makeBiometric();
    await expect(
      unlockWithBiometrics('u1', store, { secureStore: adapter, biometric })
    ).rejects.toThrow(/expired/);
    expect(biometric.authenticate).not.toHaveBeenCalled();
  });

  it('still unlocks with biometrics when the remembered copy has not expired', async () => {
    const { store } = makeStore();
    const { adapter } = makeSecureStore();
    const unlocked = await enableForUser(store, adapter, makeBiometric());
    await enableRememberedUnlock(unlocked.vaultKey, 'u1', store, { secureStore: adapter });
    const biometric = makeBiometric();
    const result = await unlockWithBiometrics('u1', store, { secureStore: adapter, biometric });
    expect(result.vaultKey).toEqual(unlocked.vaultKey);
    expect(biometric.authenticate).toHaveBeenCalledTimes(1);
  });

  it('reports biometric unlock unavailable when the remembered copy has expired', async () => {
    const { store, profiles } = makeStore();
    const { adapter } = makeSecureStore();
    const unlocked = await enableForUser(store, adapter, makeBiometric());
    await enableRememberedUnlock(unlocked.vaultKey, 'u1', store, { secureStore: adapter });
    const deps = { secureStore: adapter, biometric: makeBiometric() };
    expect(await isBiometricUnlockAvailable('u1', store, deps)).toBe(true);
    const profile = profiles.get('u1') as VaultProfile;
    profiles.set('u1', { ...profile, rememberedExpiresAt: 1 });
    expect(await isBiometricUnlockAvailable('u1', store, deps)).toBe(false);
  });

  it('revoking an expired remembered copy keeps the expired marker and the biometric copy', async () => {
    const { store, profiles } = makeStore();
    const { adapter, map } = makeSecureStore();
    const unlocked = await enableForUser(store, adapter, makeBiometric());
    await enableRememberedUnlock(unlocked.vaultKey, 'u1', store, { secureStore: adapter });
    const profile = profiles.get('u1') as VaultProfile;
    profiles.set('u1', { ...profile, rememberedExpiresAt: 1 });
    await revokeRememberedUnlock('u1', store, { secureStore: adapter });
    expect(map.has(REMEMBERED_WRAPPING_KEY_ALIAS)).toBe(false);
    expect(map.has(BIOMETRIC_WRAPPING_KEY_ALIAS)).toBe(true);
    const remaining = profiles.get('u1');
    expect(remaining?.rememberedWrappedKey).toBeDefined();
    expect(remaining?.rememberedExpiresAt).toBe(1);
    expect(remaining?.biometricWrappedKey).toBeDefined();
  });

  it('revoking an unexpired remembered copy removes the copy entirely', async () => {
    const { store, profiles } = makeStore();
    const { adapter, map } = makeSecureStore();
    const unlocked = await enableForUser(store, adapter, makeBiometric());
    await enableRememberedUnlock(unlocked.vaultKey, 'u1', store, { secureStore: adapter });
    await revokeRememberedUnlock('u1', store, { secureStore: adapter });
    expect(map.has(REMEMBERED_WRAPPING_KEY_ALIAS)).toBe(false);
    const remaining = profiles.get('u1');
    expect(remaining?.rememberedWrappedKey).toBeUndefined();
    expect(remaining?.rememberedExpiresAt).toBeUndefined();
    expect(remaining?.biometricWrappedKey).toBeDefined();
  });

  it('deleting only the remembered wrapping key leaves the profile copy untouched', async () => {
    const { store, profiles } = makeStore();
    const { adapter, map } = makeSecureStore();
    const unlocked = await enableForUser(store, adapter, makeBiometric());
    await enableRememberedUnlock(unlocked.vaultKey, 'u1', store, { secureStore: adapter });
    const before = profiles.get('u1');
    await deleteRememberedWrappingKey({ secureStore: adapter });
    expect(map.has(REMEMBERED_WRAPPING_KEY_ALIAS)).toBe(false);
    expect(profiles.get('u1')).toEqual(before);
  });

  it('rejects biometric unlock when the wrapped copy is tampered with', async () => {
    const { store, profiles } = makeStore();
    const { adapter } = makeSecureStore();
    await enableForUser(store, adapter, makeBiometric());
    const profile = profiles.get('u1') as VaultProfile;
    const ciphertext = profile.biometricWrappedKey ?? '';
    const tampered = (ciphertext[0] === 'A' ? 'B' : 'A') + ciphertext.slice(1);
    profiles.set('u1', { ...profile, biometricWrappedKey: tampered });
    await expect(
      unlockWithBiometrics('u1', store, { secureStore: adapter, biometric: makeBiometric() })
    ).rejects.toThrow(/could not verify/);
  });

  it('rejects enabling biometrics without a profile or with a short key', async () => {
    const { store } = makeStore();
    const { adapter } = makeSecureStore();
    const key = randomBytes(VAULT_KEY_LENGTH);
    await expect(enableBiometrics(key, 'u1', store, { secureStore: adapter })).rejects.toThrow(
      /master password first/
    );
    await unlockWithPassword(PASSWORD, 'u1', store, DEPS);
    await expect(
      enableBiometrics(randomBytes(16), 'u1', store, { secureStore: adapter })
    ).rejects.toThrow(/must be unlocked/);
  });

  it('removes the SecureStore entry again when saving the profile fails', async () => {
    const { store, profiles } = makeStore();
    const unlocked = await unlockWithPassword(PASSWORD, 'u1', store, DEPS);
    const { adapter, map } = makeSecureStore();
    const failingStore: VaultProfileStore = {
      getVaultProfile: store.getVaultProfile,
      saveVaultProfile: async (profile: VaultProfile) => {
        if (profile.biometricEnabled) {
          throw new Error('store unavailable');
        }
        await store.saveVaultProfile(profile);
      },
    };
    await expect(
      enableBiometrics(unlocked.vaultKey, 'u1', failingStore, { secureStore: adapter })
    ).rejects.toThrow('store unavailable');
    expect(map.has(BIOMETRIC_WRAPPING_KEY_ALIAS)).toBe(false);
    expect(profiles.get('u1')?.biometricEnabled).toBe(false);
  });

  it('disables biometric unlock and preserves the master-password path', async () => {
    const { store, profiles } = makeStore();
    const { adapter, map } = makeSecureStore();
    const biometric = makeBiometric();
    const unlocked = await enableForUser(store, adapter, biometric);
    await disableBiometrics('u1', store, { secureStore: adapter });
    expect(map.has(BIOMETRIC_WRAPPING_KEY_ALIAS)).toBe(false);
    const profile = profiles.get('u1');
    expect(profile?.biometricEnabled).toBe(false);
    expect(profile?.biometricWrappedKey).toBeUndefined();
    expect(profile?.wrappedVaultKey).toBeDefined();
    await expect(
      unlockWithBiometrics('u1', store, { secureStore: adapter, biometric })
    ).rejects.toThrow(/not set up/);
    const retry = await unlockWithPassword(PASSWORD, 'u1', store, DEPS);
    expect(retry.vaultKey).toEqual(unlocked.vaultKey);
  });

  it('reports availability only when enabled, stored, and the device can prompt', async () => {
    const { store } = makeStore();
    const { adapter } = makeSecureStore();
    const biometric = makeBiometric();
    expect(await isBiometricUnlockAvailable('u1', store, { secureStore: adapter, biometric })).toBe(
      false
    );
    await enableForUser(store, adapter, biometric);
    expect(await isBiometricUnlockAvailable('u1', store, { secureStore: adapter, biometric })).toBe(
      true
    );
    expect(
      await isBiometricUnlockAvailable('u1', store, {
        secureStore: adapter,
        biometric: makeBiometric({ hasHardware: async () => false }),
      })
    ).toBe(false);
  });

  it('never throws from the availability check, even when adapters throw', async () => {
    const { store } = makeStore();
    await expect(
      isBiometricUnlockAvailable('u1', store, {
        biometric: {
          hasHardware: async () => {
            throw new Error('boom');
          },
          isEnrolled: async () => true,
          authenticate: async () => true,
        },
      })
    ).resolves.toBe(false);
  });

  it('offers weak biometrics and the device credential through the default adapter', async () => {
    const { store } = makeStore();
    const { adapter } = makeSecureStore();
    const unlocked = await enableForUser(store, adapter, makeBiometric());
    const hasHardware = LocalAuthentication.hasHardwareAsync as jest.Mock;
    const isEnrolled = LocalAuthentication.isEnrolledAsync as jest.Mock;
    const authenticate = LocalAuthentication.authenticateAsync as jest.Mock;
    hasHardware.mockResolvedValue(true);
    isEnrolled.mockResolvedValue(true);
    authenticate.mockResolvedValue({ success: true });
    try {
      const result = await unlockWithBiometrics('u1', store, { secureStore: adapter });
      expect(result.vaultKey).toEqual(unlocked.vaultKey);
      expect(authenticate).toHaveBeenCalledWith({
        promptMessage: 'Unlock your vault',
        disableDeviceFallback: false,
        biometricsSecurityLevel: 'weak',
      });
    } finally {
      hasHardware.mockResolvedValue(false);
      isEnrolled.mockResolvedValue(false);
      authenticate.mockResolvedValue({ success: false });
    }
  });
});

describe('remembered unlock', () => {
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
    return { adapter, map };
  }

  it('unlocks without a password or a biometric prompt after enablement', async () => {
    const { store, profiles } = makeStore();
    const { adapter, map } = makeSecureStore();
    const unlocked = await unlockWithPassword(PASSWORD, 'u1', store, DEPS);
    await enableRememberedUnlock(unlocked.vaultKey, 'u1', store, { secureStore: adapter });
    const profile = profiles.get('u1');
    expect(profile?.rememberedWrappedKey).toBeDefined();
    expect(profile?.rememberedWrapNonce).toBeDefined();
    const storedWrappingKey = map.get(REMEMBERED_WRAPPING_KEY_ALIAS);
    expect(storedWrappingKey).toBeDefined();
    expect(base64ToBytes(storedWrappingKey as string)).toHaveLength(VAULT_KEY_LENGTH);
    expect(base64ToBytes(storedWrappingKey as string)).not.toEqual(unlocked.vaultKey);

    // No biometric adapter is supplied at all: the remembered path
    // must never prompt. A supplied adapter that throws would prove
    // the same, but omitting it proves no prompt is even attempted.
    const result = await unlockWithRememberedKey('u1', store, { secureStore: adapter });
    expect(result.vaultKey).toEqual(unlocked.vaultKey);
    expect(result.isNewProfile).toBe(false);
  });

  it('sets the remembered expiry 30 days ahead when enabling', async () => {
    const { store, profiles } = makeStore();
    const { adapter } = makeSecureStore();
    const unlocked = await unlockWithPassword(PASSWORD, 'u1', store, DEPS);
    const before = Date.now();
    await enableRememberedUnlock(unlocked.vaultKey, 'u1', store, { secureStore: adapter });
    const after = Date.now();
    expect(REMEMBERED_KEY_TTL_MS).toBe(30 * 24 * 60 * 60 * 1000);
    const expiry = profiles.get('u1')?.rememberedExpiresAt;
    expect(expiry).toBeDefined();
    expect(expiry as number).toBeGreaterThanOrEqual(before + REMEMBERED_KEY_TTL_MS);
    expect(expiry as number).toBeLessThanOrEqual(after + REMEMBERED_KEY_TTL_MS);
  });

  it('rejects remembered unlock once the expiry has passed', async () => {
    const { store, profiles } = makeStore();
    const { adapter } = makeSecureStore();
    const unlocked = await unlockWithPassword(PASSWORD, 'u1', store, DEPS);
    await enableRememberedUnlock(unlocked.vaultKey, 'u1', store, { secureStore: adapter });
    const profile = profiles.get('u1') as VaultProfile;
    profiles.set('u1', { ...profile, rememberedExpiresAt: 1 });
    await expect(unlockWithRememberedKey('u1', store, { secureStore: adapter })).rejects.toThrow(
      /expired/
    );
  });

  it('rejects remembered unlock when the copy has no expiry', async () => {
    const { store, profiles } = makeStore();
    const { adapter } = makeSecureStore();
    const unlocked = await unlockWithPassword(PASSWORD, 'u1', store, DEPS);
    await enableRememberedUnlock(unlocked.vaultKey, 'u1', store, { secureStore: adapter });
    const profile = profiles.get('u1') as VaultProfile;
    const { rememberedExpiresAt: _expiry, ...withoutExpiry } = profile;
    profiles.set('u1', withoutExpiry as VaultProfile);
    await expect(unlockWithRememberedKey('u1', store, { secureStore: adapter })).rejects.toThrow(
      /expired/
    );
  });

  it('renews an expired copy when it is enabled again', async () => {
    const { store, profiles } = makeStore();
    const { adapter } = makeSecureStore();
    const unlocked = await unlockWithPassword(PASSWORD, 'u1', store, DEPS);
    await enableRememberedUnlock(unlocked.vaultKey, 'u1', store, { secureStore: adapter });
    const profile = profiles.get('u1') as VaultProfile;
    profiles.set('u1', { ...profile, rememberedExpiresAt: 1 });
    await enableRememberedUnlock(unlocked.vaultKey, 'u1', store, { secureStore: adapter });
    expect(profiles.get('u1')?.rememberedExpiresAt as number).toBeGreaterThan(
      Date.now() + REMEMBERED_KEY_TTL_MS - 1000
    );
    const renewed = await unlockWithRememberedKey('u1', store, { secureStore: adapter });
    expect(renewed.vaultKey).toEqual(unlocked.vaultKey);
  });

  it('rejects remembered unlock when it was never enabled', async () => {
    const { store } = makeStore();
    await unlockWithPassword(PASSWORD, 'u1', store, DEPS);
    const { adapter } = makeSecureStore();
    await expect(unlockWithRememberedKey('u1', store, { secureStore: adapter })).rejects.toThrow(
      /not set up/
    );
  });

  it('rejects remembered unlock when the wrapping key is missing from SecureStore', async () => {
    const { store } = makeStore();
    const { adapter, map } = makeSecureStore();
    const unlocked = await unlockWithPassword(PASSWORD, 'u1', store, DEPS);
    await enableRememberedUnlock(unlocked.vaultKey, 'u1', store, { secureStore: adapter });
    map.delete(REMEMBERED_WRAPPING_KEY_ALIAS);
    await expect(unlockWithRememberedKey('u1', store, { secureStore: adapter })).rejects.toThrow(
      /not set up/
    );
  });

  it('rejects remembered unlock when the wrapped copy is tampered with', async () => {
    const { store, profiles } = makeStore();
    const { adapter } = makeSecureStore();
    const unlocked = await unlockWithPassword(PASSWORD, 'u1', store, DEPS);
    await enableRememberedUnlock(unlocked.vaultKey, 'u1', store, { secureStore: adapter });
    const profile = profiles.get('u1') as VaultProfile;
    const ciphertext = profile.rememberedWrappedKey ?? '';
    const tampered = (ciphertext[0] === 'A' ? 'B' : 'A') + ciphertext.slice(1);
    profiles.set('u1', { ...profile, rememberedWrappedKey: tampered });
    await expect(unlockWithRememberedKey('u1', store, { secureStore: adapter })).rejects.toThrow(
      /could not verify/
    );
  });

  it('disabling remembered unlock preserves biometrics and the password path', async () => {
    const { store, profiles } = makeStore();
    const { adapter, map } = makeSecureStore();
    const biometricAdapter: BiometricAdapter = {
      hasHardware: async () => true,
      isEnrolled: async () => true,
      authenticate: jest.fn(async () => true),
    };
    const unlocked = await unlockWithPassword(PASSWORD, 'u1', store, DEPS);
    await enableBiometrics(unlocked.vaultKey, 'u1', store, {
      secureStore: adapter,
      biometric: biometricAdapter,
    });
    await enableRememberedUnlock(unlocked.vaultKey, 'u1', store, { secureStore: adapter });
    expect(map.has(BIOMETRIC_WRAPPING_KEY_ALIAS)).toBe(true);
    await disableRememberedUnlock('u1', store, { secureStore: adapter });
    expect(map.has(REMEMBERED_WRAPPING_KEY_ALIAS)).toBe(false);
    const profile = profiles.get('u1');
    expect(profile?.rememberedWrappedKey).toBeUndefined();
    expect(profile?.rememberedWrapNonce).toBeUndefined();
    expect(profile?.rememberedExpiresAt).toBeUndefined();
    expect(profile?.biometricEnabled).toBe(true);
    expect(profile?.biometricWrappedKey).toBeDefined();
    expect(map.has(BIOMETRIC_WRAPPING_KEY_ALIAS)).toBe(true);
    await expect(unlockWithRememberedKey('u1', store, { secureStore: adapter })).rejects.toThrow(
      /not set up/
    );
    const retry = await unlockWithPassword(PASSWORD, 'u1', store, DEPS);
    expect(retry.vaultKey).toEqual(unlocked.vaultKey);
  });

  it('disabling biometrics preserves the remembered copy', async () => {
    const { store, profiles } = makeStore();
    const { adapter } = makeSecureStore();
    const biometricAdapter: BiometricAdapter = {
      hasHardware: async () => true,
      isEnrolled: async () => true,
      authenticate: jest.fn(async () => true),
    };
    const unlocked = await unlockWithPassword(PASSWORD, 'u1', store, DEPS);
    await enableBiometrics(unlocked.vaultKey, 'u1', store, {
      secureStore: adapter,
      biometric: biometricAdapter,
    });
    await enableRememberedUnlock(unlocked.vaultKey, 'u1', store, { secureStore: adapter });
    await disableBiometrics('u1', store, { secureStore: adapter });
    const profile = profiles.get('u1');
    expect(profile?.biometricEnabled).toBe(false);
    expect(profile?.rememberedWrappedKey).toBeDefined();
    const result = await unlockWithRememberedKey('u1', store, { secureStore: adapter });
    expect(result.vaultKey).toEqual(unlocked.vaultKey);
  });

  it('removes the SecureStore entry again when saving the profile fails', async () => {
    const { store, profiles } = makeStore();
    const unlocked = await unlockWithPassword(PASSWORD, 'u1', store, DEPS);
    const { adapter, map } = makeSecureStore();
    const failingStore: VaultProfileStore = {
      getVaultProfile: store.getVaultProfile,
      saveVaultProfile: async (profile: VaultProfile) => {
        if (profile.rememberedWrappedKey !== undefined) {
          throw new Error('store unavailable');
        }
        await store.saveVaultProfile(profile);
      },
    };
    await expect(
      enableRememberedUnlock(unlocked.vaultKey, 'u1', failingStore, { secureStore: adapter })
    ).rejects.toThrow('store unavailable');
    expect(map.has(REMEMBERED_WRAPPING_KEY_ALIAS)).toBe(false);
    expect(profiles.get('u1')?.rememberedWrappedKey).toBeUndefined();
  });
});

describe('recovery key', () => {
  const NEW_PASSWORD = 'New Password 2!';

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
    return { adapter, map };
  }

  function makeBiometric(): BiometricAdapter & { authenticate: jest.Mock } {
    const adapter: BiometricAdapter = {
      hasHardware: async () => true,
      isEnrolled: async () => true,
      authenticate: jest.fn(async () => true),
    };
    return adapter as BiometricAdapter & { authenticate: jest.Mock };
  }

  it('formats a recovery key as 13 groups of 4 characters and parses it back', async () => {
    const { store } = makeStore();
    const unlocked = await unlockWithPassword(PASSWORD, 'u1', store, DEPS);
    const { recoveryKeyDisplay } = await enableRecoveryKey(unlocked.vaultKey, 'u1', store, DEPS);
    expect(recoveryKeyDisplay).toMatch(
      /^([0-9ABCDEFGHJKMNPQRSTVWXYZ]{4}-){12}[0-9ABCDEFGHJKMNPQRSTVWXYZ]{4}$/
    );
    const parsed = parseRecoveryKey(recoveryKeyDisplay);
    expect(parsed).toHaveLength(VAULT_KEY_LENGTH);
    expect(parseRecoveryKey(recoveryKeyDisplay.toLowerCase().replaceAll('-', ' '))).toEqual(parsed);
  });

  it('unlocks with the recovery key and returns the same Vault Key', async () => {
    const { store, profiles } = makeStore();
    const unlocked = await unlockWithPassword(PASSWORD, 'u1', store, DEPS);
    const { recoveryKeyDisplay } = await enableRecoveryKey(unlocked.vaultKey, 'u1', store, DEPS);
    expect(profiles.get('u1')?.recoveryWrappedKey).toBeDefined();
    expect(profiles.get('u1')?.recoveryWrapNonce).toBeDefined();
    const result = await unlockWithRecoveryKey(recoveryKeyDisplay, 'u1', store, DEPS);
    expect(result.vaultKey).toEqual(unlocked.vaultKey);
    expect(result.isNewProfile).toBe(false);
  });

  it('rejects recovery unlock without setup, with a malformed key, and after re-issue', async () => {
    const { store } = makeStore();
    await unlockWithPassword(PASSWORD, 'u1', store, DEPS);
    const unusedDisplay = formatRecoveryKey(randomBytes(VAULT_KEY_LENGTH));
    await expect(unlockWithRecoveryKey(unusedDisplay, 'u1', store, DEPS)).rejects.toThrow(
      /not set up/
    );
    await expect(unlockWithRecoveryKey('not a recovery key', 'u1', store, DEPS)).rejects.toThrow(
      /recovery key/i
    );
    const unlocked = await unlockWithPassword(PASSWORD, 'u1', store, DEPS);
    const first = await enableRecoveryKey(unlocked.vaultKey, 'u1', store, DEPS);
    const second = await enableRecoveryKey(unlocked.vaultKey, 'u1', store, DEPS);
    expect(second.recoveryKeyDisplay).not.toBe(first.recoveryKeyDisplay);
    await expect(
      unlockWithRecoveryKey(first.recoveryKeyDisplay, 'u1', store, DEPS)
    ).rejects.toThrow(/could not verify|incorrect/i);
    const renewed = await unlockWithRecoveryKey(second.recoveryKeyDisplay, 'u1', store, DEPS);
    expect(renewed.vaultKey).toEqual(unlocked.vaultKey);
  });

  it('rejects a tampered recovery wrapped copy', async () => {
    const { store, profiles } = makeStore();
    const unlocked = await unlockWithPassword(PASSWORD, 'u1', store, DEPS);
    const { recoveryKeyDisplay } = await enableRecoveryKey(unlocked.vaultKey, 'u1', store, DEPS);
    const profile = profiles.get('u1') as VaultProfile;
    const ciphertext = profile.recoveryWrappedKey ?? '';
    const tampered = (ciphertext[0] === 'A' ? 'B' : 'A') + ciphertext.slice(1);
    profiles.set('u1', { ...profile, recoveryWrappedKey: tampered });
    await expect(unlockWithRecoveryKey(recoveryKeyDisplay, 'u1', store, DEPS)).rejects.toThrow(
      /could not be verified/
    );
  });

  it('unlocks with the recovery key even when the remembered copy has expired', async () => {
    const { store, profiles } = makeStore();
    const { adapter } = makeSecureStore();
    const unlocked = await unlockWithPassword(PASSWORD, 'u1', store, DEPS);
    await enableRememberedUnlock(unlocked.vaultKey, 'u1', store, { secureStore: adapter });
    const { recoveryKeyDisplay } = await enableRecoveryKey(unlocked.vaultKey, 'u1', store, DEPS);
    const profile = profiles.get('u1') as VaultProfile;
    profiles.set('u1', { ...profile, rememberedExpiresAt: 1 });
    const result = await unlockWithRecoveryKey(recoveryKeyDisplay, 'u1', store, DEPS);
    expect(result.vaultKey).toEqual(unlocked.vaultKey);
  });

  it('changes the master password, re-issues recovery, and preserves biometrics and remembered unlock', async () => {
    const { store, profiles } = makeStore();
    const { adapter, map } = makeSecureStore();
    const biometric = makeBiometric();
    const unlocked = await unlockWithPassword(PASSWORD, 'u1', store, DEPS);
    await enableBiometrics(unlocked.vaultKey, 'u1', store, {
      secureStore: adapter,
      biometric,
    });
    await enableRememberedUnlock(unlocked.vaultKey, 'u1', store, { secureStore: adapter });
    const firstRecovery = await enableRecoveryKey(unlocked.vaultKey, 'u1', store, DEPS);
    const before = profiles.get('u1') as VaultProfile;
    const rememberedBefore = {
      key: before.rememberedWrappedKey,
      nonce: before.rememberedWrapNonce,
    };
    const biometricBefore = {
      key: before.biometricWrappedKey,
      nonce: before.biometricWrapNonce,
    };

    await expect(
      changeMasterPassword(randomBytes(16), NEW_PASSWORD, 'u1', store, DEPS)
    ).rejects.toThrow(/must be unlocked/);
    expect(profiles.get('u1')).toEqual(before);
    await expect(
      changeMasterPassword(unlocked.vaultKey, 'weak', 'u1', store, DEPS)
    ).rejects.toThrow(/at least 8 characters/);
    expect(profiles.get('u1')).toEqual(before);

    const changed = await changeMasterPassword(unlocked.vaultKey, NEW_PASSWORD, 'u1', store, DEPS);
    expect(changed.recoveryKeyDisplay).toBeDefined();
    expect(changed.recoveryKeyDisplay).not.toBe(firstRecovery.recoveryKeyDisplay);
    const after = profiles.get('u1') as VaultProfile;
    expect(after.kdf.salt).not.toBe(before.kdf.salt);
    expect(after.verifier).not.toBe(before.verifier);
    expect(after.rememberedWrappedKey).toBe(rememberedBefore.key);
    expect(after.rememberedWrapNonce).toBe(rememberedBefore.nonce);
    expect(after.biometricWrappedKey).toBe(biometricBefore.key);
    expect(after.biometricWrapNonce).toBe(biometricBefore.nonce);

    await expect(unlockWithPassword(PASSWORD, 'u1', store, DEPS)).rejects.toThrow(/incorrect/);
    const reopened = await unlockWithPassword(NEW_PASSWORD, 'u1', store, DEPS);
    expect(reopened.vaultKey).toEqual(unlocked.vaultKey);
    await expect(
      unlockWithRecoveryKey(firstRecovery.recoveryKeyDisplay, 'u1', store, DEPS)
    ).rejects.toThrow(/could not verify|incorrect/i);
    const recovered = await unlockWithRecoveryKey(
      changed.recoveryKeyDisplay as string,
      'u1',
      store,
      DEPS
    );
    expect(recovered.vaultKey).toEqual(unlocked.vaultKey);
    const viaBiometrics = await unlockWithBiometrics('u1', store, {
      secureStore: adapter,
      biometric,
    });
    expect(viaBiometrics.vaultKey).toEqual(unlocked.vaultKey);
    expect(map.has(BIOMETRIC_WRAPPING_KEY_ALIAS)).toBe(true);
  });

  it('changes the master password without a recovery key and adds none', async () => {
    const { store, profiles } = makeStore();
    const unlocked = await unlockWithPassword(PASSWORD, 'u1', store, DEPS);
    const changed = await changeMasterPassword(unlocked.vaultKey, NEW_PASSWORD, 'u1', store, DEPS);
    expect(changed.recoveryKeyDisplay).toBeNull();
    expect(profiles.get('u1')?.recoveryWrappedKey).toBeUndefined();
    const reopened = await unlockWithPassword(NEW_PASSWORD, 'u1', store, DEPS);
    expect(reopened.vaultKey).toHaveLength(VAULT_KEY_LENGTH);
  });

  it('resets the password with a recovery key and retires the old password and old recovery key', async () => {
    const { store } = makeStore();
    const unlocked = await unlockWithPassword(PASSWORD, 'u1', store, DEPS);
    const firstRecovery = await enableRecoveryKey(unlocked.vaultKey, 'u1', store, DEPS);
    const recovered = await unlockWithRecoveryKey(
      firstRecovery.recoveryKeyDisplay,
      'u1',
      store,
      DEPS
    );
    const reset = await resetMasterPasswordAfterRecovery(
      recovered.vaultKey,
      NEW_PASSWORD,
      'u1',
      store,
      DEPS
    );
    expect(reset.recoveryKeyDisplay).toBeDefined();
    expect(reset.recoveryKeyDisplay).not.toBe(firstRecovery.recoveryKeyDisplay);
    await expect(unlockWithPassword(PASSWORD, 'u1', store, DEPS)).rejects.toThrow(/incorrect/);
    const reopened = await unlockWithPassword(NEW_PASSWORD, 'u1', store, DEPS);
    expect(reopened.vaultKey).toEqual(unlocked.vaultKey);
    await expect(
      unlockWithRecoveryKey(firstRecovery.recoveryKeyDisplay, 'u1', store, DEPS)
    ).rejects.toThrow(/could not verify|incorrect/i);
    const recoveredAgain = await unlockWithRecoveryKey(
      reset.recoveryKeyDisplay as string,
      'u1',
      store,
      DEPS
    );
    expect(recoveredAgain.vaultKey).toEqual(unlocked.vaultKey);
  });

  it('rejects a weak new password and a short vault key on recovery reset without changing the profile', async () => {
    const { store, profiles } = makeStore();
    const unlocked = await unlockWithPassword(PASSWORD, 'u1', store, DEPS);
    const recovery = await enableRecoveryKey(unlocked.vaultKey, 'u1', store, DEPS);
    const before = profiles.get('u1');
    await expect(
      resetMasterPasswordAfterRecovery(unlocked.vaultKey, 'weak', 'u1', store, DEPS)
    ).rejects.toThrow(/at least 8 characters/);
    expect(profiles.get('u1')).toEqual(before);
    await expect(
      resetMasterPasswordAfterRecovery(randomBytes(16), NEW_PASSWORD, 'u1', store, DEPS)
    ).rejects.toThrow(/must be unlocked/);
    expect(profiles.get('u1')).toEqual(before);
    expect(recovery.recoveryKeyDisplay).toBeDefined();
  });
});

describe('master password policy', () => {
  it('requires at least 8 characters', () => {
    expect(MASTER_PASSWORD_MIN_LENGTH).toBe(8);
    expect(evaluateMasterPassword('Ab1!').isValid).toBe(false);
    expect(evaluateMasterPassword('Ab1!').missingRequirements).toContain('minLength');
    expect(evaluateMasterPassword('Abcdef1!').isValid).toBe(true);
  });

  it('requires each character class, naming each missing one', () => {
    expect(evaluateMasterPassword('abcdef1!').missingRequirements).toEqual(['uppercase']);
    expect(evaluateMasterPassword('ABCDEF1!').missingRequirements).toEqual([]);
    expect(evaluateMasterPassword('Abcdefg!').missingRequirements).toEqual(['digit']);
    expect(evaluateMasterPassword('Abcdefg1').missingRequirements).toEqual(['special']);
    expect(evaluateMasterPassword('Abcdefg1').isValid).toBe(false);
  });

  it('rates strength from length and character variety, not from validity alone', () => {
    expect(evaluateMasterPassword('abc').strength).toBe('weak');
    expect(evaluateMasterPassword('Abcdef1!').strength).toBe('fair');
    expect(evaluateMasterPassword('Abcdefghij12!').strength).toBe('good');
    expect(evaluateMasterPassword('Correct Horse 1!').strength).toBe('strong');
    expect(evaluateMasterPassword('passwordpassword').strength).toBe('weak');
  });

  it('never echoes the password in the evaluation', () => {
    const evaluation = evaluateMasterPassword('Abcdef1!');
    expect(JSON.stringify(evaluation)).not.toContain('Abcdef1!');
  });

  it('rejects weak passwords when creating a profile and stores nothing', async () => {
    const { store, profiles } = makeStore();
    for (const weak of ['short1!', 'alllowercase1!', 'ALLUPPERCASE1', 'Abcdefgh!', 'Abcdefgh1']) {
      await expect(unlockWithPassword(weak, 'u1', store, DEPS)).rejects.toThrow(
        /at least 8 characters.*capital letter.*number.*special character/i
      );
    }
    expect(profiles.has('u1')).toBe(false);
  });

  it('still unlocks a pre-existing profile whose password predates the policy', async () => {
    const { store } = makeStore();
    const weak = 'oldweak';
    const salt = randomBytes(16);
    const masterKey = await deriveMasterKey(weak, salt, { iterations: 100, dkLen: 32 });
    const vaultKey = randomBytes(VAULT_KEY_LENGTH);
    const wrapped = wrapKey(vaultKey, masterKey, VAULT_KEY_WRAP_AAD);
    await store.saveVaultProfile({
      userId: 'u1',
      schemaVersion: 1,
      kdf: {
        kdf: 'pbkdf2-hmac-sha256',
        salt: bytesToBase64(salt),
        iterations: 100,
        dkLen: 32,
        version: 1,
      },
      verifier: computeVerifier(masterKey),
      wrappedVaultKey: wrapped.ciphertext,
      wrappedVaultKeyNonce: wrapped.nonce,
      biometricEnabled: false,
    });
    const result = await unlockWithPassword(weak, 'u1', store, DEPS);
    expect(result.vaultKey).toEqual(vaultKey);
    expect(result.isNewProfile).toBe(false);
  });
});
