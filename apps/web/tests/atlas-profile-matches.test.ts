import assert from "node:assert/strict";
import test from "node:test";
import { Window } from "happy-dom";
import type { ProjectedResume } from "@better-me/core";
import { projectBrowseRows, queryJobs, type AtlasDataset, type JobQueryInput } from "@better-me/opportunities";
import { atlasMatchProfile, createAtlasProfileMatcher, scanAtlasProfile, type AtlasProfileResults } from "../src/components/atlas/atlas-profile-matches";
import { bindAtlasDataset } from "../src/components/atlas/read-identity";
import { useAtlasProfileMatches, type AtlasProfileOptions } from "../src/components/atlas/use-atlas-profile-matches";
import { activatePrincipal } from "../src/lib/identity";
import { fixtureResume, recommendationDataset } from "./fixtures/resume-recommendations";

function projection(skills: string[], targetRoles: string[] = []): ProjectedResume {
  return { locale: "zh", templateId: "zh-classic", profile: { displayName: "合成甲", links: [], traits: [], targetRoles }, experiences: [], skills };
}
const index = { endpoint: "http://127.0.0.1:5178", token: "atlas-matching-test" };
const browse = (data: AtlasDataset) => ({ ...data, ...projectBrowseRows(data), view: "browse" as const });
const signal = () => new AbortController().signal;
async function reply(data: AtlasDataset, init: RequestInit) {
  const query = JSON.parse(String(init.body)) as JobQueryInput;
  const value = await queryJobs(data, query, { now: "2026-10-31T00:00:00Z" });
  return Response.json({ ok: true, requestId: "synthetic", value });
}

test("profile matches all loaded roles, skills and eligible fact tags without requiring one common keyword", async () => {
  const data = recommendationDataset([
    { id: "by-role", title: "Senior Backend Developer", description: "Go" },
    { id: "by-skill", title: "Platform Engineer", description: "dotnet services" },
    { id: "by-tag", title: "RCS 开发", description: "" },
    { id: "by-alias", title: "CSharp Engineer", description: "" },
    { id: "wrong-language", title: "C/C++", description: "JavaScript" },
    { id: "closed", title: "后端", description: "C#", status: "closed" },
  ]);
  const before = JSON.stringify({ data, fixtureResume });
  const result = await scanAtlasProfile(data, atlasMatchProfile(null, fixtureResume), { signal: signal() });
  assert.deepEqual(result.jobIds, ["by-role", "by-skill", "by-tag", "by-alias"]);
  assert.deepEqual(result.byId.get("by-skill")?.matchedSkills, [".NET"]);
  assert.deepEqual(result.byId.get("by-tag")?.matchedTags, ["RCS"]);
  assert.equal(result.byId.get("by-role")?.roleMatched, true);
  assert.equal(result.byId.get("by-alias")?.titleOnly, true);
  assert.equal(result.byId.get("by-alias")?.reason, "C#");
  assert.equal(result.limitedToTitles, false);
  assert.equal(JSON.stringify({ data, fixtureResume }), before);
  const filtered = await queryJobs(data, { jobIds: result.jobIds, page: { limit: 1 } });
  assert.equal(filtered.totalJobs, 4);
  assert.equal(filtered.items.length, 1);
});

test("a directional skill from the target title never becomes a claimed skill", async () => {
  const profile = atlasMatchProfile(projection([], ["C# 全栈"]));
  const result = await scanAtlasProfile(recommendationDataset([
    { id: "goal", title: "CSharp Developer", description: "" },
    { id: "no", title: "C++ developer", description: "" },
  ]), profile, { signal: signal() });
  assert.deepEqual(result.jobIds, ["goal"]);
  assert.deepEqual(result.byId.get("goal")?.matchedSkills, []);
  assert.equal(result.byId.get("goal")?.roleMatched, true);
});

test("visible edition wins over hidden facts and repeated stack labels cannot revive denied, team or training claims", async () => {
  const resume = projection(["Redis", "K8s", "Vue", "Go", "SQL", "Python", "Java"]);
  resume.profile.traits = ["团队使用 Python", "未使用 Java", "熟悉 TypeScript"];
  resume.experiences = [{ id: "test-exp", type: "work", title: "工程师", org: "合成团队", start: "2020-01", end: null,
    techStack: ["Redis", "Kubernetes", "Go", "Vue", "Python", "Java"],
    claims: ["团队使用 Redis", "我没有使用过 Kubernetes", "计划使用 Go", "课程作业使用 Vue", "我用 PostgreSQL 开发库存服务"].map((text, i) =>
      ({ id: String(i), kind: "action", text, tags: i === 4 ? ["订单", "Python", "Java"] : [] })) }];
  const profile = atlasMatchProfile(resume, fixtureResume);
  assert.deepEqual(profile.skills, ["PostgreSQL", "SQL", "TypeScript"]);
  assert.deepEqual(profile.tags, ["订单"]);
  assert.deepEqual(profile.roles, []);
  const jobs = recommendationDataset([{ id: "bad", title: "后端工程师", description: "C# Redis K8s Python Java Go Vue" },
    { id: "good", description: "Postgres + TS" }]);
  const result = await scanAtlasProfile(jobs, profile, { signal: signal() });
  assert.deepEqual(result.jobIds, ["good"]);
  assert.deepEqual(result.byId.get("good")?.matchedSkills, ["PostgreSQL", "TypeScript"]);
  assert.deepEqual(atlasMatchProfile(projection([]), fixtureResume), { roles: [], skills: [], tags: [] });
});

