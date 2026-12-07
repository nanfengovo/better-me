import assert from "node:assert/strict";
import test from "node:test";
import { createElectronCredentialEncryption } from "../src/main/credential-encryption.js";

test("Electron safeStorage credential encryption round-trips plaintext when backend is available", async () => {
  const encryption = createElectronCredentialEncryption(
    {
      isEncryptionAvailable: () => true,
      encryptString: (text) => Buffer.from(`enc:${text}`, "utf8"),
      decryptString: (buf) => {
        const s = buf.toString("utf8");
        assert.ok(s.startsWith("enc:"));
        return s.slice(4);
      },
      getSelectedStorageBackend: () => "gnome_libsecret",
    },
    () => true,
    "darwin",
  );

  assert.equal(encryption.id, "electron-safe-storage-v1");
  assert.equal(encryption.isAvailable(), true);
  const cipher = (await encryption.encrypt('{"accessToken":"secret-token"}')) as Buffer;
  assert.equal(Buffer.from(cipher).toString("utf8").includes("enc:"), true);
  assert.equal(await encryption.decrypt(cipher), '{"accessToken":"secret-token"}');
});

test("Electron safeStorage refuses Linux basic_text plaintext fallback", () => {
  const encryption = createElectronCredentialEncryption(
    {
      isEncryptionAvailable: () => true,
      encryptString: () => Buffer.from("never"),
      decryptString: () => "never",
      getSelectedStorageBackend: () => "basic_text",
    },
    () => true,
    "linux",
  );

  assert.equal(encryption.isAvailable(), false);
  assert.throws(() => encryption.encrypt("secret"), /unavailable/i);
  assert.throws(() => encryption.decrypt(Buffer.from("secret")), /unavailable/i);
});

test("Electron safeStorage refuses when app is not ready or OS encryption is unavailable", () => {
  const notReady = createElectronCredentialEncryption(
    {
      isEncryptionAvailable: () => true,
      encryptString: () => Buffer.from("never"),
      decryptString: () => "never",
      getSelectedStorageBackend: () => "gnome_libsecret",
    },
    () => false,
    "darwin",
  );
  assert.equal(notReady.isAvailable(), false);
  assert.throws(() => notReady.encrypt("secret"), /unavailable/i);

  const unavailable = createElectronCredentialEncryption(
    {
      isEncryptionAvailable: () => false,
      encryptString: () => Buffer.from("never"),
      decryptString: () => "never",
      getSelectedStorageBackend: () => "unknown",
    },
    () => true,
    "darwin",
  );
  assert.equal(unavailable.isAvailable(), false);
  assert.throws(() => unavailable.encrypt("secret"), /unavailable/i);
});
