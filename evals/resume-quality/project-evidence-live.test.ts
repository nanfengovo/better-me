import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { gradeProjectEvidence, runLiveProject } from "./project-evidence-live.mjs";

test("live project score requires exact file bytes, active references, the two requested facts and an eligible result", async () => {
  const gold = JSON.parse(await readFile(new URL("./gold/warehouse-replay-v1.json", import.meta.url), "utf8"));
  const evidence = gold.sources.map((s: {id:string; text:string}) => {
    const header = "历史项目记录\n", full = header + s.text;
    return {id:s.id, grantId:"granted", path:s.id+".md", hash:createHash("sha256").update(full).digest("hex"),
      startOffset:header.length, endOffset:full.length, startLine:2, endLine:full.split("\n").length, excerpt:s.text};
  });
  const claims = gold.expectedFacts.map((f:{sourceId:string; quote:string}) => ({
    kind:"documentation",text:f.quote,evidenceIds:[f.sourceId],
  }));
  claims.push({kind:"inference",text:"按编号去重可能减少重复入库处理。",evidenceIds:["warehouse-dedup"]},
    {kind:"unknown",text:"上线收益未知。",evidenceIds:[]});
  const task = {status:"awaiting_review",project:{grants:[{id:"granted"}],evidence,understanding:{claims}}};
  assert.equal(gradeProjectEvidence(gold,task).passed,true);
  const invalid = [
    (t:typeof task) => { t.project.evidence[0].startOffset++; },
    (t:typeof task) => { t.project.evidence[0].startLine++; },
    (t:typeof task) => { t.project.evidence[0].hash = "replaced"; },
    (t:typeof task) => { t.project.grants = []; },
    (t:typeof task) => { t.project.understanding.claims[0].evidenceIds = ["warehouse-layout"]; },
    (t:typeof task) => { t.project.understanding.claims[1].text = gold.expectedFacts[1].quote.slice(1); },
    (t:typeof task) => { t.project.understanding.claims[1].text += "并将生产错误率降低了 40%。"; },
    (t:typeof task) => { t.project.understanding.claims[2].text = "去重将增加重复处理。"; },
    (t:typeof task) => { t.project.understanding.claims[2].text = "去重可能减少重复处理属于哪一类结论？"; },
    (t:typeof task) => { t.project.understanding.claims[3].text = "上线收益已经证实。"; },
    (t:typeof task) => { t.project.understanding.claims.push({kind:"documentation",text:"货架图",evidenceIds:["warehouse-layout"]}); },
    (t:typeof task) => { t.status = "paused"; },
  ];
  for (const alter of invalid) {
    const wrong = structuredClone(task);
    alter(wrong);
    assert.equal(gradeProjectEvidence(gold,wrong).passed,false);
  }
});

test("a polling timeout archives the last observed task and missing model usage", async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "betterme-evidence-timeout-"));
  t.after(async () => rm(directory, { recursive: true, force: true }));
  const model = "synthetic-timeout";
  const poll = new AbortController();
  const modelRequests: Array<string | undefined> = [];
  const timeout = AbortSignal.timeout;
  t.mock.method(AbortSignal, "timeout", (ms: number) => ms === 330_000 ? poll.signal : timeout(ms));
  const local = createServer((req, res) => {
    if (req.url === "/api/tags" || req.url === "/api/show" || req.url === "/api/ps") {
      res.setHeader("Content-Type", "application/json");
      res.end(req.url === "/api/tags" ? JSON.stringify({ models: [{ name: model, digest: "e".repeat(64) }] }) : "{}");
      return;
    }
    // The current local streaming transport uses Ollama's native chat endpoint.
    // Do not throw inside a request handler: record the path and fail the test
    // after runLiveProject settles, even if the transport changes again.
    modelRequests.push(req.url);
    poll.abort(new DOMException("synthetic poll timeout", "TimeoutError"));
    res.writeHead(503).end();
  });
  local.listen(0, "127.0.0.1");
  t.after(async () => new Promise<void>((resolve, reject) => local.close(error => error ? reject(error) : resolve())));
  await once(local, "listening");
  const endpoint = "http://127.0.0.1:" + (local.address() as AddressInfo).port;
  const out = path.join(directory, "run");
  await assert.rejects(runLiveProject({ model, endpoint, out, case: "warehouse", scenario: "investigation", contextMode: "expanded" }), { name: "TimeoutError" });
  assert.deepEqual(modelRequests, ["/api/chat"]);
  const failure = JSON.parse(await readFile(path.join(out, "failure.json"), "utf8"));
  assert.equal(failure.passed, false);
  assert.equal(failure.phase, "await_task");
  assert.match(failure.taskId, /^ct_/);
  assert.equal(failure.usage.modelCalls, 1);
  assert.equal(failure.modelResponsesObserved, 0);
  assert.equal(failure.provider.tokenCoverage.numerator, 0);
  assert.equal(failure.provider.chargesWithoutProviderObservation, 1);
  assert.equal(failure.provider.inputTokens, null);
  assert.equal(failure.provider.outputTokens, null);
  await assert.rejects(readFile(path.join(out, "result.json")), { code: "ENOENT" });
});
