import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { mkdir, readFile, writeFile, symlink, stat, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

export const model = "gemma4:e2b-it-qat";
const local = "127.0.0.1";
const manifest = "manifests/registry.ollama.ai/library/gemma4/e2b-it-qat";
const timeout = async (t) => delay(t, null, {ref:false});
async function freePort() {
  const server = createServer();
  server.listen(0, local);
  await once(server, "listening");
  const {port} = server.address();
  server.close();
  await once(server, "close");
  return port;
}
export async function withVerifiedLocal(out, live, run) {
  const home = join(out, "daemon");
  const modelDir = join(home, ".ollama/models");
  const originals = join(homedir(), ".ollama/models");
  const bytes = await readFile(join(originals, manifest));
  const digest = createHash("sha256").update(bytes).digest("hex");
  const metadata = JSON.parse(bytes);
  await mkdir(dirname(join(modelDir, manifest)), {recursive:true});
  await mkdir(join(modelDir, "blobs"), {recursive:true});
  await writeFile(join(modelDir, manifest), bytes, {flag:"wx"});
  for(const entry of [metadata.config, ...metadata.layers]) {
    assert.match(entry.digest,/^sha256:[a-f0-9]{64}$/);
    const file = join("blobs",entry.digest.replace(":","-"));
    assert.equal((await stat(join(originals, file))).size, entry.size);
    await symlink(join(originals, file), join(modelDir, file));
  }
  const origin = "http://" + local + ":" + await freePort();
  const proc = spawn("ollama",["serve"],{
    cwd:home, stdio:["ignore","ignore","pipe"],env:{
      PATH:"/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin", HOME:home, TMPDIR:home,
      OLLAMA_MODELS:modelDir, OLLAMA_HOST:origin, OLLAMA_NO_CLOUD:"1",
      OLLAMA_NOPRUNE:"1", OLLAMA_NUM_PARALLEL:"1", OLLAMA_MAX_LOADED_MODELS:"1",
      OLLAMA_KEEP_ALIVE:"2m", OLLAMA_CONTEXT_LENGTH:"8192",
    }
  });
  let stderr="";
  proc.stderr.on("data", chunk => {stderr=(stderr+chunk).slice(-8192);});
  const scrub = s=>s.replaceAll(home,"<temp>").replaceAll(homedir(),"<home>").slice(-600);
  const close = once(proc,"close");
  const interrupted = () => { proc.kill("SIGTERM"); process.exitCode=130; };
  process.on("SIGTERM",interrupted); process.on("SIGINT",interrupted);
  const network = globalThis.fetch;
  const http = [];
  let verified=false;
  globalThis.fetch = async (target, init) => {
    const endpoint = new URL(target instanceof Request ? target.url : target);
    assert.equal(endpoint.origin, origin);
    assert.ok(!endpoint.username && !endpoint.password && !endpoint.search && !endpoint.hash);
    assert.ok(proc.exitCode===null && !proc.signalCode && !proc.killed);
    let request;
    const method = init?.method ?? (target instanceof Request ? target.method : "GET");
    if (["/api/chat","/v1/chat/completions","/api/show"].includes(endpoint.pathname)) {
      assert.equal(method,"POST");
      const wire = JSON.parse(typeof init?.body === "string" ? init.body : await target.clone().text());
      assert.equal(wire.model,model);
      if(endpoint.pathname==="/api/show") {
        assert.ok(Object.keys(wire).every(k=>["model","verbose"].includes(k)));
      } else {
        assert.ok(verified && live, "inference_disabled");
        const options = wire.options ?? {};
        assert.equal(options.temperature ?? wire.temperature,0);
        request={endpoint:endpoint.pathname, format:wire.format, window:options.num_ctx, reply:options.num_predict??wire.max_tokens, think:wire.think, timestamp:new Date().toISOString()};
        http.push(request);
      }
    } else {
      assert.equal(method,"GET");
      assert.ok(["/api/version","/api/tags","/api/ps"].includes(endpoint.pathname));
    }
    const reply = await network(target,{...init,redirect:"error"});
    if(request) {
      request.status=reply.status;
      if(!reply.ok) {
        request.errorBody=scrub(await reply.clone().text().catch(()=>""));
        request.daemonError=scrub(stderr.split("\n").filter(line=>/error|panic|oom/i.test(line)).join("\n"));
      }
    }
    return reply;
  };
  try {
    let ready=false;
    for(let i=0;i<70 && proc.exitCode===null;i++){
      const result = await fetch(origin+"/api/version",{signal:AbortSignal.timeout(500)}).catch(()=>null);
      if (result?.ok) {await result.body?.cancel(); ready=true; break;}
      await delay(100);
    }
    assert.ok(ready,"isolated_daemon_not_ready");
    const { createLocalOllamaVerifier } = await import("../../../apps/agent-host/src/sources/egress-policy.ts");
    const verify = createLocalOllamaVerifier({fetchImpl:globalThis.fetch});
    let verifications=0;
    async function verifyLocalOllama(params) {
      assert.equal(params.origin,origin);
      assert.equal(params.model,model);
      const proof = await verify(params);
      if (!proof.verifiedLocal) throw Error(proof.reason);
      assert.equal(proof.digest,digest);
      assert.equal(proof.cloudDisabledSource,"local_daemon_env");
      verifications++;
      return proof;
    }
    const proof = await verifyLocalOllama({origin,model});
    verified=true;
    return await run({origin,model,proof,verifyLocalOllama,http,verifications:()=>verifications});
  } finally {
    verified=false;
    globalThis.fetch=network;
    process.removeListener("SIGINT",interrupted);
    process.removeListener("SIGTERM",interrupted);
    if(proc.exitCode===null && !proc.signalCode) proc.kill("SIGTERM");
    await Promise.race([close,timeout(8000)]);
    if(proc.exitCode===null && !proc.signalCode) proc.kill("SIGKILL");
    await close;
    await rm(home,{recursive:true});
  }
}
