/**
 * Manual acceptance for explicitly approved, already installed local models.
 * Run with tsx and --consent --allow name:tag@sha256hex [--allow ...]
 * [--executor os-agent --executor codex ...] --instructions ... --prompt ...
 * --out <new-directory>. Only pass synthetic, source-free inputs. --dry-run
 * validates the command without discovery, disk output or Ollama access.
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { RuntimeRegistry, BUILTIN_RUNTIME_DEFINITIONS } from "../src/runtime/registry.js";
import { NativeLocalTools } from "../src/native-tools/native-local-tools.js";
import { IsolatedNativeProcess, NativeToolError } from "../src/native-tools/process.js";
import type { LocalExecutionProtocol } from "../src/native-tools/local-ollama-relay.js";

const known: LocalExecutionProtocol[] = ["os-agent","codex","claude-code","opencode","gemini-cli"];
const report = (value: object) => process.stdout.write(JSON.stringify(value)+"\n");
const code = (error: unknown) => error instanceof NativeToolError && /^[a-z_]{1,96}$/.test(error.code)
  ? error.code : "native_local_acceptance_failed";
function requireInput(ok: unknown, reason = "invalid_arguments"): asserts ok {
  if (!ok) throw new NativeToolError(reason);
}

async function main() {
  const {values} = parseArgs({ options: {
    consent:{type:"boolean"}, "dry-run":{type:"boolean"}, out:{type:"string"},
    allow:{type:"string",multiple:true},executor:{type:"string",multiple:true},
    instructions:{type:"string"},prompt:{type:"string"},
  }});
  requireInput(values.consent || values["dry-run"],"explicit_consent_required");
  const executors: string[] = values.executor ?? known;
  requireInput(executors.every(id => known.some(allowed => allowed===id)) &&
    new Set(executors).size===executors.length, "invalid_executor");
  const pins = (values.allow??[]).map(pair => {
    const [model,digest] = pair.split("@");
    requireInput(pair.split("@").length===2 && model && /^[A-Za-z0-9_.:/-]{1,120}$/.test(model) &&
      model.includes(":") && !model.includes("..") && !model.startsWith("/") && !model.endsWith(":") &&
      !/(?:-cloud|:cloud)(?:$|[:/])/i.test(model) && digest && /^[a-f0-9]{64}$/i.test(digest),"invalid_model_pin");
    return {model,digest};
  });
  requireInput(pins.length && new Set(pins.map(pin=>pin.model)).size===pins.length,"explicit_unique_pins_required");
  const out = values.out;
  requireInput(values.instructions?.trim() && values.prompt?.trim() && out && out.trim());
  const prompt = [values.instructions,values.prompt].join("\n\n");
  requireInput(Buffer.byteLength(prompt)<=48*1024,"native_local_prompt_limit");
  if (values["dry-run"]) {
    report({dryRun:true,models:pins.length,executors,promptBytes:Buffer.byteLength(prompt)});
    return;
  }
  requireInput(process.platform==="darwin","sandbox_unavailable");
  // No overwrites or shared output. Only the checked terminal reply goes to
  // this private file. No raw CLI events, partial answers or prompts.
  await fs.mkdir(out,{mode:0o700});
  const log = await fs.open(path.join(out,"runs.jsonl"),"wx",0o600);
  async function record(summary: object, text?: string) {
    await log.appendFile(JSON.stringify({...summary,text})+"\n");
    report(summary);
  }
  const controller = new AbortController();
  const cancel = () => controller.abort();
  const lease = {session:randomUUID(),valid:async()=>!controller.signal.aborted};
  const registry = new RuntimeRegistry({definitions:BUILTIN_RUNTIME_DEFINITIONS.filter(d=>executors.includes(d.id))});
  const runner = new IsolatedNativeProcess({connectProvider:async()=>{throw new NativeToolError("network_proxy_blocked");}});
  const service = new NativeLocalTools({ownerId:randomUUID(),registry,enabled:true,runner});
  process.on("SIGTERM",cancel);
  process.on("SIGINT",cancel);
  try {
    await registry.discoverExecutables();
    // The main daemon is only queried for its installed catalog. Never
    // infer, load, pull, unload or restart a model on port 11434.
    const catalog = await service.status(lease);
    requireInput(catalog.available && pins.every(pin=>catalog.models.some(item=>
      item.model===pin.model && item.digest===pin.digest)), "native_local_model_changed");
    for (const pin of pins) {
      controller.signal.throwIfAborted();
      // Only a free 11435 is admitted. The production daemon manager
      // verifies its own PID, cloud-disabled environment and exact model.
      const active = await service.start({model:pin.model,expectedDigest:pin.digest,consent:true},lease);
      try {
        for (const executorId of executors as LocalExecutionProtocol[]) {
          controller.signal.throwIfAborted();
          const started = performance.now();
          const elapsed = () => Math.round(performance.now()-started);
          let firstPreviewMs: number|null = null, previewCount = 0;
          try {
            const result = await service.dispatch({kind:"native-local",model:pin.model,executorId,leaseId:active.id},
              lease,prompt,controller.signal,delta=>{
                if (delta) { firstPreviewMs ??= elapsed(); previewCount++; }
              });
            const {adapter,timing,model,digest,providerModelVerified} = result.relayReceipt;
            requireInput(providerModelVerified && model===pin.model && digest===pin.digest,"native_local_relay_unverified");
            const {timeline,finishReason} = result;
            const preterminal = timeline?.firstHostReplyReleaseMs!=null && timeline.terminalFrameMs!=null &&
              timeline.firstHostReplyReleaseMs < timeline.terminalFrameMs;
            await record({...pin,executorId,ok:true,finishReason,timeline,firstPreviewMs,elapsedMs:elapsed(),
              previewCount,preterminal,verified:true,adapter,timing},result.text);
          } catch (error) {
            process.exitCode=1;
            await record({...pin,executorId,ok:false,code:code(error),firstPreviewMs,previewCount,elapsedMs:elapsed()});
          }
        }
      } finally {
        await service.invalidateSession(lease.session);
      }
    }
  } finally {
    try { await service.close(); }
    finally {
      process.off("SIGTERM",cancel);
      process.off("SIGINT",cancel);
      await log.close();
    }
  }
}

if (process.argv.length>2) {
  void main().catch(error => {process.exitCode=1;report({ok:false,code:code(error)});});
} else report({skipped:true,reason:"explicit_consent_required"});
