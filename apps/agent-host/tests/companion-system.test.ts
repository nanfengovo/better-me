import assert from "node:assert/strict";
import test from "node:test";
import {
  parseDarwinVmStatUsedBytes,
  parseLinuxMeminfoUsedBytes,
  readCompanionNetwork,
} from "../src/host/companion-network.js";

test("parseDarwinVmStatUsedBytes parses macOS vm_stat output accurately and clamps to total", () => {
  const sample = [
    "Mach Virtual Memory Statistics: (page size of 16384 bytes)",
    "Pages free:                               102400.",
    "Pages active:                             400000.",
    "Pages inactive:                           200000.",
    "Pages wired down:                         150000.",
    "Pages occupied by compressor:             50000.",
  ].join("\n");
  const total = 32 * 1024 ** 3;
  const used = parseDarwinVmStatUsedBytes(sample, total);
  assert.equal(used, (400000 + 150000 + 50000) * 16384);
  assert.equal(parseDarwinVmStatUsedBytes(sample, 1024), 1024);
  assert.equal(parseDarwinVmStatUsedBytes(sample, 0), undefined);
  assert.equal(parseDarwinVmStatUsedBytes(sample, -1), undefined);
  assert.equal(parseDarwinVmStatUsedBytes("invalid", total), undefined);
});

test("parseLinuxMeminfoUsedBytes subtracts MemAvailable from MemTotal without overcounting page cache", () => {
  const raw = [
    "MemTotal:       16384000 kB",
    "MemFree:         1024000 kB",
    "MemAvailable:    9216000 kB",
  ].join("\n");
  const total = 16_384_000 * 1024;
  assert.equal(parseLinuxMeminfoUsedBytes(raw, total), (16_384_000 - 9_216_000) * 1024);
  assert.equal(parseLinuxMeminfoUsedBytes("MemTotal: 1000 kB\n", total), undefined);
  assert.equal(parseLinuxMeminfoUsedBytes(raw, 0), undefined);
});

test("readCompanionNetwork returns bounded host CPU/RAM telemetry immediately on cold start", async () => {
  const reading = await readCompanionNetwork();
  if (reading.cpuCores !== undefined) {
    assert.ok(Number.isInteger(reading.cpuCores) && reading.cpuCores > 0);
  }
  assert.ok(
    reading.cpuPct !== undefined && reading.cpuPct >= 0 && reading.cpuPct <= 100,
    "cold-start read should resolve a bounded immediate cpuPct instead of undefined",
  );
  if (reading.memTotalBytes !== undefined) {
    assert.ok(reading.memTotalBytes > 0);
  }
  if (reading.memPct !== undefined) {
    assert.ok(reading.memPct >= 0 && reading.memPct <= 100);
  }
});
