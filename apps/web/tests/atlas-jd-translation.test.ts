import { strict as assert } from "node:assert";
import { test, type TestContext } from "node:test";
import { activatePrincipal } from "../src/lib/identity";
import { needsAtlasJdTranslation, translateAtlasJd } from "../src/components/atlas/jd-translation";
import {
  readCachedJdTranslationSync,
  resetJdTranslationCacheMemoryForTests,
  writeCachedJdTranslation,
} from "../src/components/atlas/jd-translation-cache";
import { validateTranslatedSegment } from "../src/components/atlas/jd-translation-validator";

const input = { title: "Operator 2, Manufacturing", description: "保持原文 ECS、SPC\r\n\r\n   Apply at hello@example.org by 2026.  " };
const model = { model: "gemma:synthetic", digest: "a".repeat(64) };

function setup(t: TestContext, translator?: unknown) {
  activatePrincipal({ id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", username: "test", displayName: "Synthetic" });
  const previous = Object.getOwnPropertyDescriptor(globalThis, "Translator");
  Object.defineProperty(globalThis, "Translator", { value: translator, configurable: true });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "Translator", previous);
    else Reflect.deleteProperty(globalThis, "Translator");
    activatePrincipal(undefined);
  });
  return new AbortController();
}

test("mixed JD uses an already installed translator, keeping Chinese, whitespace, email and digits", async t => {
  const calls: string[] = [];
  let closed = false;
  const { signal } = setup(t, {
    availability: async () => "available",
    create: async () => ({
      translate: async (text: string) => {
        calls.push(text);
        return text === input.title ? "制造操作员 2" : "请于 2026 年前联系 hello@example.org。";
      },
      destroy() { closed = true; },
    }),
  });
  const network = t.mock.method(globalThis, "fetch", async () => { throw new Error("unexpected request"); });
  assert.equal(needsAtlasJdTranslation("后端工程师 C#", "需熟悉 ECS、SPC\n有 3 年经验"), false);
  assert.equal(needsAtlasJdTranslation(input.title, input.description), true);
  const result = await translateAtlasJd({ ...input, signal });
  assert.deepEqual(result, { title: "制造操作员 2", description: "保持原文 ECS、SPC\r\n\r\n   请于 2026 年前联系 hello@example.org。  " });
  assert.deepEqual(calls, [input.title, "Apply at hello@example.org by 2026."]);
  assert.ok(closed);
  assert.equal(network.mock.callCount(), 0);
});

test("an unavailable language pack does not download, batches pin one local digest and never send config or private context", async t => {
  let downloads = 0;
  const { signal } = setup(t, { availability: async () => "downloadable", create() { downloads++; } });
  const calls: Record<string, unknown>[] = [];
  const progress: number[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(url, "http://127.0.0.1:5179/api/v1/agent/atlas/translate");
    assert.equal(init.redirect, "error");
    assert.equal(new Headers(init.headers).get("X-BetterMe-Owner"), "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
    const body = JSON.parse(String(init.body));
    calls.push(body);
    return Response.json({ ...model, segments: body.segments.map(() => "软件开发") });
  });
  const source = Array.from({ length: 40 }, () => "Software developer").join("\n");
  const result = await translateAtlasJd({
    title: "标题", description: source, signal, onProgress: done => progress.push(done),
    config: { provider: "custom", model: "remote-model", baseUrl: "https://untrusted.example", apiKey: "SECRET", temperature: 0 },
  });
  assert.equal(downloads, 0);
  assert.equal(result.description, source.replaceAll("Software developer", "软件开发"));
  assert.ok(calls.length > 1);
  assert.deepEqual(Object.keys(calls[0]!), ["segments"]);
  assert.ok(calls.slice(1).every(body => body.model === model.model && body.digest === model.digest));
  assert.doesNotMatch(JSON.stringify(calls), /SECRET|untrusted|remote-model|标题/);
  assert.equal(progress.at(-1), 40);
});

