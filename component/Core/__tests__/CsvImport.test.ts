import {
  encryptVaultItem,
  decryptVaultItem,
  newItemId,
  randomBytes,
  VAULT_KEY_LENGTH,
} from '../VaultCrypto';
import {
  getVaultItems,
  getVaultItemDocument,
  saveVaultItem,
  type SaveVaultItemInput,
} from '../Storage';
import { CsvParseError, importCsvItems, parseCsvContent, previewCsvImport } from '../CsvImport';
import type { VaultItemDocument } from '../DataModel';

jest.mock('../Storage', () => {
  const actual = jest.requireActual('../Storage');
  return {
    ...actual,
    getVaultItems: jest.fn(),
    getVaultItemDocument: jest.fn(),
    saveVaultItem: jest.fn(),
  };
});

const mockGetVaultItems = getVaultItems as jest.Mock;
const mockGetVaultItemDocument = getVaultItemDocument as jest.Mock;
const mockSaveVaultItem = saveVaultItem as jest.Mock;

const USER_ID = 'u1';

describe('parseCsvContent', () => {
  it('parses simple rows and preserves spaces', () => {
    const parsed = parseCsvContent('key,value\nemail, secret one \nbank,secret-two\n');
    expect(parsed).toEqual({
      rows: [
        { name: 'email', value: ' secret one ', line: 2 },
        { name: 'bank', value: 'secret-two', line: 3 },
      ],
      malformedLines: [],
    });
  });

  it('handles quoted commas, doubled quotes, and newlines inside fields', () => {
    const parsed = parseCsvContent(
      'key,value\n"weird, ""name""","line one\nline ""two"", done"\nplain,simple\n'
    );
    expect(parsed.rows).toEqual([
      { name: 'weird, "name"', value: 'line one\nline "two", done', line: 2 },
      { name: 'plain', value: 'simple', line: 4 },
    ]);
    expect(parsed.malformedLines).toEqual([]);
  });

  it('accepts CRLF, a BOM, and a quoted header', () => {
    const parsed = parseCsvContent('\uFEFF"key","value"\r\na,b\r\n');
    expect(parsed.rows).toEqual([{ name: 'a', value: 'b', line: 2 }]);
  });

  it('skips blank lines and reports an empty or header-only file with no rows', () => {
    expect(parseCsvContent('')).toEqual({ rows: [], malformedLines: [] });
    expect(parseCsvContent('key,value\n\n\n')).toEqual({ rows: [], malformedLines: [] });
  });

  it('lists malformed rows by line instead of failing the whole file', () => {
    const parsed = parseCsvContent(
      'key,value\ngood,ok\nthree,fields,here\nempty-key,\n,empty-name\nkey2,value2\n'
    );
    expect(parsed.rows).toEqual([
      { name: 'good', value: 'ok', line: 2 },
      { name: 'key2', value: 'value2', line: 6 },
    ]);
    expect(parsed.malformedLines).toEqual([3, 4, 5]);
  });

  it('rejects a missing or wrong header', () => {
    expect(() => parseCsvContent('a,b\n')).toThrow(CsvParseError);
    expect(() => parseCsvContent('Name,Value\n')).toThrow(CsvParseError);
    expect(() => parseCsvContent('value,key\na,b\n')).toThrow(CsvParseError);
  });

  it('rejects unclosed quotes and garbage after a closing quote', () => {
    expect(() => parseCsvContent('key,value\n"open,never-closed\n')).toThrow(CsvParseError);
    expect(() => parseCsvContent('key,value\n"closed"x,oops\n')).toThrow(CsvParseError);
    expect(() => parseCsvContent('key,value\nmid"dle,field\n')).toThrow(CsvParseError);
  });

  it('rejects a file whose header appears on a later line only after garbage', () => {
    expect(() => parseCsvContent('not a header\nkey,value\na,b\n')).toThrow(CsvParseError);
  });
});

