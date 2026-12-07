import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  normalizeAddressKey,
  createAmapOfficeProvider,
} from "../src/office-address-provider.js";
import type { OfficeAddressProvider } from "../src/office-address.js";

describe("AMap address cache key normalization", () => {
  it("uses only exact normalized AMap cache keys including districts, buildings and postal geography", async () => {
    const base = "浦东新区科苑路399号张江创新园A座301室";
    assert.notEqual(normalizeAddressKey("上海市", base), normalizeAddressKey("上海市", base.replace("A座", "B座")));
    assert.notEqual(normalizeAddressKey("上海市", base), normalizeAddressKey("上海市", base.replace("浦东新区", "闵行区")));
    assert.notEqual(normalizeAddressKey("上海市", base, { countryCode: "CN", postalCode: "000123" }),
      normalizeAddressKey("上海市", base, { countryCode: "CN", postalCode: "000456" }));
    assert.notEqual(normalizeAddressKey("上海市", base, { countryCode: "CN" }),
      normalizeAddressKey("上海市", base, { countryCode: "JP" }));

    const tempDir = mkdtempSync(join(tmpdir(), "geo-cache-test-"));
    let time = 100_000, transportCalls = 0;
    const transport = { request: async ({ url }: { url: string }) => {
      transportCalls++;
      const query = new URL(url).searchParams.get("address")!;
      return { status: 200, url, headers: {}, text: JSON.stringify({ status: "1", info: "OK", count: "1", geocodes: [{
        formatted_address: "上海市" + query, country: "中国", province: "上海市", city: "上海市",
        district: "浦东新区", street: "科苑路", number: "399号", location: "121.594567,31.206789", level: "门牌号",
      }] }) };
    } };
    try {
      const provider = () => createAmapOfficeProvider(transport, { key: "test-amap-key", dataDirectory: tempDir, now: () => time });
      const location = { id: "loc-test-1", kind: "office" as const, countryCode: "CN", evidence: [], precision: "unknown" as const,
        verification: "unverified" as const, raw: base };
      const toolContext = { throwIfCancelled() {} } as Parameters<OfficeAddressProvider["search"]>[1];
      const input = { query: base, locality: "上海市", location };
      const first = await provider().search(input, toolContext);
      assert.equal(first.length, 1);
      assert.ok(existsSync(join(tempDir, "geo-address-cache-v2.json")));
      const reopened = provider();
      assert.deepEqual(await reopened.search(input, toolContext), first);
      assert.equal(transportCalls, 1, "same exact address replays the stored proposal after restart");
      await reopened.search({ ...input, query: base.replace("A座", "B座") }, toolContext);
      time += 2_000;
      await reopened.search({ ...input, query: base.replace("浦东新区", "闵行区") }, toolContext);
      assert.equal(transportCalls, 3, "distinct buildings and districts miss the exact cache");
    } finally { rmSync(tempDir, { recursive: true, force: true }); }
  });
});
