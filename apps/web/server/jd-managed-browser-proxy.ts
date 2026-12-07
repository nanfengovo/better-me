import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, readdir, stat } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";

const exec = promisify(execFile);
const PROXY = "http://127.0.0.1:17891";
const CONFIG_SHA = "ab39c59d8efe8669239223e227225fed3481c006172ec27762f1106e9704caac";
const DEFAULT_PROXY_BIN = "mihomo-windows-amd64-compatible.exe";
// Derived from the sole executable in the official v1.19.32 archive whose pinned
// SHA256 is 974a4d7ad69aed27aa2e8f91d61113573c14dadb14562c63e58effabf59816f0.
const DEFAULT_EXE_SHA = "04f8d7fc2b314771e1ecbf15951d59f0e1cb7914503c88cfb6972ff6a824e314";
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const samePath = (first: string, second: string) => path.win32.resolve(first).toLowerCase() === path.win32.resolve(second).toLowerCase();
const object = (value: unknown): Record<string, unknown> | undefined => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const timestamp = (value: unknown) => typeof value === "string" && /^\d{4}-\d\d-\d\dT/.test(value) ? Date.parse(value) : NaN;

export type ManagedProxyEvidence = {
  config: Uint8Array; configModifiedAt: number; state: unknown; manifest: unknown;
  executableSha256: string; identity: string;
};
export type ManagedProxyMachine = {
  process?: { processId: number; createdAt: string; executable: string; command: string };
  listeners: Array<{ processId: number; address: string; port: number }>;
};
export type ManagedProxyVerifierOptions = {
  rootDirectory?: string;
  readEvidence?: () => Promise<ManagedProxyEvidence>;
  readMachine?: (processId: number) => Promise<ManagedProxyMachine>;
};

/** Read-only, fail-closed attestation of this repository's one already-managed helper.
 * It never probes a proxy, executes the helper, writes files, or changes networking.
 * The helper has no hot-reload/controller: this checks startup ownership and the
 * unchanged on-disk startup configuration, not the helper's private memory.
 */