describe('importCsvItems with an in-memory vault', () => {
  const vaultKey = randomBytes(VAULT_KEY_LENGTH);
  let store: Map<string, VaultItemDocument>;
  let tamperNextRead: boolean;

  beforeEach(() => {
    jest.clearAllMocks();
    store = new Map();
    tamperNextRead = false;
    mockGetVaultItems.mockImplementation(async () => {
      const items = [...store.values()].map((doc) => ({
        id: doc.id,
        ...decryptVaultItem(vaultKey, doc),
        timestamp: doc.updatedAt,
        userId: doc.userId,
        version: doc.version,
        updatedAt: doc.updatedAt,
      }));
      return { items, quarantined: [] };
    });
    mockSaveVaultItem.mockImplementation(
      async (userId: string, input: SaveVaultItemInput, key: Uint8Array) => {
        const existing = input.id ? store.get(input.id) : undefined;
        const id = existing?.id ?? newItemId();
        const version = existing ? existing.version + 1 : 1;
        const encrypted = encryptVaultItem(key, id, version, input.name, input.value);
        const document: VaultItemDocument = {
          id,
          userId,
          ...encrypted,
          algorithm: 'xchacha20-poly1305',
          schemaVersion: 2,
          version,
          createdAt: existing?.createdAt ?? Date.now(),
          updatedAt: Date.now(),
          ...(input.migratedFrom !== undefined
            ? { migratedFrom: input.migratedFrom }
            : existing?.migratedFrom !== undefined
              ? { migratedFrom: existing.migratedFrom }
              : {}),
        };
        store.set(id, document);
        return {
          id,
          name: input.name,
          value: input.value,
          timestamp: document.updatedAt,
          userId,
          version,
          updatedAt: document.updatedAt,
        };
      }
    );
    mockGetVaultItemDocument.mockImplementation(async (_userId: string, id: string) => {
      const document = store.get(id) ?? null;
      if (document && tamperNextRead) {
        tamperNextRead = false;
        return { ...document, ciphertext: Buffer.from('tampered').toString('base64') };
      }
      return document;
    });
  });

  async function seedExisting(name: string, value: string, migratedFrom?: string) {
    const id = newItemId();
    const encrypted = encryptVaultItem(vaultKey, id, 1, name, value);
    store.set(id, {
      id,
      userId: USER_ID,
      ...encrypted,
      algorithm: 'xchacha20-poly1305',
      schemaVersion: 2,
      version: 1,
      createdAt: 100,
      updatedAt: 100,
      ...(migratedFrom !== undefined ? { migratedFrom } : {}),
    });
    return id;
  }

  function vaultContents(): Record<string, string> {
    const contents: Record<string, string> = {};
    for (const doc of store.values()) {
      contents[decryptVaultItem(vaultKey, doc).name] = decryptVaultItem(vaultKey, doc).value;
    }
    return contents;
  }

  it('creates new items marked csv-export and overrides matching keys', async () => {
    await seedExisting('bank', 'old-bank-value', 'legacy-doc');
    const preview = await previewCsvImport(
      USER_ID,
      vaultKey,
      'key,value\nemail,email-secret\nbank,new-bank-value\n'
    );
    expect(preview).toEqual({
      rows: [
        { name: 'email', value: 'email-secret', line: 2 },
        { name: 'bank', value: 'new-bank-value', line: 3 },
      ],
      malformedLines: [],
      newCount: 1,
      updateCount: 1,
    });

    const report = await importCsvItems(USER_ID, vaultKey, preview.rows, preview.malformedLines);

    expect(report).toEqual({ created: 1, updated: 1, failed: 0, imported: 2, malformedLines: [] });
    expect(vaultContents()).toEqual({ bank: 'new-bank-value', email: 'email-secret' });
    const docs = [...store.values()];
    expect(docs).toHaveLength(2);
    const created = docs.find((doc) => decryptVaultItem(vaultKey, doc).name === 'email');
    expect(created?.migratedFrom).toBe('csv-export');
    expect(created?.version).toBe(1);
    const updated = docs.find((doc) => decryptVaultItem(vaultKey, doc).name === 'bank');
    expect(updated?.migratedFrom).toBe('legacy-doc');
    expect(updated?.version).toBe(2);
    expect(updated?.createdAt).toBe(100);
  });

  it('lets the last duplicate row in a file win', async () => {
    const report = await importCsvItems(USER_ID, vaultKey, [
      { name: 'dup', value: 'first', line: 2 },
      { name: 'dup', value: 'last', line: 3 },
    ]);
    expect(report).toEqual({ created: 1, updated: 1, failed: 0, imported: 2, malformedLines: [] });
    expect(vaultContents()).toEqual({ dup: 'last' });
  });

  it('counts a read-back mismatch as failed and keeps importing the rest', async () => {
    tamperNextRead = true;
    const report = await importCsvItems(USER_ID, vaultKey, [
      { name: 'bad', value: 'bad-value', line: 2 },
      { name: 'good', value: 'good-value', line: 3 },
    ]);
    expect(report.created).toBe(1);
    expect(report.failed).toBe(1);
    expect(report.imported).toBe(1);
    expect(vaultContents()['good']).toBe('good-value');
  });

  it('requires a signed-in user and a vault key', async () => {
    await expect(previewCsvImport('', vaultKey, 'key,value\na,b\n')).rejects.toThrow(/signed-in/);
    await expect(
      importCsvItems('', vaultKey, [{ name: 'a', value: 'b', line: 2 }])
    ).rejects.toThrow(/signed-in/);
    mockGetVaultItems.mockRejectedValueOnce(new Error('The vault is locked'));
    await expect(previewCsvImport(USER_ID, vaultKey, 'key,value\na,b\n')).rejects.toThrow(
      'The vault is locked'
    );
    expect(mockSaveVaultItem).not.toHaveBeenCalled();
  });

  it('mirrors the export format: exported content round-trips through the parser', async () => {
    // Same quoting rules as buildCsvContent in CsvExport.ts.
    const exported = 'key,value\n"weird, ""name""","line one\nline ""two"", done"\nplain,simple\n';
    const parsed = parseCsvContent(exported);
    expect(parsed.rows).toHaveLength(2);
    const report = await importCsvItems(USER_ID, vaultKey, parsed.rows, parsed.malformedLines);
    expect(report.imported).toBe(2);
    expect(vaultContents()).toEqual({
      'weird, "name"': 'line one\nline "two", done',
      plain: 'simple',
    });
  });
});
