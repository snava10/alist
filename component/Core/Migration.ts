import { LegacySourceItem, MigrationReport, VaultItem, VaultItemDocument } from './DataModel';

export type { LegacySourceItem, LegacySourceKind } from './DataModel';
import { isBase64Encoded, validateLegacyFirestoreItem, validateLegacyLocalItem } from './Contracts';
import { decrypt as decryptLegacyValueReal, hasLegacyKeyPair } from './LegacyCrypto';
import {
  getVaultItemDocument as getVaultItemDocumentReal,
  listLegacySources as listLegacySourcesReal,
  listVaultItemDocuments as listVaultItemDocumentsReal,
  removeVaultItem as removeVaultItemReal,
  saveVaultItem as saveVaultItemReal,
  VaultLockedError,
  type SaveVaultItemInput,
} from './Storage';
import { decryptVaultItem as decryptVaultItemReal, VAULT_KEY_LENGTH } from './VaultCrypto';

/**
 * One-time migration of legacy items into the vault (Step 10).
 *
 * Legacy sources are raw and unvalidated: a Firestore document as
 * returned by `doc.data()`, or an AsyncStorage entry as a raw string.
 * Every source is validated, decrypted, re-encrypted, and verified
 * independently — one bad item is quarantined and never hides the
 * rest. Originals are never modified or deleted, so a failed or
 * interrupted run can simply run again; `migratedFrom` dedupes
 * completed items. The report always satisfies the accounting
 * invariant `legacyTotal = migrated + quarantined + pending`, and
 * carries counts only — never names or values.
 *
 * The job runs only on the originating device (the device holding
 * the legacy RSA private key). Any other device reports every source
 * as pending and writes nothing.
 */

export type MigrationDeps = {
  listLegacySources: () => Promise<LegacySourceItem[]>;
  hasLegacyKeys: () => Promise<boolean>;
  listVaultItemDocuments: () => Promise<{
    documents: VaultItemDocument[];
    malformedDocIds: string[];
  }>;
  decryptLegacyValue: (ciphertext: string) => Promise<string>;
  saveVaultItem: (input: SaveVaultItemInput) => Promise<VaultItem>;
  getVaultItemDocument: (id: string) => Promise<VaultItemDocument | null>;
  removeVaultItem: (id: string) => Promise<void>;
  decryptVaultItem: (document: VaultItemDocument) => { name: string; value: string };
};

type SourceOutcome = 'migrated' | 'quarantined' | 'pending';

function requireVaultKey(vaultKey: Uint8Array | null | undefined): void {
  if (!(vaultKey instanceof Uint8Array) || vaultKey.length !== VAULT_KEY_LENGTH) {
    throw new VaultLockedError();
  }
}

