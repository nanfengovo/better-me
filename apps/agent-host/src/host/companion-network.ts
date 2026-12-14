import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import os from "node:os";
import { promisify } from "node:util";

const execute = promisify(execFile);
type ByteCounters = { rx: number; tx: number };
type CpuSample = { idle: number; total: number; at: number };
export type CompanionSystemReading = {
  download?: number;
  upload?: number;
  cpuPct?: number;
  cpuCores?: number;
  memPct?: number;
  memUsedBytes?: number;
  memTotalBytes?: number;
};
type Sample = { at: number; interfaces: Map<string, ByteCounters> };

function put(interfaces: Sample["interfaces"], name: string, rx: number, tx: number) {
  if (Number.isSafeInteger(rx) && Number.isSafeInteger(tx) && rx >= 0 && tx >= 0) interfaces.set(name, { rx, tx });
}

async function interfaces() {
  const result = new Map<string, ByteCounters>();
  const options = { timeout: 1200, maxBuffer: 256 * 1024 };
  if (process.platform === "darwin") {
    const { stdout } = await execute("/usr/sbin/netstat", ["-ibn"], options);
    for (const line of stdout.trim().split("\n")) {
      const cols = line.trim().split(/\s+/);
      // en* are physical Ethernet/Wi-Fi. Link rows avoid counting IP aliases,
      // virtual interfaces and VPN traffic again.
      if (!/^en\d+$/.test(cols[0] ?? "") || !/^<Link#\d+>$/.test(cols[2] ?? "")) continue;
      put(result, cols[0]!, Number(cols.at(-5)), Number(cols.at(-2)));
    }
  } else if (process.platform === "linux") {
    const raw = await readFile("/proc/net/dev", "utf8");
    for (const line of raw.split("\n")) {
      const [name, values] = line.split(":");
      if (!name || !values || name.trim() === "lo") continue;
      const cols = values.trim().split(/\s+/);
      put(result, name.trim(), Number(cols[0]), Number(cols[8]));
    }
  } else if (process.platform === "win32") {
    const { stdout } = await execute("netstat.exe", ["-e"], { ...options, windowsHide: true });
    const row = stdout.match(/^\s*\S+\s+(\d+)\s+(\d+)[ \t]*\r?$/m);
    if (row) put(result, "host", Number(row[1]), Number(row[2]));
  }
  return result;
}

let prevCpu: CpuSample | undefined;

function readCpuTotals(): (CpuSample & { cores: number }) | undefined {
  const cpus = os.cpus();
  if (!cpus.length) return undefined;
  let idle = 0;
  let total = 0;
  for (let i = 0; i < cpus.length; i++) {
    const times = cpus[i]!.times;
    idle += times.idle;
    total += times.user + times.nice + times.sys + times.irq + times.idle;
  }
  return { idle, total, at: performance.now(), cores: cpus.length };
}

function cpuDeltaPct(before: CpuSample, after: CpuSample): number | undefined {
  const dTotal = after.total - before.total;
  const dIdle = after.idle - before.idle;
  if (dTotal <= 0 || dIdle < 0) return undefined;
  return Math.round(Math.max(0, Math.min(100, ((dTotal - dIdle) / dTotal) * 100)) * 10) / 10;
}

/** Parse macOS `vm_stat` (active + wired + compressor) for Activity-Monitor-consistent RAM usage. */
export function parseDarwinVmStatUsedBytes(stdout: string, totalBytes: number): number | undefined {
  if (!Number.isFinite(totalBytes) || totalBytes <= 0) return undefined;
  const pageSizeMatch = /page size of (\d+) bytes/i.exec(stdout);
  const pageSize = pageSizeMatch ? Number(pageSizeMatch[1]) : 16384;
  if (!Number.isFinite(pageSize) || pageSize <= 0) return undefined;
  const readPages = (label: string) => {
    const match = new RegExp(`(?:^|\\n)\\s*${label}:\\s*(\\d+)`, "i").exec(stdout);
    return match ? Number(match[1]) : 0;
  };
  const active = readPages("Pages active");
  const wired = readPages("Pages wired down");
  const compressed = readPages("Pages occupied by compressor");
  const used = (active + wired + compressed) * pageSize;
  if (!Number.isFinite(used) || used <= 0) return undefined;
  return Math.min(totalBytes, used);
}

/** Parse Linux `/proc/meminfo` (MemTotal - MemAvailable) so reclaimable page cache is not counted as used. */
export function parseLinuxMeminfoUsedBytes(raw: string, totalBytes: number): number | undefined {
  if (!Number.isFinite(totalBytes) || totalBytes <= 0) return undefined;
  const totalMatch = /(?:^|\n)MemTotal:\s*(\d+)\s*kB/i.exec(raw);
  const availMatch = /(?:^|\n)MemAvailable:\s*(\d+)\s*kB/i.exec(raw);
  if (!availMatch) return undefined;
  const total = totalMatch ? Number(totalMatch[1]) * 1024 : totalBytes;
  const avail = Number(availMatch[1]) * 1024;
  if (!Number.isFinite(total) || total <= 0 || !Number.isFinite(avail) || avail < 0) return undefined;
  return Math.max(0, Math.min(totalBytes, total - avail));
}

async function sampleHostMemory(): Promise<{ memPct?: number; memUsedBytes?: number; memTotalBytes?: number }> {
  const memTotalBytes = os.totalmem();
  if (!Number.isFinite(memTotalBytes) || memTotalBytes <= 0) return {};
  let memUsedBytes: number | undefined;
  if (process.platform === "darwin") {
    try {
      const { stdout } = await execute("/usr/bin/vm_stat", [], { timeout: 800, maxBuffer: 64 * 1024 });
      memUsedBytes = parseDarwinVmStatUsedBytes(stdout, memTotalBytes);
    } catch {
      // Fall back to os.freemem() below.
    }
  } else if (process.platform === "linux") {
    try {
      const raw = await readFile("/proc/meminfo", "utf8");
      memUsedBytes = parseLinuxMeminfoUsedBytes(raw, memTotalBytes);
    } catch {
      // Fall back to os.freemem() below.
    }
  }
  if (memUsedBytes === undefined) {
    const free = os.freemem();
    if (Number.isFinite(free) && free >= 0 && free <= memTotalBytes) {
      memUsedBytes = memTotalBytes - free;
    }
  }
  if (memUsedBytes === undefined) return { memTotalBytes };
  const memPct = Math.round(Math.max(0, Math.min(100, (memUsedBytes / memTotalBytes) * 100)) * 10) / 10;
  return { memPct, memUsedBytes, memTotalBytes };
}

let sample: Sample | undefined;
let reading: CompanionSystemReading = {};
let lastRead = -Infinity;
let inFlight: Promise<CompanionSystemReading> | undefined;

/** Sample only on demand; share the hardware read between viewers. */
export function readCompanionNetwork(): Promise<CompanionSystemReading> {
  if (inFlight) return inFlight;
  if (performance.now() - lastRead < 1_800) return Promise.resolve(reading);
  const cpuStart = readCpuTotals();
  const warmCpuBefore = prevCpu && cpuStart && cpuStart.at - prevCpu.at < 30_000 ? prevCpu : undefined;
  inFlight = Promise.all([
    interfaces().then(current => {
      const at = performance.now();
      const elapsed = sample ? (at - sample.at) / 1000 : 0;
      let download = 0;
      let upload = 0;
      let comparable = false;
      if (sample && elapsed > 0 && elapsed < 20) {
        for (const [name, next] of current) {
          const before = sample.interfaces.get(name);
          if (!before || next.rx < before.rx || next.tx < before.tx) continue;
          comparable = true;
          download += (next.rx - before.rx) / elapsed;
          upload += (next.tx - before.tx) / elapsed;
        }
      }
      sample = { at, interfaces: current };
      return comparable ? { download, upload } : {};
    }, () => {
      sample = undefined;
      return {};
    }),
    sampleHostMemory().catch(() => ({})),
  ]).then(async ([net, mem]) => {
    let cpuPct: number | undefined;
    let cpuCores = cpuStart?.cores;
    if (warmCpuBefore && cpuStart) {
      cpuPct = cpuDeltaPct(warmCpuBefore, cpuStart);
      prevCpu = { idle: cpuStart.idle, total: cpuStart.total, at: cpuStart.at };
    } else if (cpuStart) {
      // Cold start (or >30s idle): reuse the natural netstat/vm_stat I/O window to get an immediate CPU delta.
      let cpuEnd = readCpuTotals();
      if (cpuEnd && cpuDeltaPct(cpuStart, cpuEnd) === undefined) {
        await new Promise((resolve) => setTimeout(resolve, 60));
        cpuEnd = readCpuTotals();
      }
      if (cpuEnd) {
        cpuCores = cpuEnd.cores;
        cpuPct = cpuDeltaPct(cpuStart, cpuEnd);
        prevCpu = { idle: cpuEnd.idle, total: cpuEnd.total, at: cpuEnd.at };
      }
    }
    const cpu = {
      ...(cpuPct !== undefined ? { cpuPct } : {}),
      ...(cpuCores !== undefined ? { cpuCores } : {}),
    };
    const next: CompanionSystemReading = { ...net, ...cpu, ...mem };
    reading = next;
    return next;
  }).finally(() => {
    lastRead = performance.now();
    inFlight = undefined;
  });
  return inFlight;
}
