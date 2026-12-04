import {
  addSearchIndexToItems,
  addTimestampToItems,
  backupLocalStorageToFirestore,
  clearLocalAsyncStorage,
  createUserSettings,
  deleteItems,
  exportToCSV,
  getAllItems,
  getItem,
  getItems,
  getUserSettings,
  removeItem,
  replaceItem,
  resetFirestoreClientForTesting,
  saveItem,
  setFirestoreClientForTesting,
} from '../Storage';
import { BackupCadence, MembershipType, type AListItem } from '../DataModel';
import { encrypt, generateAndStoreKeys } from '../Security';
import { MockFirestore } from '../MockFirestore';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Directory, File } from 'expo-file-system';

type MockFileInstance = { uri: string; create: jest.Mock; write: jest.Mock; exists: boolean };

const clearMockCreatedFiles = (File as unknown as { clearCreatedFiles: () => void })
  .clearCreatedFiles;

// Recorded by __mocks__/expo-file-system.js for every File constructed.
const mockFileInstances = (File as unknown as { instances: MockFileInstance[] }).instances;

type MockDirectoryInstance = {
  uri: string;
  create: jest.Mock;
  createFile: jest.Mock;
  list: jest.Mock;
};

// Recorded by __mocks__/expo-file-system.js for every Directory constructed.
const mockDirectoryInstances = (Directory as unknown as { instances: MockDirectoryInstance[] })
  .instances;
const mockPickDirectoryAsync = Directory.pickDirectoryAsync as unknown as jest.Mock;

