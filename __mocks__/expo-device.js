// Test-only mock for expo-device. isDevice is false by default,
// simulating an emulator; the real module reports a constant.
module.exports = {
  isDevice: false,
  deviceName: 'Test Device',
  brand: 'Test',
  modelName: 'Test',
};