async function migrateOneSource(
  userId: string,
  source: LegacySourceItem,
  deps: MigrationDeps,
  report: MigrationReport
): Promise<SourceOutcome> {
  const at = Date.now();
  const quarantine = (reason: string): SourceOutcome => {
    report.quarantined += 1;
    report.quarantinedItems.push({ legacyDocId: source.sourceId, reason, at });
    return 'quarantined';
  };

  // ── Parse and validate the raw source. ──
  let parsed: {
    name: string;
    value: string;
    timestamp: number;
    userId?: string | undefined;
    encrypted?: boolean | undefined;
  };
  if (source.kind === 'firestore') {
    try {
      parsed = validateLegacyFirestoreItem(source.record);
    } catch {
      return quarantine('malformed-document');
    }
    if (parsed.userId !== userId) {
      return quarantine('owner-mismatch');
    }
  } else {
    if (typeof source.record !== 'string') {
      return quarantine('malformed-legacy-entry');
    }
    let decoded: unknown;
    try {
      decoded = JSON.parse(source.record);
    } catch {
      return quarantine('malformed-legacy-entry');
    }
    try {
      parsed = validateLegacyLocalItem(decoded);
    } catch {
      return quarantine('malformed-legacy-entry');
    }
    if (parsed.userId !== undefined && parsed.userId !== userId) {
      return quarantine('owner-mismatch');
    }
  }

  // ── Resolve the plaintext value. ──
  // Plaintext stays plaintext. Anything else is RSA ciphertext: it
  // must be base64-shaped, and must decrypt with this device's keys.
  // A local entry without the encrypted flag predates the flag and
  // is plaintext, matching the legacy local reader; a Firestore
  // document without the flag was always written encrypted, so it
  // takes the ciphertext path.
  let value: string;
  if (parsed.encrypted === false) {
    value = parsed.value;
  } else if (parsed.encrypted === true || source.kind === 'firestore') {
    if (!isBase64Encoded(parsed.value)) {
      return quarantine(
        source.kind === 'firestore' ? 'malformed-document' : 'malformed-legacy-entry'
      );
    }
    try {
      value = await deps.decryptLegacyValue(parsed.value);
    } catch {
      return quarantine('undecryptable');
    }
  } else {
    value = parsed.value;
  }

  // ── Re-encrypt into the vault. A failed write is transient ──
  // (offline, permissions) and stays pending for a later run; it is
  // never quarantined, because the source itself is fine.
  let saved: VaultItem;
  try {
    saved = await deps.saveVaultItem({
      name: parsed.name,
      value,
      timestamp: parsed.timestamp,
      migratedFrom: source.sourceId,
    });
  } catch {
    report.pending += 1;
    return 'pending';
  }

  // ── Verify by read-back: the stored document must decrypt to ──
  // exactly the migrated name and value. A write that fails
  // verification is quarantined and removed, so corrupt data never
  // poses as a migrated item.
  try {
    const stored = await deps.getVaultItemDocument(saved.id);
    if (!stored) {
      throw new Error('Migrated document not found on read-back');
    }
    const readBack = deps.decryptVaultItem(stored);
    if (readBack.name !== parsed.name || readBack.value !== value) {
      throw new Error('Migrated document does not match on read-back');
    }
  } catch {
    try {
      await deps.removeVaultItem(saved.id);
    } catch {
      // Best effort: the report still quarantines the item, and the
      // leftover document is quarantined again by normal vault reads.
    }
    return quarantine('verify-failed');
  }

  report.migrated += 1;
  return 'migrated';
}

export async function migrateLegacyItems(
  userId: string,
  vaultKey: Uint8Array | null | undefined,
  deps: MigrationDeps
): Promise<MigrationReport> {
  requireVaultKey(vaultKey);
  const sources = await deps.listLegacySources();
  const report: MigrationReport = {
    legacyTotal: sources.length,
    migrated: 0,
    quarantined: 0,
    pending: 0,
    quarantinedItems: [],
  };
  if (sources.length === 0) {
    return report;
  }

  // Originating-device gate: without this device's legacy keys,
  // nothing can be decrypted, so everything stays pending and
  // nothing is written. A failed key check fails the same way.
  let hasKeys = false;
  try {
    hasKeys = await deps.hasLegacyKeys();
  } catch {
    hasKeys = false;
  }
  if (!hasKeys) {
    report.pending = sources.length;
    return report;
  }

  // The vault listing backs `migratedFrom` dedupe. If it cannot be
  // read, writing could duplicate items, so everything stays pending.
  let alreadyMigrated: Set<string>;
  try {
    const { documents } = await deps.listVaultItemDocuments();
    alreadyMigrated = new Set(
      documents.flatMap((document) =>
        document.migratedFrom !== undefined ? [document.migratedFrom] : []
      )
    );
  } catch {
    report.pending = sources.length;
    return report;
  }

  const migratedThisRun = new Set<string>();
  for (const source of sources) {
    if (alreadyMigrated.has(source.sourceId) || migratedThisRun.has(source.sourceId)) {
      report.migrated += 1;
      continue;
    }
    const outcome = await migrateOneSource(userId, source, deps, report);
    if (outcome === 'migrated') {
      migratedThisRun.add(source.sourceId);
    }
  }
  return report;
}

/** Runs the migration against the real Firestore and AsyncStorage readers. */
export async function runMigration(userId: string, vaultKey: Uint8Array): Promise<MigrationReport> {
  return migrateLegacyItems(userId, vaultKey, {
    listLegacySources: () => listLegacySourcesReal(userId),
    hasLegacyKeys: hasLegacyKeyPair,
    listVaultItemDocuments: () => listVaultItemDocumentsReal(userId),
    decryptLegacyValue: decryptLegacyValueReal,
    saveVaultItem: (input) => saveVaultItemReal(userId, input, vaultKey),
    getVaultItemDocument: (id) => getVaultItemDocumentReal(userId, id),
    removeVaultItem: (id) => removeVaultItemReal(userId, id),
    decryptVaultItem: (document) => decryptVaultItemReal(vaultKey, document),
  });
}
