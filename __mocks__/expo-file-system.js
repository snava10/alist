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

class File {
  constructor(...uris) {
    this.uri = joinUris(uris);
    this.create = jest.fn();
    this.write = jest.fn();
    File.instances.push(this);
  }
}

File.instances = [];

const Paths = {
  document: { uri: 'file:///mock-document/' },
};

module.exports = { File, Paths };
