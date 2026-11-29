import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createTestCredentialEncryption } from "../src/chatgpt/credential-encryption.js";
import { SourceCredentialVault } from "../src/sources/credential-vault.js";
import { TrustedIntranetRegistry } from "../src/sources/intranet-registry.js";
import { ControlledRemoteTransport } from "../src/sources/remote-transport.js";
import { SnapshotStore } from "../src/sources/snapshot-store.js";
import { EphemeralCloneManager } from "../src/sources/ephemeral-clone.js";
import { CompositeEvidenceBroker } from "../src/sources/composite-broker.js";
import { buildPdfExtractedPagesSnapshot } from "../src/sources/pdf-extractor.js";

async function createMockBroker(
  t: test.TestContext,
  handler: (url: URL, headers: Record<string, string>) => { status: number; headers?: Record<string, string>; body: string | Buffer },
  opts: { maxFileBytes?: number; maxGrantBytes?: number } = {},
) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "betterme-adapters-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const intranetRegistry = new TrustedIntranetRegistry({ ownerId: "owner-1", directory: path.join(dir, "sources") });
  const credentialVault = new SourceCredentialVault({
    ownerId: "owner-1",
    directory: path.join(dir, "sources"),
    encryption: createTestCredentialEncryption(),
  });
  const transport = new ControlledRemoteTransport({
    intranetRegistry,
    resolveDns: async () => [{ address: "93.184.216.34", family: 4 }],
    send: async req => {
      const res = handler(req.url, req.headers);
      return {
        status: res.status,
        headers: { "content-type": "application/json", ...(res.headers ?? {}) },
        bytes: Buffer.isBuffer(res.body) ? res.body : Buffer.from(res.body, "utf8"),
      };
    },
  });
  const snapshotStore = new SnapshotStore({
    directory: path.join(dir, "snapshots"),
    maxFileBytes: opts.maxFileBytes,
    maxGrantBytes: opts.maxGrantBytes,
  });
  const ephemeralClones = new EphemeralCloneManager({
    directory: path.join(dir, "ephemeral"),
    transport,
  });
  const broker = new CompositeEvidenceBroker({
    ownerId: "owner-1",
    transport,
    credentialVault,
    intranetRegistry,
    snapshotStore,
    ephemeralClones,
    maxFileBytes: opts.maxFileBytes,
  });
  t.after(() => broker.dispose());
  return { dir, broker, credentialVault, snapshotStore };
}

test("AC-8: GitHub profile strictly filters owner.login (no org/collaborator repos), prioritizes non-Fork, and marks defaultBranchOnly search caveat", async t => {
  const { broker, credentialVault } = await createMockBroker(t, url => {
    if (url.hostname === "api.github.com" && (url.pathname === "/user/repos" || url.pathname === "/users/nanfengovo/repos")) {
      return {
        status: 200,
        body: JSON.stringify([
          { name: "better-me", full_name: "nanfengovo/better-me", owner: { login: "nanfengovo" }, fork: false, private: false, default_branch: "main", description: "Career OS" },
          { name: "private-lab", full_name: "nanfengovo/private-lab", owner: { login: "nanfengovo" }, fork: false, private: true, default_branch: "main" },
          { name: "forked-lib", full_name: "nanfengovo/forked-lib", owner: { login: "nanfengovo" }, fork: true, private: false, default_branch: "main", parent: { full_name: "upstream/lib" } },
          { name: "company-core", full_name: "acme-org/company-core", owner: { login: "acme-org" }, fork: false, private: true, default_branch: "main" },
          { name: "friend-repo", full_name: "alice/friend-repo", owner: { login: "alice" }, fork: false, private: false, default_branch: "main" },
        ]),
      };
    }
    return { status: 404, body: "{}" };
  });

  const cred = await credentialVault.save({
    label: "GH PAT",
    platform: "github",
    instanceOrigin: "https://github.com",
    platformAccountLogin: "nanfengovo",
    token: "ghp_test_token_123456",
  });

  const preview = await broker.inspectRemote({
    url: "https://github.com/nanfengovo",
    credentialRefId: cred.id,
    includePrivate: true,
  });
  assert.equal(preview.sourceKind, "git_profile");
  assert.equal(preview.nonForkRepoCount, 2);
  assert.equal(preview.forkRepoCount, 1);
  // Org and collaborator repos MUST be excluded!
  assert.ok(!preview.repos?.some(r => r.ownerLogin !== "nanfengovo"));

  // Default grant excludes Forks in directory listing, while _profile.md lists Forks with upstream attribution.
  const grantNoFork = await broker.grantRemote({
    url: "https://github.com/nanfengovo",
    credentialRefId: cred.id,
    includePrivate: true,
    includeForks: false,
  });
  const listed = await broker.execute(grantNoFork, { operation: "list", path: "" });
  assert.deepEqual(listed.entries?.map(e => e.path), ["_profile.md", "better-me", "private-lab"]);

  const profileMd = await broker.execute(grantNoFork, { operation: "read", path: "_profile.md" });
  assert.match(profileMd.evidence[0]!.excerpt, /非 Fork 仓库（2）/);
  assert.match(profileMd.evidence[0]!.excerpt, /upstream\/lib/);
  assert.ok(!profileMd.evidence[0]!.excerpt.includes("company-core"));

  // Homepage root search carries defaultBranchOnly + absenceNotProven caveat.
  const search = await broker.execute(grantNoFork, { operation: "search", path: "", query: "Career OS" });
  assert.equal(search.searchCaveat?.defaultBranchOnly, true);
  assert.equal(search.searchCaveat?.absenceNotProven, true);
  assert.equal(search.evidence.length, 1);

  // Explicit includeForks=true includes Fork repo.
  const grantWithFork = await broker.grantRemote({
    url: "https://github.com/nanfengovo",
    credentialRefId: cred.id,
    includePrivate: false,
    includeForks: true,
  });
  const listedWithFork = await broker.execute(grantWithFork, { operation: "list", path: "" });
  assert.deepEqual(listedWithFork.entries?.map(e => e.path), ["_profile.md", "better-me", "forked-lib"]);
});

