/**
 * Platform-neutral contract for OS-backed credential encryption (macOS Keychain,
 * Windows DPAPI, Linux libsecret, or Electron safeStorage).
 *
 * Core packages and vaults depend only on this interface so `@better-me/agent-host`
 * and `@better-me/desktop` never require `@siwc/local` as a core dependency.
 */
export interface CredentialEncryption {
  /** Stable format identifier. Keep unchanged while existing encrypted files use this provider. */
  id: string;
  isAvailable(): boolean | Promise<boolean>;
  encrypt(plaintext: string): Uint8Array | Promise<Uint8Array>;
  decrypt(ciphertext: Uint8Array): string | Promise<string>;
}
