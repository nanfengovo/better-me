import { execFile, spawn } from "node:child_process";
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { promisify } from "node:util";
import type { CredentialEncryption } from "@siwc/local";

const execFileAsync = promisify(execFile);

const ENVELOPE_VERSION = 1;
const IV_BYTES = 12;
const TAG_BYTES = 16;

function encryptAesGcm(key: Buffer, plaintext: string): Uint8Array {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([Buffer.from([ENVELOPE_VERSION]), iv, tag, encrypted]);
}

function decryptAesGcm(key: Buffer, payload: Uint8Array): string {
  const buf = Buffer.from(payload);
  if (buf.length < 1 + IV_BYTES + TAG_BYTES + 1 || buf[0] !== ENVELOPE_VERSION) {
    throw new Error("Invalid encrypted credential envelope.");
  }
  const iv = buf.subarray(1, 1 + IV_BYTES);
  const tag = buf.subarray(1 + IV_BYTES, 1 + IV_BYTES + TAG_BYTES);
  const ciphertext = buf.subarray(1 + IV_BYTES + TAG_BYTES);
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
}

function parseHexKey(hex: string): Buffer {
  const trimmed = hex.trim();
  if (!/^[0-9a-f]{64}$/i.test(trimmed)) {
    throw new Error("Stored OS credential key has an invalid format.");
  }
  return Buffer.from(trimmed, "hex");
}

function createMacOsKeychainEncryption(scopeId: string): CredentialEncryption {
  const service = "BetterMe.SIWC.CredentialKey";
  const account = createHash("sha256").update(scopeId).digest("hex").slice(0, 32);
  let cachedKey: Buffer | undefined;

  async function loadKey(createIfMissing: boolean): Promise<Buffer> {
    if (cachedKey) return cachedKey;
    try {
      const { stdout } = await execFileAsync("/usr/bin/security", [
        "find-generic-password", "-s", service, "-a", account, "-w",
      ], { timeout: 10_000, maxBuffer: 4096 });
      cachedKey = parseHexKey(stdout);
      return cachedKey;
    } catch (error) {
      const code = (error as { code?: number | string })?.code;
      if (!createIfMissing || code !== 44) {
        throw new Error("macOS Keychain credential key is unavailable.", { cause: error });
      }
      const fresh = randomBytes(32);
      await execFileAsync("/usr/bin/security", [
        "add-generic-password", "-s", service, "-a", account, "-w", fresh.toString("hex"), "-U",
      ], { timeout: 10_000, maxBuffer: 4096 });
      cachedKey = fresh;
      return fresh;
    }
  }

  return {
    id: "macos-keychain-aes256gcm-v1",
    isAvailable: () => process.platform === "darwin" && existsSync("/usr/bin/security"),
    async encrypt(plaintext) {
      const key = await loadKey(true);
      return encryptAesGcm(key, plaintext);
    },
    async decrypt(ciphertext) {
      const key = await loadKey(false);
      return decryptAesGcm(key, ciphertext);
    },
  };
}

function runWithStdin(command: string, args: string[], input: string, timeoutMs = 10_000): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    let stdout = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("OS credential store timed out."));
    }, timeoutMs);
    child.stdout.on("data", chunk => { stdout += String(chunk); });
    child.once("error", error => { clearTimeout(timer); reject(error); });
    child.once("close", code => {
      clearTimeout(timer);
      if (code === 0) resolve(stdout);
      else reject(new Error(`OS credential store exited with status ${code ?? "unknown"}.`));
    });
    child.stdin.end(input, "utf8");
  });
}

function createWindowsDpapiEncryption(): CredentialEncryption {
  const ps = "powershell.exe";
  const baseArgs = ["-NoProfile", "-NonInteractive", "-Command"];
  return {
    id: "windows-dpapi-v1",
    isAvailable: () => process.platform === "win32",
    async encrypt(plaintext) {
      const script = [
        "Add-Type -AssemblyName System.Security;",
        "$in = [Console]::In.ReadToEnd();",
        "$bytes = [Text.Encoding]::UTF8.GetBytes($in);",
        "$enc = [Security.Cryptography.ProtectedData]::Protect($bytes, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser);",
        "[Console]::Out.Write([Convert]::ToBase64String($enc));",
      ].join(" ");
      const b64 = (await runWithStdin(ps, [...baseArgs, script], plaintext)).trim();
      return Buffer.from(b64, "base64");
    },
    async decrypt(ciphertext) {
      const script = [
        "Add-Type -AssemblyName System.Security;",
        "$in = [Console]::In.ReadToEnd().Trim();",
        "$bytes = [Convert]::FromBase64String($in);",
        "$dec = [Security.Cryptography.ProtectedData]::Unprotect($bytes, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser);",
        "[Console]::Out.Write([Text.Encoding]::UTF8.GetString($dec));",
      ].join(" ");
      return runWithStdin(ps, [...baseArgs, script], Buffer.from(ciphertext).toString("base64"));
    },
  };
}

