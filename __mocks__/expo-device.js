// Test-only mock for expo-device. isDevice is mutable so tests can
// simulate an emulator (false, the default) and a physical device
// (true). The real module reports a constant; tests must restore
// isDevice to false after toggling it.
module.exports = {
  isDevice: false,
  deviceName: 'Test Device',
  brand: 'Test',
  modelName: 'Test',
};