test("late translations, unmodified English, altered quantities and identity changes do not become Chinese output", async t => {
  const control = setup(t);
  let answer = input.title;
  let late = false;
  t.mock.method(globalThis, "fetch", async () => {
    if (late) activatePrincipal(undefined);
    return Response.json({ ...model, segments: [answer] });
  });
  const run = () => translateAtlasJd({ title: input.title, description: "", signal: control.signal });
  await assert.rejects(run(), /译/);
  answer = "制造操作员 3";
  await assert.rejects(run(), /译/);
  answer = "制造操作员 2";
  late = true;
  await assert.rejects(run());
  control.abort();
  await assert.rejects(run(), { name: "AbortError" });
});

test("Chinese labels, inline English responsibilities, technical abbreviations and URLs keep their original boundaries", async t => {
  const translated: string[] = [];
  const { signal } = setup(t, {
    availability: async () => "available",
    create: async () => ({
      translate: async (text: string) => {
        translated.push(text);
        return text.startsWith("Apply") ? "应聘请访问 https://example.org/post/42。" : "制造工程师 3";
      },
      destroy() {},
    }),
  });
  const source = "职责：Manufacturing Engineer 3，需掌握 ECS SPC FMS 技能。\nApply at https://example.org/post/42.";
  const result = await translateAtlasJd({ title: "工程师", description: source, signal });
  assert.deepEqual(translated, ["Manufacturing Engineer 3", "Apply at https://example.org/post/42."]);
  assert.equal(result.description, "职责：制造工程师 3，需掌握 ECS SPC FMS 技能。\n应聘请访问 https://example.org/post/42。");
});

test("cancel during a slow native operation discards the result immediately and destroys the translator", async t => {
  let closed = false;
  let started!: () => void;
  const initial = new Promise<void>(resolve => { started = resolve; });
  const control = setup(t, {
    availability: async () => "available",
    create: async () => ({
      translate: () => { started(); return new Promise<string>(() => {}); },
      destroy: () => { closed = true; },
    }),
  });
  const result = translateAtlasJd({ ...input, signal: control.signal });
  await initial;
  control.abort();
  await assert.rejects(Promise.race([result, new Promise((_, reject) => {
    setTimeout(() => reject(new Error("cancel was ignored")), 1000);
  })]), { name: "AbortError" });
  assert.ok(closed);
});

test("a changed contact and malformed translations are not shown, and an absent local model offers next steps", async t => {
  const { signal } = setup(t);
  let body = Response.json({ ...model, segments: ["请联系 wrong@example.org。"] });
  t.mock.method(globalThis, "fetch", async () => body);
  const run = () => translateAtlasJd({ title: "联系", description: "Contact us at real@example.org.", signal });
  await assert.rejects(run(), /译文/);
  body = Response.json({ ...model, segments: ["错误", "多余的项目"] });
  await assert.rejects(run(), /译文/);
  body = Response.json({ error: "never show this text" }, { status: 503 });
  await assert.rejects(run(), /启动 Ollama/);
});

test("Chinese text with product names does not trigger a translation or invalidate an English JD", async t => {
  const control = setup(t);
  const title = "Java 开发工程师";
  const chinese = "岗位要求：熟悉 Python、Go、TypeScript、Node.js 及 Docker，至少三年开发经验。";
  const requests: string[][] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    requests.push(body.segments);
    return Response.json({ ...model, segments: ["负责生产测试"] });
  });
  assert.equal(needsAtlasJdTranslation(title, chinese), false);
  const result = await translateAtlasJd({ title, description: chinese + "\nPerform production tests", signal: control.signal });
  assert.deepEqual(requests, [["Perform production tests"]]);
  assert.deepEqual(result, { title, description: chinese + "\n负责生产测试" });
});

test("an explicitly configured local Ollama model supplies only its tag", async t => {
  const { signal } = setup(t);
  const payloads: unknown[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    payloads.push(JSON.parse(String(init.body)));
    return Response.json({ ...model, segments: ["制造操作员 2"] });
  });
  await translateAtlasJd({
    title: input.title, description: "", signal,
    config: { provider: "ollama", model: model.model, apiKey: "SECRET", baseUrl: "http://127.0.0.1:11434", temperature: 0 },
  });
  assert.deepEqual(payloads, [{ segments: [input.title], model: model.model }]);
});

