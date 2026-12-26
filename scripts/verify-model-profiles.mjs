import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { createAgentServer } from "../apps/agent-host/src/server.ts";
import { createTestCredentialEncryption } from "../apps/agent-host/src/chatgpt/credential-encryption.ts";
import { MemorySaver } from "../apps/agent-host/tests/fixtures/checkpointer.ts";
import { FixtureNativeProcess } from "../apps/agent-host/tests/fixtures/native-process.ts";
import { BUILTIN_RUNTIME_DEFINITIONS } from "../apps/agent-host/src/runtime/registry.ts";
// Only the real application and real Host transport; model replies and credentials are synthetic.
const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { chromium } = createRequire(path.join(rootDir,"apps/web/package.json"))("playwright-core");
const webDistDir = path.join(rootDir, "apps", "web", "dist");

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
  ".geojson": "application/geo+json; charset=utf-8",
};

function findChromeExecutable() {
  const candidates = [
    process.env.CHROME_PATH,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ].filter(Boolean);
  return candidates.find((candidate) => fs.existsSync(candidate));
}

async function allocatePort() {
  return await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close(() => reject(new Error("Failed to allocate port.")));
        return;
      }
      server.close((err) => (err ? reject(err) : resolve(address.port)));
    });
  });
}

async function waitForHealth(url, token, origin, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, {
        headers: { Authorization: `Bearer ${token}`, Origin: origin },
        signal: AbortSignal.timeout(1_500),
      });
      await res.body?.cancel().catch(() => {});
      if (res.ok) return;
    } catch {
      // Retry until ready
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

function createStaticAndProxyGateway(distDir, agentOrigin) {
  const realDist = fs.realpathSync(distDir);
  return http.createServer(async (req, res) => {
    const rawUrl = req.url || "/";
    if (rawUrl.startsWith("/api/v1/agent")) {
      const targetUrl = new URL(rawUrl, agentOrigin);
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = chunks.length ? Buffer.concat(chunks) : undefined;
      const headers = new Headers();
      for (const [key, value] of Object.entries(req.headers)) {
        if (!value || key.toLowerCase() === "host" || key.toLowerCase() === "content-length") continue;
        headers.set(key, Array.isArray(value) ? value.join(", ") : value);
      }
      try {
        const upstream = await fetch(targetUrl, {
          method: req.method,
          headers,
          body: req.method === "GET" || req.method === "HEAD" ? undefined : body,
          redirect: "manual",
        });
        const responseHeaders = {};
        upstream.headers.forEach((value, key) => {
          // Node fetch has already decoded the Host's compressed response.
          if (["transfer-encoding", "content-encoding", "content-length"].includes(key.toLowerCase())) return;
          responseHeaders[key] = value;
        });
        const setCookie = upstream.headers.getSetCookie?.() ?? [];
        if (setCookie.length) responseHeaders["set-cookie"] = setCookie;
        if (upstream.body && upstream.headers.get("content-type")?.includes("text/event-stream")) {
          res.writeHead(upstream.status, responseHeaders);
          res.flushHeaders();
          await pipeline(Readable.fromWeb(upstream.body), res);
          return;
        }
        const payload = Buffer.from(await upstream.arrayBuffer());
        res.writeHead(upstream.status, responseHeaders);
        res.end(payload);
      } catch (err) {
        if (res.destroyed) return;
        if (res.headersSent) { res.destroy(); return; }
        res.writeHead(502, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
      }
      return;
    }

    const reqPath = new URL(rawUrl, "http://127.0.0.1").pathname;
    const rel = reqPath === "/" ? "index.html" : reqPath.replace(/^\/+/, "");
    let filePath = path.resolve(realDist, rel);
    if (!filePath.startsWith(realDist + path.sep) && filePath !== realDist) {
      res.writeHead(403);
      res.end("Forbidden");
      return;
    }
    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      filePath = path.join(realDist, "index.html");
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { "Content-Type": MIME_TYPES[ext] || "application/octet-stream" });
    fs.createReadStream(filePath).pipe(res);
  });
}


const out=await fsp.mkdtemp(path.join(os.tmpdir(),"bm-profile-browser-"));
const data=await fsp.mkdtemp(path.join(os.tmpdir(),"bm-profile-data-"));
console.log("OUTPUT",out);
const agentPort=await allocatePort(),gatewayPort=await allocatePort(),localPort=await allocatePort();
const origin="http://127.0.0.1:"+gatewayPort, agentOrigin="http://127.0.0.1:"+agentPort, token="better-me-agent-token";
const rows=[
  {preset:"OpenAI 官方",model:"profile-qa-gpt",key:"synthetic-only-gpt",endpoint:"https://api.openai.com/v1"},
  {preset:"DeepSeek",model:"deepseek-flash",key:"synthetic-only-ds",endpoint:"https://api.deepseek.com"},
  {preset:"Google Gemini / AI Studio",model:"gemini-profile-qa",key:"synthetic-only-gemini",endpoint:"https://generativelanguage.googleapis.com/v1beta/openai/"},
  {preset:"Ollama（本地服务）",model:"profile-qa-local",key:"",endpoint:"http://127.0.0.1:"+localPort+"/v1"},
];
const modelCalls=[];
const nativeOnly=process.env.BM_NATIVE_REUSE_ONLY==="1";
const nativeRunner=new FixtureNativeProcess();
const localFixture=http.createServer(async(req,res)=>{
  const model=rows.at(-1).model;
  res.setHeader("Content-Type","application/json");
  if(req.url.includes("/api/show")){res.end(JSON.stringify({model_info:{"general.architecture":"fixture","fixture.context_length":8192},parameters:"num_ctx 8192"}));return;}
  if(req.url.includes("/v1/models")){res.end(JSON.stringify({data:[{id:model,object:"model"}]}));return;}
  if(req.method==="GET"){res.end(JSON.stringify({models:[{name:model,model,context_length:8192,runner:"llamacpp"}]}));return;}
  res.writeHead(400);res.end(JSON.stringify({error:"Synthetic discovery only"}));
});
await new Promise(ok=>localFixture.listen(localPort,"127.0.0.1",ok));
const server=createAgentServer({host:"127.0.0.1",port:agentPort,authToken:token,allowedOrigins:[origin],identityDirectory:path.join(data,"accounts"),
  runsDirectory:path.join(data,"runs"),understandingDirectory:path.join(data,"understanding"),checkpointer:new MemorySaver(),runtimeDefinitions:BUILTIN_RUNTIME_DEFINITIONS.map(d=>({...d,command:process.execPath,fallbackCommands:[]})),nativeProcessRunner:nativeRunner,pricingSyncEnabled:false,
  sourceCredentialEncryption:createTestCredentialEncryption(),
  careerTaskReasoner:async runtime=>{
    assert.equal(runtime.kind,"model");
    const row=rows.find(r=>r.model===runtime.modelSettings.model);
    assert.ok(row,"only a fixed synthetic provider can execute");
    const keyMatches=row.key?runtime.modelSettings.apiKey===row.key:["","ollama-key"].includes(runtime.modelSettings.apiKey??"");
    console.log("FIXTURE_BINDING",row.model,JSON.stringify({endpoint:runtime.modelSettings.baseUrl===row.endpoint,keyMatches}));
    assert.equal(runtime.modelSettings.baseUrl,row.endpoint);assert.ok(keyMatches,"the adapter must receive only this connection's expected credential");
    return async(prompt,_signal,phase)=>{
      assert.equal(phase,"free_chat"); assert.match(prompt,/model configuration check/);
      modelCalls.push(row.model);return JSON.stringify({kind:"reply",content:"BETTERME_OK"});
    };
  },
});
const gateway=createStaticAndProxyGateway(webDistDir,agentOrigin);
await new Promise((ok,err)=>{gateway.once("error",err);gateway.listen(gatewayPort,"127.0.0.1",ok);});
let browser;
try{
 await waitForHealth(agentOrigin+"/api/v1/agent/health",token,origin);
 browser=await chromium.launch({executablePath:findChromeExecutable(),headless:true});
 const context=await browser.newContext({viewport:{width:1440,height:1000}});
 await context.route("**/*",async route=>{const url=new URL(route.request().url());if(url.origin===origin||url.protocol==="data:"||url.protocol==="blob:")await route.continue();else await route.abort();});
 const page=await context.newPage(),errors=[];page.on("pageerror",e=>errors.push(e.name));
 await page.goto(origin+"/?workspace=resume",{waitUntil:"domcontentloaded"});
 await page.locator("button.login-mode-switch").click();
 await page.locator('input[name="displayName"]').fill("合成凭据 QA");
 await page.locator('input[name="username"]').fill("bm_profile_qa");
 await page.locator('input[name="password"]').fill("TemporaryProfileQa!2026");
 await page.locator('.identity-card button[type="submit"]').click();
 await page.locator("button[aria-label='打开系统设置']").waitFor({state:"visible",timeout:30000});
 const guide=page.locator("dialog.first-run-guide[open]");const skip=()=>guide.getByRole("button",{name:/关闭并跳过引导|跳过引导|稍后再说/}).first().click();if(await guide.isVisible())await skip();await page.addLocatorHandler(guide,skip);
 async function openSettings(target=page){
  const setting=target.locator('button[aria-label="打开系统设置"]');if((await setting.getAttribute("aria-pressed"))!=="true"&&!await target.getByRole("button",{name:"模型与推理",exact:true}).isVisible())await setting.click();
  await target.locator('nav[aria-label="设置分类"] button:has-text("模型与推理")').click();
  await target.getByRole("button",{name:"模型与 AI 配置",exact:true}).click();
  await target.locator("dialog.ai-config-modal fieldset").waitFor({state:"visible"});
 }
 await openSettings();
 const dlg=page.locator("dialog.ai-config-modal");
 for(let i=0;i<rows.length;i++){
  const row=rows[i];await dlg.getByRole("button",{name:row.preset,exact:true}).click();
  await dlg.locator("#ai-base-url").fill(row.endpoint);
  await dlg.locator("#ai-api-key").fill(row.key);
  if(row.model!=="deepseek-flash"){
    const custom=dlg.getByText("手动输入",{exact:true});if(await custom.isVisible())await custom.click();
    await dlg.locator("input#ai-model").fill(row.model);
  }
  await dlg.getByRole("button",{name:"保存配置",exact:true}).click();
  await dlg.getByText("已保存「"+row.model+"」的连接配置",{exact:true}).waitFor({timeout:15000});
  console.log("SAVED",row.model);
  if(i<rows.length-1)await dlg.getByRole("button",{name:"继续添加连接",exact:true}).click();
  else await dlg.getByRole("button",{name:"完成",exact:true}).click();
 }
 await openSettings();
 const profiles=dlg.getByRole("region",{name:"已保存连接"}); // section labelled region
 await profiles.getByRole("button",{name:"载入 profile-qa-gpt"}).waitFor();
 assert.equal(await profiles.getByRole("button",{name:/^载入 /}).count(),4);
 await page.screenshot({path:path.join(out,"01-four-connections.png"),animations:"disabled"});
 if(!nativeOnly){
 await profiles.getByRole("button",{name:"载入 profile-qa-gpt"}).click();
 await dlg.locator("#ai-api-key").waitFor();assert.equal(await dlg.locator("#ai-api-key").getAttribute("type"),"password");
 await dlg.getByRole("button",{name:"测试文本生成（计入总额度）"}).click();
 const probe=dlg.getByRole("region",{name:"模型配置生成测试"});
 const consent=probe.getByRole("checkbox");
 await consent.waitFor({state:"visible"});
 await probe.locator("#model-probe-guidance:not([data-state=checking])").waitFor({timeout:15000});
 console.log("PROBE_READY",await probe.locator("#model-probe-guidance").getAttribute("data-state"),await consent.evaluate(el=>({disabled:el.disabled,fieldDisabled:el.closest("fieldset")?.disabled,matched:el.matches(":disabled")})));
 assert.equal(await consent.isEnabled(),true,"actual browser inherited fieldset must not disable consent");
 assert.equal(modelCalls.length,0);
 await page.screenshot({path:path.join(out,"02-probe-before-consent.png"),animations:"disabled"});
 await consent.check();
 await probe.getByRole("button",{name:"开始运行",exact:true}).click();
 await dlg.getByText("文本生成已验证",{exact:true}).waitFor({timeout:30000});
 assert.deepEqual(modelCalls,["profile-qa-gpt"]);
 await page.screenshot({path:path.join(out,"03-probe-verified.png"),animations:"disabled"});
 for(const row of rows.slice(1)){
   await profiles.getByRole("button",{name:"载入 "+row.model,exact:true}).click();
   await dlg.getByRole("button",{name:"测试文本生成（计入总额度）"}).click();
   await probe.locator("#model-probe-guidance:not([data-state=checking])").waitFor({timeout:15000});
   const nextConsent=probe.getByRole("checkbox");
   assert.ok(await nextConsent.isEnabled(),"new model test must be actionable under the same root");
   const before=modelCalls.length; await nextConsent.check();
   await probe.getByRole("button",{name:"开始运行",exact:true}).click();
   try{await dlg.getByText("文本生成已验证",{exact:true}).waitFor({timeout:20000});}
   catch(error){console.log("PROBE_FAILURE",row.model,await probe.innerText(),JSON.stringify(modelCalls));await page.screenshot({path:path.join(out,"failed-"+row.model+".png")});throw error;}
   assert.deepEqual(modelCalls.slice(before),[row.model]);
   console.log("PROBE_VERIFIED",row.model);
 }
 assert.deepEqual(modelCalls,rows.map(row=>row.model));
 await profiles.getByRole("button",{name:"载入 profile-qa-gpt",exact:true}).click();
 // Save activated connection separately from the test. Reload proves encrypted profile hydration.
 await dlg.getByRole("button",{name:"保存配置",exact:true}).click();
 await dlg.getByText("已保存「profile-qa-gpt」的连接配置",{exact:true}).waitFor();
 await dlg.getByRole("button",{name:"完成",exact:true}).click();
 await page.reload({waitUntil:"domcontentloaded"});await openSettings();
 await dlg.getByRole("region",{name:"已保存连接"}).getByRole("button",{name:"载入 profile-qa-gpt"}).waitFor();
 assert.equal(await dlg.locator("#ai-api-key").getAttribute("type"),"password");
 await page.setViewportSize({width:390,height:844});
 await page.screenshot({path:path.join(out,"04-narrow-restored.png"),animations:"disabled"});
 }else await dlg.getByRole("button",{name:"关闭 AI 配置",exact:true}).click();
 // Independent browser context: no shared cookies, localStorage or active pointer.
 const second=await browser.newContext({viewport:{width:1440,height:1000}});
 await second.route("**/*",async route=>{const url=new URL(route.request().url());if(url.origin===origin||url.protocol==="data:"||url.protocol==="blob:")await route.continue();else await route.abort();});
 const secondPage=await second.newPage();secondPage.on("pageerror",e=>errors.push(e.name));
 await secondPage.goto(origin+"/?workspace=resume",{waitUntil:"domcontentloaded"});
 await secondPage.locator('input[name="username"]').fill("bm_profile_qa");
 await secondPage.locator('input[name="password"]').fill("TemporaryProfileQa!2026");
 await secondPage.locator('.identity-card button[type="submit"]').click();
 await secondPage.locator("button[aria-label='打开系统设置']").waitFor({state:"visible",timeout:30000});
 const secondGuide=secondPage.locator("dialog.first-run-guide[open]");
 const skipSecond=()=>secondGuide.getByRole("button",{name:/关闭并跳过引导|跳过引导|稍后再说/}).first().click();
 if(await secondGuide.isVisible())await skipSecond();await secondPage.addLocatorHandler(secondGuide,skipSecond);
 await openSettings(secondPage);
 const secondDialog=secondPage.locator("dialog.ai-config-modal");
 const secondProfiles=secondDialog.getByRole("region",{name:"已保存连接"});
 await secondProfiles.getByRole("button",{name:"载入 profile-qa-gpt"}).waitFor();
 assert.equal(await secondProfiles.getByRole("button",{name:/^载入 /}).count(),4);
 await secondPage.screenshot({path:path.join(out,"05-second-browser-same-account.png"),animations:"disabled"});
 for(const row of rows){
   await secondProfiles.getByRole("button",{name:"载入 "+row.model,exact:true}).click();
   await secondDialog.locator("fieldset:not(:disabled)").waitFor();
   // Only synthetic data is read in this isolated test profile; never log key values.
   assert.equal(await secondDialog.locator("#ai-api-key").inputValue(),row.key);
   assert.equal(await secondDialog.locator("#ai-api-key").getAttribute("type"),"password");
 }
 assert.equal(modelCalls.length,nativeOnly?0:4,"loading other browser's connections must not execute a model");
 await secondDialog.getByRole("button",{name:"关闭 AI 配置",exact:true}).click();
 await secondPage.locator('nav[aria-label="设置分类"] button:has-text("工具与授权")').click();
 await secondPage.getByRole("button",{name:"刷新工具能力",exact:true}).click();
 const section=secondPage.locator('.native-tool-connections');
 await section.waitFor({state:"attached",timeout:20000});
 if(!await section.isVisible())await secondPage.locator("details.agent-reader-disclosure summary").click();
 await section.waitFor({state:"visible"});
 console.log("NATIVE_CARDS",(await section.innerText()).split("\n").filter(line=>/Codex|OpenCode|Gemini CLI|授权|隔离/.test(line)).slice(0,30).join(" | "));
 const reused=[];
 for(const [tool,model] of [["Codex",rows[0].model],["OpenCode",rows[1].model],["Gemini CLI",rows[2].model]]){
   const card=section.locator('li').filter({has:secondPage.getByText(tool,{exact:true})});
   try{await card.getByRole("button",{name:"独立 API 授权",exact:true}).click({timeout:10000});}catch(error){await secondPage.screenshot({path:path.join(out,"native-auth-entry-failure.png")});console.log("NATIVE_ENTRY_FAILURE",tool,await section.innerText());throw error;}
   const source=card.getByLabel("凭据来源");
   await source.locator('option').filter({hasText:model}).waitFor({state:"attached"});
   const option=source.locator('option').filter({hasText:model});
   await source.selectOption(await option.getAttribute("value"));
   assert.equal(await card.locator('input[type="password"]').count(),0);
   assert.equal(await card.getByRole("button",{name:"保存本账号授权"}).isEnabled(),false);
   assert.equal(nativeRunner.executions.length,0);
   if(tool==="Codex")await card.screenshot({path:path.join(out,"06-codex-saved-connection-before-consent.png"),animations:"disabled"});
   await card.getByRole("checkbox").check();
   const [receipt]=await Promise.all([secondPage.waitForResponse(r=>r.url().includes("/native/")&&r.url().endsWith("/authorization")&&r.request().method()==="POST"),card.getByRole("button",{name:"保存本账号授权"}).click()]);
   assert.equal(receipt.status(),200); const sent=receipt.request().postDataJSON();assert.equal(sent.mode,"saved-model-profile");assert.equal(sent.consent,true);assert.equal("apiKey" in sent,false);assert.equal("endpoint" in sent,false);
   await card.getByRole("button",{name:"撤销本账号授权"}).waitFor({timeout:15000});
   reused.push(tool);
 }
 assert.equal(nativeRunner.executions.length,0,"authorization is not generation");
 await secondPage.screenshot({path:path.join(out,"07-native-saved-connection-authorized.png"),animations:"disabled"});
 await second.close();
 console.log(JSON.stringify({fourProfiles:true,probeVerified:!nativeOnly,crossBrowserSameOwner:true,modelCalls,reused,nativeDispatches:nativeRunner.executions.length,errors}));
}finally{
 await browser?.close().catch(()=>{}); await new Promise(ok=>gateway.close(()=>ok())); await new Promise(ok=>server.close(()=>ok()));await new Promise(ok=>localFixture.close(()=>ok()));await fsp.rm(data,{recursive:true,force:true});
}