test("GitHub large repo truncated:true tree seamlessly falls back to on-demand single-level /contents listing", async t => {
  let contentsCalled = false;
  const { broker } = await createMockBroker(t, url => {
    if (url.pathname === "/repos/nanfengovo/huge-monorepo") {
      return { status: 200, body: JSON.stringify({ default_branch: "main", private: false }) };
    }
    if (url.pathname === "/repos/nanfengovo/huge-monorepo/branches/main") {
      return { status: 200, body: JSON.stringify({ commit: { sha: "1".repeat(40) } }) };
    }
    if (url.pathname === "/repos/nanfengovo/huge-monorepo/branches") {
      return { status: 200, body: JSON.stringify([{ name: "main" }]) };
    }
    if (url.pathname === `/repos/nanfengovo/huge-monorepo/git/trees/${"1".repeat(40)}`) {
      return { status: 200, body: JSON.stringify({ truncated: true, tree: [] }) };
    }
    if (url.pathname === "/repos/nanfengovo/huge-monorepo/contents/") {
      contentsCalled = true;
      return {
        status: 200,
        body: JSON.stringify([
          { name: "apps", path: "apps", type: "dir" },
          { name: "README.md", path: "README.md", type: "file" },
          { name: ".env", path: ".env", type: "file" },
        ]),
      };
    }
    return { status: 404, body: "{}" };
  });

  const grant = await broker.grantRemote({ url: "https://github.com/nanfengovo/huge-monorepo" });
  const listed = await broker.execute(grant, { operation: "list", path: "" });
  assert.equal(contentsCalled, true);
  assert.deepEqual(listed.entries, [
    { path: "apps", kind: "directory" },
    { path: "README.md", kind: "file" },
  ]);
});