describe('Storage', () => {
  let mockFirestore: MockFirestore;

  beforeAll(async () => {
    await generateAndStoreKeys(true);
  });

  beforeEach(() => {
    jest.clearAllMocks();
    mockFirestore = new MockFirestore();
    setFirestoreClientForTesting(mockFirestore);
  });

  afterAll(() => {
    resetFirestoreClientForTesting();
  });

  async function seedItems(items: AListItem[]) {
    // const collection = mockFirestore.collection('Items');
    await Promise.all(items.map(async (item) => await saveItem(item)));
  }

  it('getItem decrypts encrypted items', async () => {
    await seedItems([
      { name: 'secret', value: 'decrypted-value', timestamp: 1, encrypted: false, userId: 'u1' },
    ]);

    const result = await getItem('secret', 'u1');

    expect(result).toEqual({
      name: 'secret',
      value: 'decrypted-value',
      timestamp: 1,
      encrypted: true,
      userId: 'u1',
    });
  });

  it('getItem decodes legacy base64 items without an encrypted flag', async () => {
    await mockFirestore
      .collection('Items')
      .doc('u1_legacy')
      .set({
        name: 'legacy',
        value: Buffer.from('plain-value').toString('base64'),
        timestamp: 1,
        userId: 'u1',
      });

    const result = await getItem('legacy', 'u1');

    expect(result).toEqual({
      name: 'legacy',
      value: 'plain-value',
      timestamp: 1,
      userId: 'u1',
    });
  });

  it('getItem decodes legacy base64 items flagged encrypted:false', async () => {
    await mockFirestore
      .collection('Items')
      .doc('u1_legacy')
      .set({
        name: 'legacy',
        value: Buffer.from('plain-value').toString('base64'),
        timestamp: 1,
        userId: 'u1',
        encrypted: false,
      });

    const result = await getItem('legacy', 'u1');

    expect(result).toEqual({
      name: 'legacy',
      value: 'plain-value',
      timestamp: 1,
      userId: 'u1',
      encrypted: false,
    });
  });

  it('getAllItems decodes unpadded base64 and unicode legacy values', async () => {
    await mockFirestore
      .collection('Items')
      .doc('u1_unpadded')
      .set({
        name: 'unpadded',
        value: Buffer.from('abc123').toString('base64'),
        timestamp: 1,
        userId: 'u1',
      });
    await mockFirestore
      .collection('Items')
      .doc('u1_unicode')
      .set({
        name: 'unicode',
        value: Buffer.from('café mañana').toString('base64'),
        timestamp: 2,
        userId: 'u1',
      });

    const items = await getAllItems('u1');

    expect(items.map((item) => item.value).sort()).toEqual(['abc123', 'café mañana']);
  });

  it('getItem keeps the raw value when a legacy payload is not valid UTF-8', async () => {
    await mockFirestore.collection('Items').doc('u1_bad').set({
      name: 'bad',
      value: 'gA==',
      timestamp: 1,
      userId: 'u1',
    });

    const result = await getItem('bad', 'u1');

    expect(result?.value).toBe('gA==');
  });

  it('returns null when an item does not exist', async () => {
    await expect(getItem('missing', 'u1')).resolves.toBeNull();
  });

  it('retrieves all items for a user', async () => {
    await seedItems([
      { name: 'item1', value: 'one', timestamp: 1, encrypted: false, userId: 'u1' },
      { name: 'item2', value: 'two', timestamp: 2, encrypted: false, userId: 'u1' },
      { name: 'item3', value: 'three', timestamp: 3, encrypted: false, userId: 'u2' },
    ]);

    const items = await getAllItems('u1');

    expect(items).toHaveLength(2);
    expect(items.map((item) => item.name).sort()).toEqual(['item1', 'item2']);
  });

  it('adds timestamps to items that are missing one', async () => {
    const originalNow = Date.now;
    Date.now = jest.fn(() => 123456789);
    try {
      await seedItems([
        { name: 'stamped', value: 'value', timestamp: 0, encrypted: false, userId: 'u1' },
      ]);

      const result = await addTimestampToItems('u1');
      const updated = await getItem('stamped', 'u1');

      expect(result).toHaveLength(1);
      expect(updated?.timestamp).toBe(123456789);
    } finally {
      Date.now = originalNow;
    }
  });

  it('saveItem encrypts and stores using the user and item name as the doc id', async () => {
    await saveItem({
      name: 'myItem',
      value: 'secret',
      timestamp: 1,
      encrypted: false,
      userId: 'u1',
    });

    const storedDoc = await mockFirestore.collection('Items').doc('u1_myItem').get();
    const stored = storedDoc.data();

    expect(storedDoc.exists).toBe(true);
    expect(stored?.encrypted).toBe(true);
    expect(stored?.value).not.toBe('secret');
    expect(stored?.searchIndex).toContain('myitem');
  });

  it('adds search indexes to items that are missing them', async () => {
    const encryptedValue = await encrypt('secret');
    await mockFirestore.collection('Items').doc('u1_secret').set({
      name: 'secret',
      value: encryptedValue,
      timestamp: 1,
      userId: 'u1',
      encrypted: true,
    });

    const result = await addSearchIndexToItems('u1');
    const updated = await mockFirestore.collection('Items').doc('u1_secret').get();

    expect(result).toHaveLength(1);
    expect(updated.data()?.searchIndex).toContain('sec');
  });

  it('replaceItem removes the old firestore doc and saves the new one', async () => {
    await seedItems([
      { name: 'old', value: 'old-value', timestamp: 1, encrypted: false, userId: 'u1' },
    ]);

    await replaceItem(
      { name: 'old', value: 'old-value', timestamp: 1, encrypted: true, userId: 'u1' },
      { name: 'new', value: 'new-value', timestamp: 5, encrypted: false, userId: 'u1' },
      false
    );

    await expect(getItem('old', 'u1')).resolves.toBeNull();
    await expect(getItem('new', 'u1')).resolves.toMatchObject({
      name: 'new',
      value: 'new-value',
      timestamp: 5,
      userId: 'u1',
    });
  });

  it('removeItem deletes from async storage and firestore', async () => {
    await seedItems([
      { name: 'gone', value: 'value', timestamp: 1, encrypted: false, userId: 'u1' },
    ]);

    await removeItem({ name: 'gone', value: 'value', timestamp: 1, encrypted: true, userId: 'u1' });

    await expect(getItem('gone', 'u1')).resolves.toBeNull();
  });

  it('creates default user settings when none exist', async () => {
    const settings = await createUserSettings('user123');

    expect(settings).toEqual({
      userId: 'user123',
      backup: BackupCadence.DAILY,
      membership: MembershipType.FREE,
    });

    await expect(getUserSettings('user123')).resolves.toEqual(settings);
  });

  it('returns existing user settings without overwriting them', async () => {
    await mockFirestore.collection('UserSettings').doc('user123').set({
      userId: 'user123',
      backup: BackupCadence.NONE,
      membership: MembershipType.PREMIUM,
    });

    await expect(createUserSettings('user123')).resolves.toEqual({
      userId: 'user123',
      backup: BackupCadence.NONE,
      membership: MembershipType.PREMIUM,
    });
  });

  it('deleteItems removes all items for a user and returns the count', async () => {
    await seedItems([
      { name: 'a', value: 'one', timestamp: 1, encrypted: false, userId: 'u1' },
      { name: 'b', value: 'two', timestamp: 2, encrypted: false, userId: 'u1' },
      { name: 'c', value: 'three', timestamp: 3, encrypted: false, userId: 'u2' },
    ]);

    const count = await deleteItems('u1');

    expect(count).toBe(2);
    await expect(getAllItems('u1')).resolves.toHaveLength(0);
    await expect(getAllItems('u2')).resolves.toHaveLength(1);
  });

  it('backupLocalStorageToFirestore decrypts encrypted local items and saves plain ones to firestore', async () => {
    const encryptedValue = await encrypt('secret');
    (AsyncStorage.getAllKeys as jest.Mock).mockResolvedValue([
      '_ali_secret',
      '_ali_plain',
      'not_an_ali_key',
    ]);
    (AsyncStorage.multiGet as jest.Mock).mockResolvedValue([
      [
        '_ali_secret',
        JSON.stringify({
          name: 'secret',
          value: encryptedValue,
          timestamp: 1,
          encrypted: true,
          userId: 'u1',
        } satisfies AListItem),
      ],
      [
        '_ali_plain',
        JSON.stringify({
          name: 'plain',
          value: 'visible',
          timestamp: 2,
          encrypted: false,
          userId: 'u1',
        } satisfies AListItem),
      ],
    ]);

    const items = await backupLocalStorageToFirestore();
    const storedPlain = await mockFirestore.collection('Items').doc('u1_plain').get();

    expect(items).toEqual([
      {
        name: 'secret',
        value: 'secret',
        timestamp: 1,
        encrypted: true,
        userId: 'u1',
      },
      {
        name: 'plain',
        value: 'visible',
        timestamp: 2,
        encrypted: false,
        userId: 'u1',
      },
    ]);
    expect(AsyncStorage.multiGet).toHaveBeenCalledWith(['_ali_secret', '_ali_plain']);
    expect(storedPlain.exists).toBe(true);
    expect(storedPlain.data()?.encrypted).toBe(true);
  });

  it('clear local async storage', async () => {
    (AsyncStorage.getAllKeys as jest.Mock).mockResolvedValue([
      '_ali_secret',
      '_ali_plain',
      'not_an_ali_key',
    ]);

    let multiRemoveMock = AsyncStorage.multiRemove as jest.Mock;

    await clearLocalAsyncStorage();
    expect(AsyncStorage.getAllKeys).toHaveBeenCalled();
    expect(multiRemoveMock).toHaveBeenLastCalledWith(['_ali_secret', '_ali_plain']);
  });

  describe('exportToCSV', () => {
    beforeEach(() => {
      mockFileInstances.length = 0;
      mockDirectoryInstances.length = 0;
      clearMockCreatedFiles();
    });

    it('writes decrypted plaintext for RSA-encrypted items to the folder the user picks', async () => {
      const encryptedValue = await encrypt('secret-value');
      await mockFirestore.collection('Items').doc('u1_secret').set({
        name: 'secret',
        value: encryptedValue,
        timestamp: 1,
        userId: 'u1',
        encrypted: true,
      });

      const uri = await exportToCSV('u1');

      expect(mockPickDirectoryAsync).toHaveBeenCalledTimes(1);
      expect(mockPickDirectoryAsync).toHaveBeenCalledWith();
      expect(uri).toBe('file:///mock-picked/alist-backup.csv');
      expect(mockFileInstances).toHaveLength(1);
      const file = mockFileInstances[0];
      expect(file?.uri).toBe('file:///mock-picked/alist-backup.csv');
      // createFile() already creates the file, so export must not call
      // File.create() on it: that throws for SAF (content://) URIs.
      expect(file?.create).not.toHaveBeenCalled();
      expect(mockDirectoryInstances[0]?.createFile).toHaveBeenCalledWith(
        'alist-backup.csv',
        'text/csv'
      );
      // csvRaw as built by exportToCSV: ['Name', 'Value'] joined with '\n'.
      expect(file?.write).toHaveBeenCalledWith('Name\nValue\nsecret,secret-value');
      expect(file?.write).not.toHaveBeenCalledWith(expect.stringContaining(encryptedValue));
    });

    it('writes decoded plaintext for base64-only items without an encrypted flag', async () => {
      await mockFirestore
        .collection('Items')
        .doc('u1_legacy')
        .set({
          name: 'legacy',
          value: Buffer.from('plain-value').toString('base64'),
          timestamp: 1,
          userId: 'u1',
        });

      const uri = await exportToCSV('u1');

      expect(mockPickDirectoryAsync).toHaveBeenCalledTimes(1);
      expect(uri).toBe('file:///mock-picked/alist-backup.csv');
      expect(mockFileInstances).toHaveLength(1);
      const file = mockFileInstances[0];
      expect(file?.uri).toBe('file:///mock-picked/alist-backup.csv');
      expect(file?.write).toHaveBeenCalledWith('Name\nValue\nlegacy,plain-value');
      expect(file?.write).not.toHaveBeenCalledWith(
        expect.stringContaining(Buffer.from('plain-value').toString('base64'))
      );
    });

    it('writes decoded plaintext for base64-only items flagged encrypted:false', async () => {
      await mockFirestore
        .collection('Items')
        .doc('u1_legacy')
        .set({
          name: 'legacy',
          value: Buffer.from('plain-value').toString('base64'),
          timestamp: 1,
          userId: 'u1',
          encrypted: false,
        });

      const uri = await exportToCSV('u1');

      expect(uri).toBe('file:///mock-picked/alist-backup.csv');
      expect(mockFileInstances[0]?.uri).toBe('file:///mock-picked/alist-backup.csv');
      expect(mockFileInstances[0]?.write).toHaveBeenCalledWith('Name\nValue\nlegacy,plain-value');
    });

    it('writes decoded plaintext for base64-only items flagged encrypted:true', async () => {
      const encodedValue = Buffer.from('plain-value').toString('base64');
      await mockFirestore.collection('Items').doc('u1_legacy').set({
        name: 'legacy',
        value: encodedValue,
        timestamp: 1,
        userId: 'u1',
        encrypted: true,
      });

      const uri = await exportToCSV('u1');

      expect(uri).toBe('file:///mock-picked/alist-backup.csv');
      expect(mockFileInstances[0]?.uri).toBe('file:///mock-picked/alist-backup.csv');
      expect(mockFileInstances[0]?.write).toHaveBeenCalledWith('Name\nValue\nlegacy,plain-value');
      expect(mockFileInstances[0]?.write).not.toHaveBeenCalledWith(
        expect.stringContaining(encodedValue)
      );
    });

    it('writes only the header when the user has no items', async () => {
      const uri = await exportToCSV('u1');

      expect(uri).toBe('file:///mock-picked/alist-backup.csv');
      expect(mockFileInstances).toHaveLength(1);
      expect(mockFileInstances[0]?.uri).toBe('file:///mock-picked/alist-backup.csv');
      expect(mockFileInstances[0]?.write).toHaveBeenCalledWith('Name\nValue');
    });

    it('creates another file instead of overwriting the first export in the picked folder', async () => {
      await seedItems([
        { name: 'item1', value: 'one', timestamp: 1, encrypted: false, userId: 'u1' },
      ]);

      const uris = [await exportToCSV('u1'), await exportToCSV('u1'), await exportToCSV('u1')];

      expect(mockPickDirectoryAsync).toHaveBeenCalledTimes(3);
      expect(uris).toEqual([
        'file:///mock-picked/alist-backup.csv',
        'file:///mock-picked/alist-backup-1.csv',
        'file:///mock-picked/alist-backup-2.csv',
      ]);
      expect(mockFileInstances).toHaveLength(3);
      expect(mockFileInstances.map((file) => file.uri)).toEqual(uris);
      for (const file of mockFileInstances) {
        expect(file.create).not.toHaveBeenCalled();
        expect(file.write).toHaveBeenCalledTimes(1);
        expect(file.write).toHaveBeenCalledWith('Name\nValue\nitem1,one');
      }
    });

    it('returns null and writes nothing when the user cancels the folder picker', async () => {
      await seedItems([
        { name: 'item1', value: 'one', timestamp: 1, encrypted: false, userId: 'u1' },
      ]);
      mockPickDirectoryAsync.mockRejectedValueOnce(
        new Error('The file picker was cancelled by the user')
      );

      const uri = await exportToCSV('u1');

      expect(uri).toBeNull();
      expect(mockFileInstances).toHaveLength(0);
    });

    it('rethrows errors other than picker cancellation', async () => {
      mockPickDirectoryAsync.mockRejectedValueOnce(new Error('picker exploded'));

      await expect(exportToCSV('u1')).rejects.toThrow('picker exploded');
      expect(mockFileInstances).toHaveLength(0);
    });
  });

  describe('Searching', () => {
    beforeEach(async () => {
      await seedItems([
        {
          name: 'National Insurance Number',
          value: 'SA123456',
          timestamp: 1,
          encrypted: true,
          userId: 'u1',
        },
        {
          name: 'Passport',
          value: 'PAL123465',
          timestamp: 1,
          encrypted: true,
          userId: 'u1',
        },
      ]);
    });

    it('Search multiple word item', async () => {
      const items = await getItems('u1', 'nation');
      expect(items).toHaveLength(1);
      expect(items[0]?.name).toBe('National Insurance Number');
    });

    it('Seach single word item', async () => {
      const items = await getItems('u1', 'pass');
      expect(items).toHaveLength(1);
      expect(items[0]?.name).toBe('Passport');
    });
  });
});
