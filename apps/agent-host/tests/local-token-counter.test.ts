import assert from "node:assert/strict";
import { createServer } from "node:http";
import test, { type TestContext } from "node:test";
import { resolveLocalTokenCounter } from "../src/tasks/local-token-counter.js";

const vocabulary = {
  "tokenizer.ggml.model": "gemma4",
  "tokenizer.ggml.add_space_prefix": false,
  "tokenizer.ggml.tokens": ["▁", "a", "b", "c", "ab", "bc", "abc", "aa", "aaa", "简", "历", "简历", "▁简历", "📌"],
  "tokenizer.ggml.merges": ["b c", "a b", "ab c", "a a", "aa a", "简 历", "▁ 简历"],
};

async function metadataServer(t: TestContext) {
  const state = {
    digest: "a".repeat(64), remote: false, show: { model_info: vocabulary } as unknown,
    requests: [] as string[], bodies: [] as unknown[],
  };
  const server = createServer(async (req, res) => {
    state.requests.push(req.url!);
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/api/tags") {
      res.end(JSON.stringify({ models: [{
        name: "test:latest", digest: state.digest, details: { family: "gemma4", format: "gguf" },
        ...(state.remote ? { remote_model: "remote" } : {}),
      }] }));
      return;
    }
    if (req.url === "/api/show" && req.method === "POST") {
      let body = "";
      for await (const chunk of req) body += chunk;
      state.bodies.push(JSON.parse(body));
      res.end(JSON.stringify(state.show));
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const origin = "http://127.0.0.1:" + address.port;
  return { state, resolve: (model = "test", signal = t.signal) => resolveLocalTokenCounter(origin, model, signal) };
}

test("local Gemma counts ordered BPE merges, escaped spaces, Unicode and byte fallbacks without sending text", async t => {
  const { state, resolve } = await metadataServer(t);
  const count = await resolve();
  assert.ok(count);
  assert.equal(count(""), 0);
  assert.equal(count("abc"), 2, "b c outranks a b even though ab c is also a valid pair");
  assert.equal(count("aaa"), 1, "equal ranks select the leftmost pair first");
  assert.equal(count(" 简历📌"), 2);
  assert.equal(count("简历🔒"), 5, "unlisted emoji falls back to four UTF-8 bytes");
  assert.equal(count(" 简历".repeat(4096)), 4096);
  assert.deepEqual(state.requests, ["/api/tags", "/api/show"]);
  assert.deepEqual(state.bodies, [{ model: "test:latest", verbose: true }]);
});

test("local tokenizer caches by current model digest and invalidates when the alias changes", async t => {
  const { state, resolve } = await metadataServer(t);
  const first = await resolve();
  assert.ok(first);
  assert.equal(await resolve("test:latest"), first);
  assert.equal(state.bodies.length, 1);
  state.digest = "b".repeat(64);
  state.show = { model_info: { ...vocabulary, "tokenizer.ggml.merges": ["a b", "ab c"] } };
  const replacement = await resolve();
  assert.ok(replacement);
  assert.equal(replacement("abc"), 1);
  assert.equal(first("abc"), 2);
  assert.equal(state.bodies.length, 2);
  state.remote = true;
  assert.equal(await resolve(), undefined);
  assert.equal(state.bodies.length, 2);
});

test("unknown, remote and malformed vocabularies fall back safely, cancellation still propagates", async t => {
  const { state, resolve } = await metadataServer(t);
  assert.equal(await resolveLocalTokenCounter("https://example.invalid", "test", t.signal), undefined);
  assert.equal(await resolve("absent"), undefined);
  assert.equal(state.bodies.length, 0);
  state.show = { remote_host: "remote", model_info: vocabulary };
  assert.equal(await resolve(), undefined);
  state.show = { model_info: { ...vocabulary, "tokenizer.ggml.merges": ["invalid"] } };
  assert.equal(await resolve(), undefined);
  state.show = { model_info: { ...vocabulary, "tokenizer.ggml.model": "other" } };
  assert.equal(await resolve(), undefined);
  state.show = { model_info: { ...vocabulary, "tokenizer.ggml.add_space_prefix": true } };
  assert.equal(await resolve(), undefined);
  state.show = { model_info: vocabulary };
  assert.ok(await resolve());
  await assert.rejects(resolve("test", AbortSignal.abort()), { name: "AbortError" });
});