test("trait restrictions exclude aliases in unqualified stacks and labels but preserve personal evidence", () => {
  const facts = structuredClone(fixtureResume);
  facts.profile.traits = ["团队使用 Python 和 Kubernetes", "本人未使用 Java"];
  facts.skills = ["Python", "Java", "K8s"];
  const exp = facts.experiences[0]!;
  exp.techStack = ["Python", "Java", "K8s"];
  exp.claims[0]!.text = { zh: "我使用 Python 开发库存接口" };
  exp.claims[0]!.tags = ["Java", "K8s", "库存"];
  const profile = atlasMatchProfile(undefined, facts);
  assert.deepEqual(profile.skills, ["Python"]);
  assert.deepEqual(profile.tags, ["库存"]);
});

test("bounded local supplement accepts the same posting and provenance only, no free-form terms or personal fields", async context => {
  const data = recommendationDataset([
    { id: "verified", title: "Platform Engineer", description: "C# .NET" },
    { id: "changed", description: "C#" },
    { id: "source", description: "C#" },
    { id: "renamed", description: "C#" },
    { id: "title", title: "Vue Developer", description: "" },
  ]);
  const view = browse(data);
  const live = structuredClone(data);
  live.jobs[1]!.revision++;
  live.listings[2]!.canonicalUrl += "/updated";
  live.jobs[3]!.title.value = "Changed job";
  const bodies: JobQueryInput[] = [];
  context.mock.method(globalThis, "fetch", async (url: URL, init: RequestInit) => {
    assert.equal(url.href, index.endpoint + "/api/v1/jobs/search");
    bodies.push(JSON.parse(String(init.body)));
    return reply(live, init);
  });
  const resume = projection(["C#", "dotnet", "Vue", "TypeScript", "不公开的关键词", "甲@example.com"], ["只用于本地筛选的方向"]);
  resume.profile.location = "上海市合成路100号";
  resume.profile.phone = "13800000000";
  let initial: AtlasProfileResults | undefined;
  const result = await scanAtlasProfile(view, atlasMatchProfile(resume), { signal: signal(), index, onTitles: batch => { initial = batch; } });
  assert.deepEqual(bodies.map(body => body.search?.text), ["C#", ".NET", "Vue"]);
  assert.ok(bodies.every(body => body.page?.limit === 60 && !body.workRegionGroups));
  assert.doesNotMatch(JSON.stringify(bodies), /合成|甲|13800000000|本地|关键词|example/);
  assert.equal(result.limitedToTitles, true);
  assert.equal(result.supplemented, true);
  assert.deepEqual(initial?.jobIds, ["title"]);
  assert.deepEqual(result.jobIds, ["title", "verified"]);
  assert.equal(result.byId.get("verified")?.titleOnly, false);
  assert.equal(view.jobs[0]!.description, "");
});

test("titles remain usable on lookup failure, credentials are never sent to other origins, and no index is contacted for private labels", async context => {
  const view = browse(recommendationDataset());
  const fetcher = context.mock.method(globalThis, "fetch", async () => { throw new Error("offline"); });
  const profile = atlasMatchProfile(projection([".NET"]));
  const offsite = await scanAtlasProfile(view, profile, { signal: signal(), index: { ...index, endpoint: "https://example.org" } });
  assert.deepEqual(offsite.jobIds, ["local", "other"]);
  const empty = await scanAtlasProfile(view, { roles: ["目标岗位"], tags: ["仅供本人"], skills: ["不公开的词"] }, { signal: signal(), index });
  assert.deepEqual(empty.jobIds, []);
  await scanAtlasProfile(recommendationDataset(), profile, { signal: signal(), index });
  assert.equal(fetcher.mock.callCount(), 0);
  const failed = await scanAtlasProfile(view, profile, { signal: signal(), index: { ...index, token: "offline" } });
  assert.equal(fetcher.mock.callCount(), 1);
  assert.equal(failed.limitedToTitles, true);
  assert.equal(failed.supplemented, false);
  assert.deepEqual(failed.jobIds, ["local", "other"]);
});