export function createManagedDomesticBrowserProxyVerifier(options: ManagedProxyVerifierOptions = {}) {
  const suppliedRoot = options.rootDirectory ?? path.join(import.meta.dirname, "../../..");
  const root = /^[A-Za-z]:[\\/]|^\\\\/.test(suppliedRoot) ? path.win32.resolve(suppliedRoot) : path.resolve(suppliedRoot);
  const directory = path.join(root, "data/domestic-route");
  const configuredExe = process.env.BETTERME_MANAGED_PROXY_BIN?.trim() || DEFAULT_PROXY_BIN;
  const configuredExeSha = (process.env.BETTERME_MANAGED_PROXY_SHA256?.trim() || DEFAULT_EXE_SHA).toLowerCase();
  const isCustomProxyBinary = Boolean(
    process.env.BETTERME_MANAGED_PROXY_BIN?.trim() || process.env.BETTERME_MANAGED_PROXY_SHA256?.trim(),
  );
  const executable = path.isAbsolute(configuredExe) ? configuredExe : path.join(directory, configuredExe);
  const configuration = path.join(directory, "config.yaml");
  const processFile = path.join(directory, "process.json");
  const manifestDirectory = path.join(directory, "candidates");
  let executableCache: { identity: string; hash: string } | undefined;
  const fileIdentity = async (file: string) => {
    const value = await stat(file, { bigint: true });
    if (!value.isFile()) throw new Error("invalid file");
    return { identity: [value.dev, value.ino, value.size, value.mtimeNs, value.ctimeNs, value.birthtimeNs].join("/"), size: Number(value.size), modified: Number(value.mtimeMs) };
  };
  const smallFile = async (file: string) => {
    const before = await fileIdentity(file);
    if (before.size < 1 || before.size > 8192) throw new Error("invalid file");
    const bytes = await readFile(file);
    const after = await fileIdentity(file);
    if (before.identity !== after.identity || bytes.length !== before.size) throw new Error("file changed");
    return { bytes, ...after };
  };
  const readEvidence = options.readEvidence ?? (async (): Promise<ManagedProxyEvidence> => {
    const before = await fileIdentity(executable);
    if (isCustomProxyBinary ? (before.size < 1 || before.size > 256 * 1024 * 1024) : before.size !== 61_276_672) {
      throw new Error("invalid executable");
    }
    if (executableCache?.identity !== before.identity) {
      const hash = createHash("sha256");
      for await (const chunk of createReadStream(executable)) hash.update(chunk as Buffer);
      if ((await fileIdentity(executable)).identity !== before.identity) throw new Error("executable changed");
      executableCache = { identity: before.identity, hash: hash.digest("hex") };
    }
    const [config, state] = await Promise.all([smallFile(configuration), smallFile(processFile)]);
    const stateValue = object(JSON.parse(state.bytes.toString("utf8")));
    const entries = await readdir(manifestDirectory, { withFileTypes: true });
    const candidates = entries.filter(entry => entry.isDirectory() && /^\d{8}T\d{9}Z-[a-z0-9-]+$/i.test(entry.name))
      .map(entry => entry.name).sort().reverse().slice(0, 32);
    let manifest: { value: Record<string, unknown>; identity: string } | undefined;
    for (const name of candidates) {
      try {
        const file = await smallFile(path.join(manifestDirectory, name, "manifest.json"));
        const value = object(JSON.parse(file.bytes.toString("utf8")));
        if (value?.activeProcessId === stateValue?.processId && value?.candidateSha256 === CONFIG_SHA) {
          manifest = { value, identity: file.identity };
          break;
        }
      } catch { /* This candidate is not evidence for the running process. */ }
    }
    if (!manifest) throw new Error("active manifest unavailable");
    return {
      config: config.bytes, configModifiedAt: config.modified, state: stateValue, manifest: manifest.value,
      executableSha256: executableCache.hash, identity: [before.identity, config.identity, state.identity, manifest.identity].join("|"),
    };
  });
  const readMachine = options.readMachine ?? (async (processId: number): Promise<ManagedProxyMachine> => {
    const script = `$ErrorActionPreference='Stop';[Console]::OutputEncoding=New-Object System.Text.UTF8Encoding($false);$p=Get-CimInstance Win32_Process -Filter 'ProcessId = ${processId}';if($p){[pscustomobject]@{processId=[int]$p.ProcessId;createdAt=$p.CreationDate.ToUniversalTime().ToString('o');executable=$p.ExecutablePath;command=$p.CommandLine}|ConvertTo-Json -Compress}else{'null'}`;
    // netstat avoids the much slower Get-NetTCPConnection enumeration. Both
    // commands are read-only; only this recorded process's metadata is queried.
    const [processResult, listenerResult] = await Promise.all([
      exec("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")], { windowsHide: true, timeout: 5000, maxBuffer: 16_384 }),
      exec("netstat.exe", ["-ano", "-p", "tcp"], { windowsHide: true, timeout: 5000, maxBuffer: 2 * 1024 * 1024 }),
    ]);
    const listeners: ManagedProxyMachine["listeners"] = [];
    for (const line of listenerResult.stdout.split(/\r?\n/)) {
      const fields = line.trim().split(/\s+/);
      const endpointField = fields[1];
      if (fields.length !== 5 || fields[0] !== "TCP" || fields[3] !== "LISTENING" || !endpointField) continue;
      const endpoint = endpointField.match(/^(.*):17891$/);
      if (endpoint && endpoint[1] !== undefined) listeners.push({ processId: Number(fields[4]), address: endpoint[1], port: 17891 });
    }
    const process = JSON.parse(processResult.stdout.trim()) as ManagedProxyMachine["process"] | null;
    return { ...(process ? { process } : {}), listeners };
  });
  return async function verify(proxyUrl: string | undefined): Promise<boolean> {
    if (proxyUrl !== PROXY || (!options.readMachine && process.platform !== "win32")) return false;
    try {
      if (!/^[a-f0-9]{64}$/.test(configuredExeSha)) return false;
      const before = await readEvidence();
      const state = object(before.state), manifest = object(before.manifest);
      if (!state || !manifest || sha(before.config) !== CONFIG_SHA || before.executableSha256 !== configuredExeSha) return false;
      // The pinned bytes include the complete existing allow rules, final
      // MATCH,REJECT, loopback-only binding, disabled TUN/controller, and DNS.
      // Any extra bypass, domain, port, rule provider or changed setting fails.
      const interfaceName = Buffer.from(before.config).toString("utf8").match(/^interface-name: '([^'\r\n]+)'$/m)?.[1];
      if (!Number.isSafeInteger(state.processId) || Number(state.processId) <= 0 || state.port !== 17891
        || !interfaceName || state.interfaceName !== interfaceName
        || !Number.isSafeInteger(state.interfaceIndex) || Number(state.interfaceIndex) <= 0
        || manifest.candidateSha256 !== CONFIG_SHA || manifest.activeProcessId !== state.processId
        || manifest.engineValidation !== "passed_exit_0" || manifest.activeConfigurationChanged !== true) return false;
      const machine = await readMachine(Number(state.processId));
      const owned = machine.process;
      const listener = machine.listeners[0];
      if (!owned || owned.processId !== state.processId || !samePath(owned.executable, executable)
        || machine.listeners.length !== 1 || !listener || listener.processId !== state.processId
        || listener.address !== "127.0.0.1" || listener.port !== 17891) return false;
      // Match the exact canonical command generated by domestic-route.ps1;
      // extra arguments, a different working directory or config are refused.
      const args = owned.command.match(/^"([^"\r\n]+)" -d "([^"\r\n]+)" -f "([^"\r\n]+)"\s*$/);
      if (!args || !args[1] || !args[2] || !args[3] || !samePath(args[1], executable) || !samePath(args[2], directory) || !samePath(args[3], configuration)) return false;
      const created = timestamp(owned.createdAt), started = timestamp(state.startedAt);
      const manifestCreated = timestamp(manifest.createdAt), activated = timestamp(manifest.activatedAt);
      if (![created, started, manifestCreated, activated, before.configModifiedAt].every(Number.isFinite)
        || created > started || started - created > 15_000 || before.configModifiedAt > created
        || manifestCreated > created || activated < started) return false;
      const after = await readEvidence();
      return before.identity === after.identity && sha(after.config) === CONFIG_SHA
        && after.executableSha256 === configuredExeSha && JSON.stringify(before.state) === JSON.stringify(after.state)
        && JSON.stringify(before.manifest) === JSON.stringify(after.manifest);
    } catch { return false; }
  };
}

export const verifyManagedDomesticBrowserProxy = createManagedDomesticBrowserProxyVerifier();