test("a trailing discipline precedes the role in a translated Chinese job title only", async t => {
  const { signal } = setup(t, {
    availability: async () => "available",
    create: async () => ({ translate: async () => "工程师 3，质量", destroy() {} })
  });
  const title = "Engineer 3, Quality";
  const result = await translateAtlasJd({ title, description: title, signal });
  assert.deepEqual(result, { title: "质量工程师 3", description: "工程师 3，质量" });
});

test("standalone technology lists do not prevent a mixed posting from being translated", async t => {
  const calls: string[] = [];
  const { signal } = setup(t, { availability: async () => "available", create: async () => ({
    translate: async (source: string) => { calls.push(source); return source === "Build software." ? "开发软件。" : source; },
    destroy() {}
  }) });
  const stack = "Python\nDocker\n- Kubernetes\nJavaScript / Node.js\nC++、SQL、Git";
  const result = await translateAtlasJd({ title: "开发工程师", description: "Build software.\n" + stack, signal });
  assert.equal(result.description, "开发软件。\n" + stack);
  assert.deepEqual(calls, ["Build software."]);
  assert.equal(needsAtlasJdTranslation("开发工程师", stack), false);
  await assert.rejects(translateAtlasJd({ title: "开发工程师", description: "Maintain networks.", signal }), /译文/);
});

test("post-translation validation gate blocks model control tokens, meta-chatter, framing leaks, loops, and truncation while allowing valid technical prose", () => {
  const src = "We maintain high-quality code through peer reviews and automated tests.";
  for (const bad of [
    "}<tool_call|># 翻译结果如下：{",
    "}<tool_call|># 最终输出：{",
    "<|im_end|>我们通过代码评审保持高质量代码。",
    "<think>思考过程</think>我们通过代码评审保持高质量代码。",
    "翻译结果如下：我们通过代码评审保持高质量代码。",
    "最终输出：我们通过代码评审保持高质量代码。",
    "{\"segments\": [\"我们通过代码评审保持高质量代码。\"]}",
    "作为AI语言模型，我无法翻译此内容。",
    "高质量代码高质量代码高质量代码高质量代码高质量代码",
    "代码。",
    "翻译：We maintain high-quality code through peer reviews and automated tests.",
  ]) {
    const res = validateTranslatedSegment(src, bad);
    assert.equal(res.ok, false, `expected validation gate to reject: ${bad}`);
  }

  // Legitimate technical JD prose mentioning JSON braces or AI systems passes cleanly.
  assert.equal(
    validateTranslatedSegment(
      "Build AI systems and RESTful JSON APIs such as {key: value} with Python and TypeScript.",
      "使用 Python 和 TypeScript 构建 AI 系统及 RESTful JSON API（例如 {key: value}）。",
    ).ok,
    true,
  );
});

test("frontend batch translation retries isolated corrupted trailing segments and cache refuses poisoned translations", async t => {
  const { signal } = setup(t);
  resetJdTranslationCacheMemoryForTests();
  const requests: string[][] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as { segments: string[] };
    requests.push(body.segments);
    if (body.segments.length === 2) {
      return Response.json({
        ...model,
        segments: ["负责低延迟系统研发。", "}<tool_call|># 最终输出：{"],
      });
    }
    return Response.json({
      ...model,
      segments: ["与全球跨职能团队紧密协作。"],
    });
  });

  const result = await translateAtlasJd({
    title: "全栈工程师",
    description: "Build low-latency systems.\nCollaborate closely with global cross-functional teams.",
    signal,
  });
  assert.equal(result.description, "负责低延迟系统研发。\n与全球跨职能团队紧密协作。");
  assert.equal(requests.length, 2, "corrupted trailing line triggers single-segment retry");
  assert.deepEqual(requests[1], ["Collaborate closely with global cross-functional teams."]);

  // Cache write gate refuses poisoned translations and never replays them.
  const lookup = {
    jobId: "job-poison-check",
    snapshotId: "snap-1",
    title: "Full Stack Developer",
    description: "Build low-latency systems.",
  };
  writeCachedJdTranslation(lookup, {
    title: "全栈开发人员",
    description: "负责低延迟系统研发。\n}<tool_call|># 翻译结果如下：{",
  });
  assert.equal(readCachedJdTranslationSync(lookup), undefined);
});
