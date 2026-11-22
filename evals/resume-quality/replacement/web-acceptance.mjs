import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { createRequire } from "node:module";
import { copyFile, mkdir, mkdtemp, readFile, realpath, symlink, writeFile } from "node:fs/promises";
import { once } from "node:events";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
import { addOpportunity, emptyOpportunityLibrary } from "../../../apps/web/src/lib/opportunities.ts";
import { createDefaultResumeView } from "../../../packages/core/dist/index.js";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const requireWeb = createRequire(path.join(root,"apps/web/package.json"));
const { chromium } = requireWeb("playwright-core");
const cases = JSON.parse(await readFile(new URL("cases.json", import.meta.url), "utf8"));
const fixture = cases.find(c => c.id === "C2");
const artifacts = process.argv[2];
if (!artifacts || !path.isAbsolute(artifacts)) throw Error("Pass a new absolute artifact directory.");
await mkdir(artifacts);
const scratch = await mkdtemp(path.join(os.tmpdir(),"betterme-replace-web-"));
await symlink(process.env.BETTERME_REPLACEMENT_WEB_DIST || path.join(root,"apps/web/dist"), path.join(scratch,"web"));
// Match the packaged runtime's merged production dependencies without copying profiles or a node_modules tree.
const runtimeDir = path.join(scratch,"app/dist/runtime");
await mkdir(runtimeDir,{recursive:true});
for (const name of ["server.mjs","application-runtime-worker.js"])
  await copyFile(path.join(root,"apps/desktop/dist/runtime",name),path.join(runtimeDir,name));
