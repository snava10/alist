// Manual Jest mock for expo-file-system.
//
// The real module needs native code and its source is not transformed by
// Jest, so tests use this mock instead (see moduleNameMapper in
// jest.config.cjs). It records every File created, with jest.fn() create/write
// methods, so tests can assert on the file written. Tests read the recorded
// files via `File.instances` (see Storage.test.tsx).
function resolveUri(part) {
  if (typeof part === 'string') {
    return part;
  }
  if (part && typeof part.uri === 'string') {
    return part.uri;
  }
  return String(part);
}

function joinUris(parts) {
  return parts
    .map(resolveUri)
    .reduce((acc, part) => {
      if (!acc) {
        return part;
      }
      return `${acc.replace(/\/+$/, '')}/${part.replace(/^\/+/, '')}`;
    }, '');
}

function basename(uri) {
  return uri.replace(/\/+$/, '').split('/').pop() ?? '';
}

class File {
  constructor(...uris) {
    this.uri = joinUris(uris);
    this.create = jest.fn();
    this.write = jest.fn();
    File.instances.push(this);
  }

  get name() {
    return basename(this.uri);
  }
}

File.instances = [];

class Directory {
  constructor(...uris) {
    this.uri = joinUris(uris);
    this.create = jest.fn();
    this.list = jest.fn(() => []);
    this.createFile = jest.fn((name) => new File(this, name));
    Directory.instances.push(this);
  }

  get name() {
    return basename(this.uri);
  }
}

Directory.instances = [];
Directory.pickDirectoryAsync = jest.fn(async () => new Directory('file:///mock-picked/'));

const Paths = {
  document: { uri: 'file:///mock-document/' },
};

module.exports = { Directory, File, Paths };