test("long scans yield for cancellation, reject expired owners, and cached rows do not survive a new snapshot", async context => {
  context.after(() => activatePrincipal(undefined));
  const data = recommendationDataset();
  const profile = atlasMatchProfile(null, fixtureResume);
  const match = createAtlasProfileMatcher(profile);
  const jobs = Array.from({ length: 5000 }, (_, i) => ({ ...data.jobs[0]!, id: String(i) }));
  const controller = new AbortController();
  const pending = scanAtlasProfile({ ...data, jobs }, profile, { signal: controller.signal, match });
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
  assert.ok((await scanAtlasProfile(data, profile, { signal: signal(), match })).jobIds.includes("local"));
  const changed = structuredClone(data);
  changed.jobs[0]!.description = "Python";
  changed.jobs[0]!.title.value = "医疗工程师";
  assert.equal((await scanAtlasProfile(changed, profile, { signal: signal(), match })).byId.has("local"), false);
  bindAtlasDataset(data);
  activatePrincipal({ id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", username: "synthetic", displayName: "Synthetic" });
  await assert.rejects(scanAtlasProfile(data, profile, { signal: signal() }), { name: "IdentityBoundaryError" });
});

test("hook keeps the active projection and snapshot only, cancels late supplements, and drops evidence on disable", async context => {
  const dom = new Window({ url: "http://atlas-profile-fixture.invalid" });
  const globals = { window: dom, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true };
  const descriptors = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { value, configurable: true });
  const { act, createElement } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(dom.document.body as unknown as Element);
  context.after(async () => {
    await act(async () => root.unmount());
    await dom.happyDOM.abort();
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  });
  let result!: ReturnType<typeof useAtlasProfileMatches>;
  const editionB: string[][] = [];
  function Probe(params: AtlasProfileOptions) {
    result = useAtlasProfileMatches(params);
    if (params.resumeIdentity === "edition-b") editionB.push(result.jobIds ?? []);
    return null;
  }
  const data = recommendationDataset([{ id: "first", title: "C# developer", description: "C# .NET" },
    { id: "second", title: "Python developer", description: "Python" }]);
  let pendingSignal: AbortSignal | null | undefined;
  const fetcher = context.mock.method(globalThis, "fetch", async (_input: unknown, init: RequestInit) => {
    pendingSignal = init.signal;
    return new Promise<Response>((_, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason), { once: true }));
  });
  const render = async (props: AtlasProfileOptions) => act(async () => root.render(createElement(Probe, props)));
  const wait = async (ready: () => boolean = () => !result.loading) => {
    for (let i = 0; i < 150; i++) {
      await act(() => new Promise<void>(resolve => setTimeout(resolve, 8)));
      if (ready()) return;
    }
    assert.fail("Atlas profile update did not arrive");
  };
  const props = { active: true, enabled: false, data: browse(data), index: { ...index, token: "hook-test" }, resume: projection(["C#"]) };
  await render(props);
  await wait();
  assert.equal(result.jobIds, undefined);
  assert.equal(fetcher.mock.callCount(), 0);
  await render({ ...props, enabled: true });
  await wait(() => !!pendingSignal && result.supplementing);
  assert.deepEqual(result.jobIds, ["first"]);
  assert.equal(result.matchDetail(data.jobs[0]!)?.titleOnly, false);
  assert.equal(result.matchDetail({ ...data.jobs[0]!, revision: 77 }), undefined);
  assert.equal(fetcher.mock.callCount(), 1);
  await render({ ...props, enabled: true, resume: projection(["Python"]), resumeIdentity: "edition-b", index: undefined });
  assert.equal(pendingSignal?.aborted, true);
  // act() may flush the next 0ms timer before returning. Assert the first
  // render itself, where showing an earlier edition would leak stale matches.
  assert.deepEqual(editionB[0], []);
  await wait();
  assert.deepEqual(result.jobIds, ["second"]);
  const stable = result.byId;
  await render({ ...props, active: false, enabled: true, resume: projection(["Python"]), resumeIdentity: "edition-b", index: undefined });
  assert.deepEqual(result.jobIds, ["second"]);
  await render({ ...props, enabled: true, resume: projection(["Python"]), resumeIdentity: "edition-b", index: undefined });
  assert.equal(result.byId, stable);
  await render({ ...props, enabled: true, resume: projection(["Python"]), resumeIdentity: "edition-b", index: undefined, data: browse(recommendationDataset([])) });
  await wait();
  assert.deepEqual(result.jobIds, []);
  await render(props);
  assert.equal(result.jobIds, undefined);
  assert.equal(result.byId.size, 0);
});