await symlink(path.join(root,"config"),path.join(scratch,"config"));
for (const pkg of ["apps/agent-host","apps/job-service","apps/desktop"]) {
  const directory = path.join(root,pkg);
  const manifest = JSON.parse(await readFile(path.join(directory,"package.json"),"utf8"));
  for (const name of Object.keys(manifest.dependencies).filter(n => !n.startsWith("@better-me/"))) {
    const link = path.join(scratch,"app/node_modules",name);
    await mkdir(path.dirname(link),{recursive:true});
    try { await symlink(await realpath(path.join(directory,"node_modules",name)),link); }
    catch (error) { if (error.code !== "EEXIST") throw error; }
  }
}
const server = fork(path.join(runtimeDir,"server.mjs"), [], {
  cwd:scratch, stdio:["ignore","ignore","pipe","ipc"], execArgv:[],
  env:{ PATH:process.env.PATH, TMPDIR:os.tmpdir(), BETTERME_DESKTOP_SMOKE:"1", BETTERME_DESKTOP_DATA:path.join(scratch,"data") }
});
let serverError = "";
server.stderr.on("data",data => {serverError += data;});
let browser;
try {
  const ready = await Promise.race([once(server,"message").then(([data]) => data),
    once(server,"exit").then(() => { throw Error("Isolated service exited: " + serverError.slice(-1800)); }),
    new Promise((_,reject) => setTimeout(() => reject(Error("Isolated runtime startup timeout")),45000).unref())]);
  const origin = ready.origin;
  browser = await chromium.launch({executablePath:process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless:true});
  const context = await browser.newContext({viewport:{width:1360,height:900},acceptDownloads:true});
  const page = await context.newPage();
  page.setDefaultTimeout(18000);
  page.on("pageerror",error => console.log("Renderer error",error.message));
  const response = await context.request.post(origin + "/api/v1/agent/identity/register", { headers:{
    Origin:origin, Authorization:"Bearer " + ready.agentToken}, data:{ username:"replacement-pilot", password:randomUUID() + "Bb9!", displayName:"匿名演示" }});
  assert.equal(response.status(),200, "synthetic account " + response.status());
  const { principal } = await response.json();
  const at = new Date().toISOString();
  const factBase = {schemaVersion:1,updatedAt:at,profile:{displayName:{zh:"匿名候选人"},traits:[],targetRoles:[],links:[]},
    experiences:[{id:"intern",type:"work",org:{zh:"合成科技"},title:{zh:"测试实习"},start:"2025-03",end:"2025-05",techStack:[],
      claims:fixture.materials.map(m => ({id:m.claimId,kind:"action",text:{zh:m.text},tags:[]}))}]};
  const view = {...createDefaultResumeView(factBase,at),claimSelection:"selected",includedClaimIds:["support"]};
  const doc = {documentId:randomUUID(),activeResumeId:view.id,resumeViews:[view],factBase};
  const key = "betterme.owner.v1:" + principal.id + ":better-me:document:v1";
  const savedJob = addOpportunity(emptyOpportunityLibrary(), {company:"合成软件",title:"测试实习生",description:fixture.jobDescription},at);
  await context.addInitScript(({key,doc,owner,library}) => {
    localStorage.setItem("betterme.owner.v1:"+owner+":betterme.opportunities.v1",JSON.stringify(library));
    if (!localStorage.getItem(key)) localStorage.setItem(key,JSON.stringify(doc));
    localStorage.setItem("betterme:onboarding:v1",JSON.stringify({version:1,state:"skipped"}));
    localStorage.setItem("betterme.owner.v1:"+owner+":better-me:llm-config",JSON.stringify({
      provider:"ollama",baseUrl:"http://127.0.0.1:11434/v1",model:"gemma4:e2b-it-qat",apiKey:"",temperature:0
    }));
  },{key,doc,owner:principal.id,library:savedJob.library});
  await page.goto(origin + "/?workspace=resume");
  const click = name => page.getByRole("button",{name,exact:true}).click();
  await click("针对岗位替换一条经历");
  await page.locator(".rr-body select").selectOption("@paste");
  await page.getByLabel("岗位名称",{exact:true}).fill("测试工程师");
  await page.getByLabel("岗位要求原文",{exact:true}).fill(fixture.jobDescription);
  await click("使用这个岗位");
  await page.locator(".rr-body select").selectOption("job:" + savedJob.job.id);
  await page.locator(".rr-materials summary").click();
  await page.locator(".rr-materials input").check();
  const review = page.locator(".rr-review");
  let modelOutcome;
  if (process.argv.includes("--with-selected-model")) {
    await review.getByText("用所选模型复核",{exact:true}).click();
    const destination = await review.locator("details[open]").innerText();
    assert.ok(destination.includes("gemma4:e2b-it-qat"), "Only the isolated local model may be used");
    await click("发送并复核选材");
    await review.locator(".rr-origin").filter({hasText:"模型选材"}).or(review.locator("[role=alert]")).waitFor({timeout:150000});
    modelOutcome = await review.locator(".rr-origin").innerText();
    if (modelOutcome !== "模型选材") throw Error("Host review: " + await review.locator("[role=alert]").innerText());
  }
  await review.locator("textarea").waitFor();
  assert.equal(await review.locator("textarea").count(),1);
  await review.locator("textarea").fill(fixture.answer);
  await click("用这句补充看对比");
  assert.equal(await review.locator("textarea").count(),0);
  assert.ok((await review.locator(".rr-compare").innerText()).includes(fixture.answer));
  assert.equal((await page.evaluate(key => JSON.parse(localStorage.getItem(key)),key)).resumeViews.length,1);
  await page.screenshot({path:path.join(artifacts,"comparison.png")});
  await click("保留原文");
  assert.equal((await page.evaluate(key => JSON.parse(localStorage.getItem(key)),key)).resumeViews.length,1);
  await click("重新查看");
  await click("采用并保存岗位版");
  try {
    await page.getByText("已保存岗位版",{exact:false}).first().waitFor();
  } catch (error) {
    const editor = await page.locator(".rr-editor").innerText();
    const {resumeViews,activeResumeId} = await page.evaluate(key => JSON.parse(localStorage.getItem(key)),key);
    await writeFile(path.join(artifacts,"save-observation.json"),JSON.stringify({editor,activeResumeId,views:resumeViews.map(v => v.id)},null,2));
    throw error;
  }
  const stored = await page.evaluate(key => JSON.parse(localStorage.getItem(key)),key);
  assert.equal(stored.resumeViews.length,2);
  assert.equal(stored.activeResumeId,stored.resumeViews[1].id);
  assert.deepEqual(stored.factBase.experiences,doc.factBase.experiences);
  const download = async (initiator,file) => {
    const result = page.waitForEvent("download"); await initiator(); const item = await result;
    assert.equal(await item.failure(),null); await item.saveAs(path.join(artifacts,file));
  };
  await download(() => click("导出岗位版 MD"),"岗位版.md");
  const markdown = await readFile(path.join(artifacts,"岗位版.md"),"utf8");
  assert.ok(markdown.includes(fixture.answer) && !markdown.includes(fixture.materials[0].text));
  await page.reload();
  await page.getByText("已保存岗位版",{exact:false}).first().waitFor();
  await download(() => click("导出岗位版 MD"),"重开后.md");
  assert.equal(await readFile(path.join(artifacts,"重开后.md"),"utf8"),markdown);
  await click("更多导出格式");
  await download(() => page.getByRole("menuitem",{name:/下载 DOCX/}).click(),"岗位版.docx");
  await page.pdf({path:path.join(artifacts,"打印预览.pdf"),format:"A4",printBackground:true,preferCSSPageSize:true});
  const normalize = value => value.normalize("NFKC").replace(/\s+/g, "");
  function verifyContent(value) {
    assert.ok(normalize(value).includes(normalize(fixture.answer)), "adopted wording with both contributors");
    assert.ok(!normalize(value).includes(normalize(fixture.materials[0].text)), "old bullet absent");
  }
  const { value: docxText } = await requireWeb("mammoth").extractRawText({path:path.join(artifacts,"岗位版.docx")});
  verifyContent(docxText);
  const pdfjs = await import(pathToFileURL(requireWeb.resolve("pdfjs-dist/legacy/build/pdf.mjs")).href);
  const pdf = pdfjs.getDocument({data:new Uint8Array(await readFile(path.join(artifacts,"打印预览.pdf")))});
  try {
    const pages = await pdf.promise;
    assert.equal(pages.numPages,1);
    const text = await (await pages.getPage(1)).getTextContent();
    verifyContent(text.items.map(item => item.str ?? "").join(""));
  } finally { await pdf.destroy(); }
  const readback = {fixture:fixture.id,compared:true,declineBeforeSave:true,questions:1,modelOutcome,resumeViews:stored.resumeViews.length,
    sourceUnchanged:true,markdownBytes:Buffer.byteLength(markdown),reopenedMarkdownIdentical:true,docxTextVerified:true,pdfTextVerified:true,pdfPages:1};
  await writeFile(path.join(artifacts,"receipt.json"),JSON.stringify(readback,null,2));
  console.log(readback);
} finally {
  await browser?.close();
  if (server.connected) { server.send({type:"shutdown"}); await once(server,"exit"); }
}

