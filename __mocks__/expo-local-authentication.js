// Test-only mock for expo-local-authentication. Tests inject their
// own BiometricAdapter through VaultDeps instead; this mock exists so
// importing Vault.ts never touches native biometric code in Jest.
// It reports no hardware and never authenticates.
export const hasHardwareAsync = jest.fn().mockResolvedValue(false);
export const isEnrolledAsync = jest.fn().mockResolvedValue(false);
export const authenticateAsync = jest.fn().mockResolvedValue({ success: false });
