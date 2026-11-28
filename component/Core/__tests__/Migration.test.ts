import AsyncStorage from '@react-native-async-storage/async-storage';
import { generateAndStoreKeys } from '../LegacyCrypto';
import { MockFirestore } from '../MockFirestore';
import {
  getVaultItems,
  resetFirestoreClientForTesting,
  setFirestoreClientForTesting,
  type SaveVaultItemInput,
} from '../Storage';
import {
  decryptVaultItem,
  encryptVaultItem,
  newItemId,
  randomBytes,
  VAULT_KEY_LENGTH,
} from '../VaultCrypto';
import {
  migrateLegacyItems,
  runMigration,
  type LegacySourceItem,
  type MigrationDeps,
} from '../Migration';
import type { AListItem, VaultItemDocument } from '../DataModel';
import { decrypt as decryptLegacy } from '../LegacyCrypto';
import {
  corruptBase64Record,
  duplicateRecords,
  foreignKeyRecord,
  legacyDocId,
  missingTimestampRecord,
  plaintextRecord,
  rsaEncryptedRecord,
} from '../LegacyCorpus';

const USER_ID = 'u1';

describe('runMigration integration: old RSA encryption to the vault', () => {
  let mockFirestore: MockFirestore;
  let vaultKey: Uint8Array;

  beforeAll(async () => {
    await generateAndStoreKeys(true);
  });

  beforeEach(() => {
    jest.clearAllMocks();
    mockFirestore = new MockFirestore();
    setFirestoreClientForTesting(mockFirestore as never);
    vaultKey = randomBytes(VAULT_KEY_LENGTH);
    (AsyncStorage.getAllKeys as jest.Mock).mockResolvedValue([]);
    (AsyncStorage.multiGet as jest.Mock).mockResolvedValue([]);
  });

  afterAll(() => {
    resetFirestoreClientForTesting();
  });

  it('migrates two items created with the old encryption method and verifies key and value', async () => {
    // Two items created exactly the way the old app stored them: RSA
    // ciphertext produced by the legacy Security.encrypt path, under
    // content-derived document IDs.
    const first = await rsaEncryptedRecord('Email account', 'email-secret-1', USER_ID, 100);
    const second = await rsaEncryptedRecord('Bank login', 'bank, "vault" secret', USER_ID, 200);
    await mockFirestore.collection('Items').doc(legacyDocId(USER_ID, 'Email account')).set(first);
    await mockFirestore.collection('Items').doc(legacyDocId(USER_ID, 'Bank login')).set(second);

    const report = await runMigration(USER_ID, vaultKey);

    expect(report).toEqual({
      legacyTotal: 2,
      migrated: 2,
      quarantined: 0,
      pending: 0,
      quarantinedItems: [],
    });

    const { items } = await getVaultItems(USER_ID, vaultKey);
    expect(items).toHaveLength(2);
    expect(items.map((item) => [item.name, item.value])).toEqual(
      expect.arrayContaining([
        ['Email account', 'email-secret-1'],
        ['Bank login', 'bank, "vault" secret'],
      ])
    );

    // The legacy originals are untouched by the migration.
    const stillFirst = await mockFirestore
      .collection('Items')
      .doc(legacyDocId(USER_ID, 'Email account'))
      .get();
    expect(stillFirst.data()).toEqual(first);
    const stillSecond = await mockFirestore
      .collection('Items')
      .doc(legacyDocId(USER_ID, 'Bank login'))
      .get();
    expect(stillSecond.data()).toEqual(second);

    // Re-running the migration (kill/restart) migrates nothing twice:
    // the migratedFrom dedupe makes the second run a no-op for these.
    const rerun = await runMigration(USER_ID, vaultKey);
    expect(rerun).toEqual({
      legacyTotal: 2,
      migrated: 2,
      quarantined: 0,
      pending: 0,
      quarantinedItems: [],
    });
    const afterRerun = await getVaultItems(USER_ID, vaultKey);
    expect(afterRerun.items).toHaveLength(2);
  });
});

