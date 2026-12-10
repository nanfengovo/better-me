import { Worker } from "node:worker_threads";
import { LIMITS } from "./sandbox.js";

export const CODE_MODE_MAX_CALLS = 8;
const WALL_MS = 25_000;

// QuickJS only sees opaque, one-use aliases. It cannot create new grants,
// alter approved arguments, or receive the connection's credentials.
const workerSource = `
const { parentPort, workerData: d } = require("node:worker_threads");
(async () => {
  const { getQuickJS } = await import(d.engine);
  const rt = (await getQuickJS()).newRuntime();
  const vm = rt.newContext();
  rt.setMemoryLimit(d.limits.heapBytes);
  rt.setMaxStackSize(d.limits.stackBytes);
  let cpuLeft = d.limits.executionMs, started = 0, nextId = 0;
  rt.setInterruptHandler(() => performance.now() - started >= cpuLeft);
  const pending = new Map();
  const install = vm.newFunction("__request", alias => {
    if (vm.typeof(alias) !== "string" || nextId >= d.maxCalls) throw Error("code_mode_call_limit");
    const key = vm.getString(alias);
    if (!/^step_[1-8]$/.test(key)) throw Error("code_mode_invalid_alias");
    const promise = vm.newPromise();
    const id = ++nextId;
    pending.set(id, promise);
    parentPort.postMessage({ type: "call", id, key });
    return promise.handle;
  });
  install.consume(handle => vm.setProp(vm.global, "__request", handle));
  let root;
  const clean = () => {
    parentPort.removeAllListeners("message");
    for (const promise of pending.values()) promise.dispose();
    root?.dispose();
    vm.dispose();
    rt.dispose();
  };
  const measure = fn => {
    started = performance.now();
    try { return fn(); } finally { cpuLeft -= performance.now() - started; }
  };
  let finished = false;
  const report = body => {
    if (finished) return;
    finished = true;
    parentPort.postMessage(body);
    clean();
  };
  const pump = () => {
    const jobs = measure(() => rt.executePendingJobs());
    if (jobs.error) {
      jobs.error.dispose();
      throw Error("code_mode_execution_failed");
    }
    const state = vm.getPromiseState(root);
    if (state.type === "pending") {
      if (!pending.size) throw Error("code_mode_unsettled");
      return;
    }
    if (state.type === "rejected") {
      state.error.dispose();
      throw Error("code_mode_execution_failed");
    }
    let output;
    try {
      if (vm.typeof(state.value) !== "string") throw Error("code_mode_non_json_output");
      output = vm.getString(state.value);
    } finally { if (!state.notAPromise) state.value.dispose(); }
    if (Buffer.byteLength(output) > d.limits.outputBytes) throw Error("code_mode_output_limit");
    report({ type: "result", output });
  };
  const fail = error => report({ type: "error", code: error.message });
  try {
    const program = '"use strict";(async()=>{' +
      'const _call=__request,_parse=JSON.parse,_stringify=JSON.stringify,_freeze=Object.freeze; delete globalThis.__request;' +
      'const sdk=_freeze({call:async alias=>_parse(await _call(alias))});' +
      'const invoke=eval("("+ ' + JSON.stringify(d.source) + '+ String.fromCharCode(10)+")");' +
      'if(typeof invoke!=="function") throw Error("code_mode_invalid_function");' +
      'return _stringify(await invoke(sdk));})()';
    const running = measure(() => vm.evalCode(program, "code-mode.js"));
    if (running.error) {
      running.error.dispose();
      throw Error("code_mode_execution_failed");
    }
    root = running.value;
    parentPort.on("message", ({ id, output }) => {
      try {
        const promise = pending.get(id);
        if (!promise) return;
        pending.delete(id);
        vm.newString(output).consume(handle => promise.resolve(handle));
        promise.dispose();
        pump();
      } catch (error) { fail(error); }
    });
    pump();
  } catch (error) { fail(error); }
})().catch(() => parentPort.postMessage({ type: "error", code: "code_mode_worker_failed" }));
`;

const safeWorkerErrors = new Set([
  "code_mode_worker_failed", "code_mode_execution_failed", "code_mode_unsettled",
  "code_mode_non_json_output", "code_mode_output_limit",
]);

export async function executeScopedCodeMode(input: {
  source: string;
  aliases: readonly string[];
  dispatch(alias: string, signal: AbortSignal): Promise<unknown>;
  signal?: AbortSignal;
}): Promise<unknown> {
  if (Buffer.byteLength(input.source) > LIMITS.sourceBytes) throw Error("code_mode_source_limit");
  const unused = new Set(input.aliases);
  if (!unused.size || unused.size !== input.aliases.length || unused.size > CODE_MODE_MAX_CALLS ||
      [...unused].some(alias => !/^step_[1-8]$/.test(alias))) throw Error("code_mode_invalid_grants");
  input.signal?.throwIfAborted();

  return new Promise((resolve, reject) => {
    const running = new AbortController();
    const worker = new Worker(workerSource, { eval: true, env: {}, execArgv: [],
      resourceLimits: { maxOldGenerationSizeMb: 64, maxYoungGenerationSizeMb: 16, stackSizeMb: 2 },
      workerData: { engine: import.meta.resolve("quickjs-emscripten"), limits: LIMITS, source: input.source, maxCalls: CODE_MODE_MAX_CALLS } });
    let settled = false;
    let receipts = 0;
    let returnedBytes = 0;
    const finish = (error?: Error, output?: unknown) => {
      if (settled) return;
      settled = true;
      running.abort();
      clearTimeout(timer);
      input.signal?.removeEventListener("abort", cancel);
      void worker.terminate().then(() => error ? reject(error) : resolve(output), reject);
    };
    const cancel = () => finish(Error("code_mode_cancelled"));
    const timer = setTimeout(() => finish(Error("code_mode_deadline")), WALL_MS);
    input.signal?.addEventListener("abort", cancel, { once: true });
    if (input.signal?.aborted) cancel();

    worker.once("error", () => finish(Error("code_mode_worker_failed")));
    worker.once("exit", () => finish(Error("code_mode_worker_exited")));
    worker.on("message", (message: { type: string; key: string; id: number; code: string; output: string }) => {
      if (settled) return;
      if (message.type === "error") {
        return finish(Error(safeWorkerErrors.has(message.code) ? message.code : "code_mode_execution_failed"));
      }
      if (message.type === "result") {
        if (receipts) return finish(Error("code_mode_pending_calls"));
        try { return finish(undefined, JSON.parse(message.output)); }
        catch { return finish(Error("code_mode_non_json_output")); }
      }
      if (message.type !== "call" || !unused.delete(message.key)) return finish(Error("code_mode_grant_used_or_missing"));
      receipts++;
      const reply = (value: unknown) => {
        if (settled) return;
        try {
          const output = JSON.stringify(value);
          returnedBytes += Buffer.byteLength(output);
          if (returnedBytes > LIMITS.inputBytes) return finish(Error("code_mode_input_limit"));
          receipts--;
          worker.postMessage({ id: message.id, output });
        } catch { finish(Error("code_mode_invalid_tool_result")); }
      };
      void Promise.resolve().then(() => {
        running.signal.throwIfAborted();
        return input.dispatch(message.key, running.signal);
      }).then(data => reply({ ok: true, data }), () => reply({
        ok: false, error_type: "APPROVED_TOOL_FAILED",
        reason: "The approved operation did not complete successfully.",
        recovery_hint: "Use its saved receipt to check the outcome before receiving fresh consent.",
      }));
    });
  });
}