test("AC-7: SnapshotStore enforces per-file & per-grant quotas, protects confirmed citations, and supports PDF page-mapped snapshots + abstract_only papers", async t => {
  const smallStore = new SnapshotStore({
    directory: await mkdtemp(path.join(os.tmpdir(), "betterme-snap-quota-")),
    maxFileBytes: 100,
    maxGrantBytes: 180,
  });
  t.after(() => smallStore.purgeGrant("remote_grant_quota"));

  // 1. Oversize single file (> 100 B) honestly reports oversize_file & offlineVerifiable=false.
  const oversize = await smallStore.putTextFile("remote_grant_quota", "big.ts", Buffer.from("x".repeat(120), "utf8"));
  assert.equal(oversize.persisted, false);
  assert.equal(oversize.snapshotStatus, "oversize_file");
  assert.equal(oversize.offlineVerifiable, false);

  // 2. Confirmed file is NEVER evicted when quota is reached; unconfirmed file IS evicted.
  const f1 = await smallStore.putTextFile("remote_grant_quota", "confirmed.ts", Buffer.from("a".repeat(90), "utf8"));
  assert.equal(f1.offlineVerifiable, true);
  await smallStore.markConfirmed("remote_grant_quota", ["confirmed.ts"]);

  const f2 = await smallStore.putTextFile("remote_grant_quota", "temp.ts", Buffer.from("b".repeat(80), "utf8"));
  assert.equal(f2.offlineVerifiable, true);

  // Adding f3 (80 B) exceeds 180 B -> must evict unconfirmed temp.ts while preserving confirmed.ts!
  const f3 = await smallStore.putTextFile("remote_grant_quota", "new.ts", Buffer.from("c".repeat(80), "utf8"));
  assert.equal(f3.persisted, true);
  assert.deepEqual(f3.evictedPaths, ["temp.ts"]);
  assert.ok(await smallStore.readTextFile("remote_grant_quota", "confirmed.ts"));
  assert.equal(await smallStore.readTextFile("remote_grant_quota", "temp.ts"), undefined);

  // Mark new.ts confirmed too -> now 170/180 B are confirmed; adding 50 B cannot evict confirmed files -> quota_exceeded!
  await smallStore.markConfirmed("remote_grant_quota", ["new.ts"]);
  const f4 = await smallStore.putTextFile("remote_grant_quota", "overflow.ts", Buffer.from("d".repeat(50), "utf8"));
  assert.equal(f4.persisted, false);
  assert.equal(f4.snapshotStatus, "quota_exceeded");
  assert.equal(f4.offlineVerifiable, false);

  // 3. Abstract-only DOI paper explicitly sets readCoverage: "abstract_only".
  let online = true;
  const { broker, snapshotStore } = await createMockBroker(t, url => {
    if (!online) throw new Error("offline");
    if (url.hostname === "api.crossref.org") {
      return {
        status: 200,
        body: JSON.stringify({
          message: {
            title: ["Distributed Agent Scheduling"],
            author: [{ given: "Feng", family: "Nan" }],
            abstract: "<jats:p>We present a deterministic scheduling kernel.</jats:p>",
          },
        }),
      };
    }
    return { status: 404, body: "{}" };
  });

  const doiGrant = await broker.grantRemote({ url: "https://doi.org/10.1000/test-paper" });
  assert.equal(doiGrant.scope?.readCoverage, "abstract_only");
  const overview = await broker.execute(doiGrant, { operation: "read", path: "_overview.md" });
  assert.equal(overview.evidence[0]!.readCoverage, "abstract_only");
  assert.equal(overview.evidence[0]!.offlineVerifiable, true);
  assert.match(overview.evidence[0]!.excerpt, /Abstract Only/);

  // 4. PDF page-mapped snapshot (`pdf_extracted_pages_v1`) works completely offline with pageNumber & parse_failed tracking!
  const pdfSnap = buildPdfExtractedPagesSnapshot([
    { pageNumber: 1, status: "ok", text: "1. Introduction\nOur scheduling engine reduces p99 latency." },
    { pageNumber: 2, status: "parse_failed", text: "", issue: "本页无可提取文本（扫描图）" },
    { pageNumber: 3, status: "ok", text: "2. Experiments\nEvaluated across 32 nodes." },
  ]);
  await snapshotStore.putPdfSnapshot(doiGrant.id, "_paper.pdf", pdfSnap, { readCoverage: "full" });
  online = false; // Completely offline!
  const toc = await broker.execute(doiGrant, { operation: "read", path: "_toc.md" });
  assert.match(toc.evidence[0]!.excerpt, /第 2 页解析失败/);
  const page3 = await broker.execute(doiGrant, { operation: "read", path: "pages/page-003.txt" });
  assert.equal(page3.evidence[0]!.pageNumber, 3);
  assert.equal(page3.evidence[0]!.verificationBasis, "pdf_extracted_snapshot");
  assert.equal(page3.evidence[0]!.offlineVerifiable, true);
  assert.match(page3.evidence[0]!.excerpt, /Evaluated across 32 nodes/);
});

test("Cloud notes (Notion) and Tier C restricted platforms (知乎/公众号/LinkedIn) behave honestly", async t => {
  const { broker, credentialVault } = await createMockBroker(t, url => {
    if (url.hostname === "api.notion.com" && url.pathname.includes("/v1/pages/")) {
      return {
        status: 200,
        body: JSON.stringify({ properties: { title: { title: [{ plain_text: "Architecture Notes" }] } } }),
      };
    }
    if (url.hostname === "api.notion.com" && url.pathname.includes("/v1/blocks/")) {
      return {
        status: 200,
        body: JSON.stringify({
          results: [
            { type: "heading_2", heading_2: { rich_text: [{ plain_text: "Design Goals" }] } },
            { type: "paragraph", paragraph: { rich_text: [{ plain_text: "Deterministic replay with offline snapshots." }] } },
          ],
        }),
      };
    }
    return { status: 404, body: "{}" };
  });

  const notionCred = await credentialVault.save({
    label: "Notion ReadOnly",
    platform: "notion",
    instanceOrigin: "https://api.notion.com",
    platformAccountLogin: "workspace-feng",
    token: "secret_notion_readonly_token_1234",
  });
  const notionGrant = await broker.grantRemote({
    url: "https://www.notion.so/Architecture-Notes-0123456789abcdef0123456789abcdef",
    credentialRefId: notionCred.id,
  });
  const doc = await broker.execute(notionGrant, { operation: "read", path: "_index.md" });
  assert.match(doc.evidence[0]!.excerpt, /Deterministic replay with offline snapshots/);

  // Tier C restricted platforms fail closed cleanly with local export guidance.
  for (const restrictedUrl of [
    "https://zhuanlan.zhihu.com/p/123456",
    "https://mp.weixin.qq.com/s/abcdefg",
    "https://www.linkedin.com/in/someone",
  ]) {
    const preview = await broker.inspectRemote({ url: restrictedUrl });
    assert.equal(preview.restrictedPlatform, true);
    assert.ok(preview.restrictionGuidance?.includes("Markdown"));
    await assert.rejects(
      broker.grantRemote({ url: restrictedUrl }),
      (err: { code?: string }) => err.code === "platform_access_restricted",
    );
  }
});