function createLinuxLibsecretEncryption(scopeId: string): CredentialEncryption {
  const account = createHash("sha256").update(scopeId).digest("hex").slice(0, 32);
  let cachedKey: Buffer | undefined;

  async function hasSecretTool(): Promise<boolean> {
    if (process.platform !== "linux") return false;
    try {
      await execFileAsync("which", ["secret-tool"], { timeout: 3000 });
      return true;
    } catch {
      return false;
    }
  }

  async function loadKey(createIfMissing: boolean): Promise<Buffer> {
    if (cachedKey) return cachedKey;
    try {
      const { stdout } = await execFileAsync("secret-tool", [
        "lookup", "application", "betterme-siwc", "account", account,
      ], { timeout: 10_000, maxBuffer: 4096 });
      if (stdout.trim()) {
        cachedKey = parseHexKey(stdout);
        return cachedKey;
      }
    } catch { /* fall through if missing */ }
    if (!createIfMissing) throw new Error("Linux secret service credential key is unavailable.");
    const fresh = randomBytes(32);
    await runWithStdin("secret-tool", [
      "store", "--label=BetterMe ChatGPT Credential Key", "application", "betterme-siwc", "account", account,
    ], fresh.toString("hex"));
    cachedKey = fresh;
    return fresh;
  }

  return {
    id: "linux-libsecret-aes256gcm-v1",
    isAvailable: hasSecretTool,
    async encrypt(plaintext) {
      const key = await loadKey(true);
      return encryptAesGcm(key, plaintext);
    },
    async decrypt(ciphertext) {
      const key = await loadKey(false);
      return decryptAesGcm(key, ciphertext);
    },
  };
}

/**
 * OS-backed credential encryption for standalone Node.js Agent Host processes.
 * No plaintext fallback is ever permitted.
 */
export function createOsCredentialEncryption(scopeId: string): CredentialEncryption {
  if (process.platform === "darwin") return createMacOsKeychainEncryption(scopeId);
  if (process.platform === "win32") return createWindowsDpapiEncryption();
  if (process.platform === "linux") return createLinuxLibsecretEncryption(scopeId);
  return {
    id: "unsupported-os-v1",
    isAvailable: () => false,
    encrypt: () => { throw new Error("OS credential encryption is unavailable on this platform."); },
    decrypt: () => { throw new Error("OS credential encryption is unavailable on this platform."); },
  };
}

/**
 * Private parent-child IPC adapter used by the packaged Electron runtime child
 * process to delegate encryption/decryption to Electron main-process safeStorage.
 */
export function createIpcCredentialEncryption(): CredentialEncryption {
  type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> };
  const pending = new Map<string, Pending>();

  const onMessage = (message: unknown) => {
    if (!message || typeof message !== "object") return;
    const msg = message as { type?: unknown; id?: unknown; ok?: unknown; result?: unknown; error?: unknown };
    if (msg.type !== "betterme:siwc-crypto-result" || typeof msg.id !== "string") return;
    const entry = pending.get(msg.id);
    if (!entry) return;
    pending.delete(msg.id);
    clearTimeout(entry.timer);
    if (msg.ok) entry.resolve(msg.result);
    else entry.reject(new Error(typeof msg.error === "string" ? msg.error : "OS credential encryption failed."));
  };

  process.on("message", onMessage);

  function invoke<T>(op: "available" | "encrypt" | "decrypt", payload?: string): Promise<T> {
    if (typeof process.send !== "function") {
      return Promise.reject(new Error("Electron safeStorage IPC channel is unavailable."));
    }
    const id = randomUUID();
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error("Electron safeStorage IPC request timed out."));
      }, 15_000);
      timer.unref?.();
      pending.set(id, { resolve: value => resolve(value as T), reject, timer });
      process.send!({ type: "betterme:siwc-crypto", id, op, ...(payload !== undefined ? { payload } : {}) });
    });
  }

  return {
    id: "electron-safe-storage-v1",
    async isAvailable() {
      try { return await invoke<boolean>("available") === true; }
      catch { return false; }
    },
    async encrypt(plaintext) {
      const b64 = await invoke<string>("encrypt", plaintext);
      return Buffer.from(b64, "base64");
    },
    async decrypt(ciphertext) {
      return invoke<string>("decrypt", Buffer.from(ciphertext).toString("base64"));
    },
  };
}

/** Ephemeral in-memory AES-256-GCM encryption for isolated unit/integration tests only. */
export function createTestCredentialEncryption(key: Buffer = randomBytes(32), id = "test-aes256gcm-v1"): CredentialEncryption {
  return {
    id,
    isAvailable: () => true,
    encrypt: (plaintext) => encryptAesGcm(key, plaintext),
    decrypt: (ciphertext) => decryptAesGcm(key, ciphertext),
  };
}
