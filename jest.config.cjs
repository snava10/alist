module.exports = {
  preset: 'react-native',
  testEnvironment: 'node',
  setupFilesAfterEnv: ['<rootDir>/jest.setup.js'],
  testMatch: ['**/__tests__/**/*.ts?(x)', '**/?(*.)+(spec|test).ts?(x)'],
  moduleFileExtensions: ['ts', 'tsx', 'js', 'jsx', 'json', 'node'],
  collectCoverageFrom: [
    'component/**/*.{ts,tsx}',
    '!component/**/*.d.ts',
    '!component/**/index.ts',
    '!**/__tests__/**',
  ],
  coverageThreshold: {
    global: {
      branches: 50,
      functions: 50,
      lines: 50,
      statements: 50,
    },
  },
  testPathIgnorePatterns: ['/node_modules/', '/android/', '/ios/', '/firebase-emulator/'],
  moduleNameMapper: {
    '@expo/vector-icons/Ionicons': '<rootDir>/__mocks__/@expo/vector-icons/Ionicons.js',
    'expo-secure-store': '<rootDir>/__mocks__/expo-secure-store.js',
    'expo-device': '<rootDir>/__mocks__/expo-device.js',
    'expo-crypto': '<rootDir>/__mocks__/expo-crypto.js',
    'expo-local-authentication': '<rootDir>/__mocks__/expo-local-authentication.js',
    'expo-device': '<rootDir>/__mocks__/expo-device.js',
    'react-native-quick-crypto': '<rootDir>/__mocks__/react-native-quick-crypto.js',
    'expo-file-system': '<rootDir>/__mocks__/expo-file-system.js',
  },
  transformIgnorePatterns: [
    'node_modules/(?!(react-native|@react-native|@react-navigation|expo|@expo|@noble|expo-secure-store|expo-modules-core|react-native-vector-icons|@react-native-firebase)/)',
  ],
};
