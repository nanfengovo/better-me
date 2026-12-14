import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { model, withVerifiedLocal } from "./local-eval-daemon.mjs";
import { runInvestigationMatrix } from "../../../apps/agent-host/src/evals/investigation-matrix.ts";

const args = process.argv.slice(2);
const live = args.length === 2 && args.includes("--live-local") && args.includes("--accept-costs");
assert.ok(args.length === 0 || live, "Use no arguments for offline checks or --live-local --accept-costs");
const limits = { maxCalls: 10, timeoutMs: 600_000 };
if (!live) {
  // No daemon startup, model discovery, HTTP, personal settings, or real providers in dry mode.
  const network = globalThis.fetch;
  let attempts = 0;
  globalThis.fetch = async () => { attempts++; throw Error("offline_only"); };
  try {
    const report = await runInvestigationMatrix({ ...limits, targets: [{ kind: "replay" }] });
    assert.equal(report.results[0].quality, 100);
    assert.equal(report.decision.selectedTargetId, null);
    assert.equal(report.budget.calls, 10);
    assert.equal(attempts, 0);
    console.log(JSON.stringify({ mode: "offline_preflight", model, benchmark: report.benchmark, attempts, ...limits }));
  } finally {
    globalThis.fetch = network;
  }
} else {
  process.umask(0o077);
  const sandbox = await mkdtemp(join(tmpdir(), "investigation-local-"));
  try {
    const result = await withVerifiedLocal(sandbox, true, async ({ origin, proof, verifyLocalOllama, http, verifications }) => {
      assert.equal(new URL(origin).hostname, "127.0.0.1");
      const cancel = new AbortController();
      const target = { kind: "api", provider: "ollama", model, baseUrl: origin + "/v1", temperature: 0 };
      const report = await runInvestigationMatrix({
        ...limits, targets: [target], consentToSend: true, consentToCost: true,
      }, {
        async apiInvoke({ target: current, systemPrompt, userPrompt, signal }) {
          try {
            assert.deepEqual(current, target);
            signal.throwIfAborted();
            await verifyLocalOllama({ origin, model, signal });
            const res = await fetch(origin + "/api/chat", {
              method: "POST", redirect: "error", signal, headers: { "content-type": "application/json" },
              body: JSON.stringify({
                model, stream: false, think: false, format: "json", truncate: false, shift: false,
                messages: [{ role: "system", content: systemPrompt }, { role: "user", content: userPrompt }],
                options: { temperature: 0, num_ctx: 4096, num_predict: 384 },
              }),
            });
            assert.ok(res.ok);
            const data = await res.json();
            assert.equal(data.model, model);
            assert.equal(data.done, true);
            assert.equal(typeof data.message?.content, "string");
            const usage = Number.isInteger(data.prompt_eval_count) && Number.isInteger(data.eval_count)
              ? { inputTokens: data.prompt_eval_count, outputTokens: data.eval_count } : undefined;
            return { text: data.message.content, usage, finishReason: data.done_reason };
          } catch {
            cancel.abort();
            throw Error("local_verification_or_inference_failed");
          }
        },
      }, cancel.signal);
      assert.ok(http.length <= limits.maxCalls);
      return {
        mode: "local_json_only",
        verifiedLocal: proof.verifiedLocal,
        digest: proof.digest,
        cloudDisabledSource: proof.cloudDisabledSource,
        verifications: verifications(),
        requests: http.map(({ status, window, reply, format, think }) => ({ status, window, reply, format, think })),
        report,
      };
    });
    const lab = resolve(import.meta.dirname, "../../../output/investigation-v2-evals");
    await mkdir(lab, { recursive: true });
    const dir = await mkdtemp(join(lab, "matrix-"));
    await writeFile(join(dir, "report.json"), JSON.stringify(result, null, 2) + "\n", { flag: "wx" });
    const { rows, quality, reasons } = result.report.results[0];
    console.log(JSON.stringify({
      dir, quality, reasons, requests: result.requests.length, budget: result.report.budget,
      rows: rows.map(({ variant, arm, answer, grade, error }) => ({ variant, arm, answer, grade, error })),
    }, null, 2));
    if (result.report.budget.stopped || rows.some(row => row.error)) process.exitCode = 1;
  } finally {
    await rm(sandbox, { recursive: true, force: true });
  }
}