describe('migrateLegacyItems with a fake store', () => {
  const vaultKey = randomBytes(VAULT_KEY_LENGTH);

  beforeAll(async () => {
    await generateAndStoreKeys(true);
  });

  function firestoreSource(id: string, record: Record<string, unknown>): LegacySourceItem {
    return { sourceId: id, kind: 'firestore', record };
  }

  function localSource(key: string, raw: string | null): LegacySourceItem {
    return { sourceId: key, kind: 'local', record: raw };
  }

  function makeFakeDeps(
    sources: LegacySourceItem[],
    options: {
      hasKeys?: boolean;
      vaultDocs?: VaultItemDocument[];
      failSave?: boolean;
      decrypt?: (ciphertext: string) => Promise<string>;
    } = {}
  ): { deps: MigrationDeps; store: Map<string, VaultItemDocument>; removed: string[] } {
    const store = new Map<string, VaultItemDocument>();
    for (const doc of options.vaultDocs ?? []) {
      store.set(doc.id, doc);
    }
    const removed: string[] = [];
    const buildDocument = (input: SaveVaultItemInput): VaultItemDocument => {
      const id = newItemId();
      const encrypted = encryptVaultItem(vaultKey, id, 1, input.name, input.value);
      return {
        id,
        userId: USER_ID,
        ...encrypted,
        algorithm: 'xchacha20-poly1305',
        schemaVersion: 2,
        version: 1,
        createdAt: input.timestamp ?? 1,
        updatedAt: input.timestamp ?? 1,
        ...(input.migratedFrom !== undefined ? { migratedFrom: input.migratedFrom } : {}),
      };
    };
    const deps: MigrationDeps = {
      listLegacySources: async () => sources,
      hasLegacyKeys: async () => options.hasKeys ?? true,
      listVaultItemDocuments: async () => ({
        documents: [...store.values()],
        malformedDocIds: [],
      }),
      decryptLegacyValue: options.decrypt ?? decryptLegacy,
      saveVaultItem: async (input: SaveVaultItemInput) => {
        if (options.failSave) {
          throw new Error('save unavailable');
        }
        const document = buildDocument(input);
        store.set(document.id, document);
        const decrypted = decryptVaultItem(vaultKey, document);
        return {
          id: document.id,
          name: decrypted.name,
          value: decrypted.value,
          timestamp: document.updatedAt,
          userId: USER_ID,
          version: document.version,
          updatedAt: document.updatedAt,
        };
      },
      getVaultItemDocument: async (id: string) => store.get(id) ?? null,
      removeVaultItem: async (id: string) => {
        store.delete(id);
        removed.push(id);
      },
      decryptVaultItem: (document: VaultItemDocument) => decryptVaultItem(vaultKey, document),
    };
    return { deps, store, removed };
  }

  function assertAccounting(report: {
    legacyTotal: number;
    migrated: number;
    quarantined: number;
    pending: number;
  }): void {
    expect(report.migrated + report.quarantined + report.pending).toBe(report.legacyTotal);
  }

  it('migrates plaintext and RSA items, counting duplicates as separate items', async () => {
    const encrypted = await rsaEncryptedRecord('secret', 'rsa-value', USER_ID, 100);
    const plain = plaintextRecord('plain', 'plain-value', USER_ID, 200);
    const duplicates = duplicateRecords('dup', 'same', USER_ID, 300);
    const stripSourceDocId = (record: Record<string, unknown>): Record<string, unknown> => {
      const { sourceDocId: _sourceDocId, ...rest } = record;
      return rest;
    };
    const sources = [
      firestoreSource(legacyDocId(USER_ID, 'secret'), encrypted),
      firestoreSource(legacyDocId(USER_ID, 'plain'), plain),
      firestoreSource(
        duplicates[0]?.sourceDocId as string,
        stripSourceDocId(duplicates[0] as Record<string, unknown>)
      ),
      firestoreSource(
        duplicates[1]?.sourceDocId as string,
        stripSourceDocId(duplicates[1] as Record<string, unknown>)
      ),
    ];
    const { deps, store } = makeFakeDeps(sources);
    const report = await migrateLegacyItems(USER_ID, vaultKey, deps);
    expect(report).toEqual({
      legacyTotal: 4,
      migrated: 4,
      quarantined: 0,
      pending: 0,
      quarantinedItems: [],
    });
    assertAccounting(report);
    expect(store.size).toBe(4);
    const values = [...store.values()].map((doc) => decryptVaultItem(vaultKey, doc).value);
    expect(values.sort()).toEqual(['plain-value', 'rsa-value', 'same', 'same']);
  });

  it('quarantines corrupt, missing-timestamp, and foreign-key items without hiding the rest', async () => {
    const good = await rsaEncryptedRecord('good', 'good-value', USER_ID, 100);
    const corrupt = corruptBase64Record('corrupt', USER_ID, 100);
    const missing = missingTimestampRecord('missing', 'v', USER_ID);
    const foreign = await foreignKeyRecord('foreign', 'secret', USER_ID, 100);
    const sources = [
      firestoreSource(legacyDocId(USER_ID, 'good'), good),
      firestoreSource(legacyDocId(USER_ID, 'corrupt'), corrupt),
      firestoreSource(legacyDocId(USER_ID, 'missing'), missing),
      firestoreSource(legacyDocId(USER_ID, 'foreign'), foreign),
    ];
    const { deps } = makeFakeDeps(sources);
    const report = await migrateLegacyItems(USER_ID, vaultKey, deps);
    expect(report.legacyTotal).toBe(4);
    expect(report.migrated).toBe(1);
    expect(report.quarantined).toBe(3);
    expect(report.pending).toBe(0);
    assertAccounting(report);
    expect(report.quarantinedItems.map((item) => item.reason).sort()).toEqual([
      'malformed-document',
      'malformed-document',
      'undecryptable',
    ]);
    expect(report.quarantinedItems.every((item) => item.legacyDocId !== '')).toBe(true);
  });

  it('migrates local entries, quarantines malformed JSON and foreign owners, and attributes ownerless entries', async () => {
    const localPlain: AListItem = {
      name: 'local-plain',
      value: 'local-value',
      timestamp: 100,
      userId: USER_ID,
      encrypted: false,
    };
    const sources = [
      localSource('_ali_local-plain', JSON.stringify(localPlain)),
      localSource('_ali_broken', '{not json'),
      localSource(
        '_ali_other',
        JSON.stringify({ name: 'other', value: 'v', timestamp: 100, userId: 'u2' })
      ),
      localSource(
        '_ali_ownerless',
        JSON.stringify({ name: 'ownerless', value: 'v', timestamp: 100 })
      ),
    ];
    const { deps, store } = makeFakeDeps(sources);
    const report = await migrateLegacyItems(USER_ID, vaultKey, deps);
    expect(report.legacyTotal).toBe(4);
    expect(report.migrated).toBe(2);
    expect(report.quarantined).toBe(2);
    expect(report.pending).toBe(0);
    assertAccounting(report);
    expect(report.quarantinedItems.map((item) => item.reason).sort()).toEqual([
      'malformed-legacy-entry',
      'owner-mismatch',
    ]);
    expect(store.size).toBe(2);
  });

  it('keeps everything pending on a non-originating device and writes nothing', async () => {
    const encrypted = await rsaEncryptedRecord('secret', 'rsa-value', USER_ID, 100);
    const { deps, store } = makeFakeDeps(
      [firestoreSource(legacyDocId(USER_ID, 'secret'), encrypted)],
      {
        hasKeys: false,
      }
    );
    const report = await migrateLegacyItems(USER_ID, vaultKey, deps);
    expect(report).toEqual({
      legacyTotal: 1,
      migrated: 0,
      quarantined: 0,
      pending: 1,
      quarantinedItems: [],
    });
    expect(store.size).toBe(0);
  });

  it('quarantines and removes a write that fails read-back verification', async () => {
    const sources = [
      firestoreSource(
        legacyDocId(USER_ID, 'secret'),
        await rsaEncryptedRecord('secret', 'rsa-value', USER_ID, 100)
      ),
    ];
    const { deps, store, removed } = makeFakeDeps(sources);
    let savedId: string | null = null;
    const originalSave = deps.saveVaultItem;
    deps.saveVaultItem = async (input: SaveVaultItemInput) => {
      const saved = await originalSave(input);
      savedId = saved.id;
      // Corrupt the stored document only: flip the ciphertext the
      // read-back sees, so verification must reject it.
      const stored = store.get(saved.id);
      if (stored) {
        const bytes = Buffer.from(stored.ciphertext, 'base64');
        const flipped = Buffer.from(bytes);
        flipped[0] = (flipped[0] ?? 0) ^ 0x01;
        store.set(saved.id, { ...stored, ciphertext: flipped.toString('base64') });
      }
      return saved;
    };
    const report = await migrateLegacyItems(USER_ID, vaultKey, deps);
    expect(report.migrated).toBe(0);
    expect(report.quarantined).toBe(1);
    expect(report.quarantinedItems[0]?.reason).toBe('verify-failed');
    expect(removed).toEqual(savedId ? [savedId] : []);
    expect(store.size).toBe(0);
  });

  it('counts a failed save as pending, not quarantined', async () => {
    const sources = [
      firestoreSource(
        legacyDocId(USER_ID, 'secret'),
        await rsaEncryptedRecord('secret', 'rsa-value', USER_ID, 100)
      ),
    ];
    const { deps } = makeFakeDeps(sources, { failSave: true });
    const report = await migrateLegacyItems(USER_ID, vaultKey, deps);
    expect(report).toEqual({
      legacyTotal: 1,
      migrated: 0,
      quarantined: 0,
      pending: 1,
      quarantinedItems: [],
    });
  });

  it('does not re-migrate items already present via migratedFrom', async () => {
    const record = await rsaEncryptedRecord('secret', 'rsa-value', USER_ID, 100);
    const sourceId = legacyDocId(USER_ID, 'secret');
    const existing = (() => {
      const existingId = newItemId();
      const encrypted = encryptVaultItem(vaultKey, existingId, 1, 'secret', 'rsa-value');
      return {
        id: existingId,
        userId: USER_ID,
        ...encrypted,
        algorithm: 'xchacha20-poly1305',
        schemaVersion: 2,
        version: 1,
        createdAt: 100,
        updatedAt: 100,
        migratedFrom: sourceId,
      } as VaultItemDocument;
    })();
    const { deps, store } = makeFakeDeps([firestoreSource(sourceId, record)], {
      vaultDocs: [existing],
    });
    const report = await migrateLegacyItems(USER_ID, vaultKey, deps);
    expect(report.migrated).toBe(1);
    expect(report.quarantined).toBe(0);
    expect(store.size).toBe(1);
  });

  it('migrates an oversized plaintext value and an empty value', async () => {
    const longValue = 'x'.repeat(200);
    const sources = [
      firestoreSource(
        legacyDocId(USER_ID, 'long'),
        plaintextRecord('long', longValue, USER_ID, 100)
      ),
      firestoreSource(
        legacyDocId(USER_ID, 'empty'),
        await rsaEncryptedRecord('empty', '', USER_ID, 100)
      ),
    ];
    const { deps } = makeFakeDeps(sources);
    const report = await migrateLegacyItems(USER_ID, vaultKey, deps);
    expect(report).toEqual({
      legacyTotal: 2,
      migrated: 2,
      quarantined: 0,
      pending: 0,
      quarantinedItems: [],
    });
  });
});
