import { spawn } from "node:child_process";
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
// Real production Web entry + isolated Host, local Ollama by default.
// BM_SYNTHETIC=1 uses an explicitly labeled loopback fixture for renderer and
// interaction checks only; do not count that lane as real-model quality.
const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { chromium } = createRequire(path.join(rootDir,"apps/web/package.json"))("playwright-core");
const webDistDir = path.join(rootDir, "apps", "web", "dist");
const agentHostDir = path.join(rootDir, "apps", "agent-host");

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

const fixtureMode=process.env.BM_SYNTHETIC==='1';
const model = fixtureMode?'simulation-fixture:latest':(process.env.BM_UI_MODEL ?? 'betterme-eval-gemma4-e2b-ctx65536-20261112:latest');
let fixture;let providerOrigin='http://127.0.0.1:11434';let fixtureCalls=0;
if(fixtureMode){
 const port=await allocatePort(); providerOrigin='http://127.0.0.1:'+port;
 const scenes={
  tank:{kind:'simulation',title:'水箱容量 · 动态推演',steps:10,stepLabel:'轮次',assumptions:'教学假设：容量100L；初始0L；每轮流入q升，不考虑外流。',inputs:[{id:'q',label:'每轮流入',min:1,max:10,defaultValue:3,step:1,unit:'L'}],state:[{id:'water',initial:'0',next:'min(100,water+q)'}],metrics:[{id:'waterMetric',label:'当前水量',formula:'water',unit:'L',tone:'info'},{id:'space',label:'剩余容量',formula:'100-water',unit:'L'}],scene:[{id:'outline',kind:'rect',x:20,y:10,width:60,height:80,tone:'neutral'},{id:'filled',kind:'rect',x:22,y:'88-water*0.76',width:56,height:'water*0.76',tone:'info'},{id:'txt',kind:'text',x:24,y:7,label:'容量 100L'},{id:'current',kind:'text',x:25,y:96,label:'水量',value:'water',unit:'L'}],charts:[{title:'水量演进',metrics:['waterMetric']}]},
  queue:{kind:'simulation',title:'工单排队 · 动态推演',steps:8,stepLabel:'轮次',assumptions:'虚构：初始3单，每轮到达量可变、处理1单。',inputs:[{id:'arrival',label:'每轮进入',min:1,max:5,defaultValue:2,step:1}],state:[{id:'q',initial:'3',next:'max(0,q+arrival-1)'}],metrics:[{id:'backlog',label:'积压工单',formula:'q',unit:'单',tone:'warning'}],scene:[{id:'road',kind:'rect',x:5,y:30,width:90,height:20,tone:'neutral'},{id:'queue',kind:'rect',x:5,y:30,width:'min(90,q*3)',height:20,tone:'warning'},{id:'station',kind:'circle',x:90,y:70,radius:7,tone:'success',label:'处理'},{id:'label',kind:'text',x:5,y:25,label:'当前待处理',value:'q',unit:'单'}],charts:[{title:'积压工单',metrics:['backlog']}]},
  sorting:{kind:'simulation',title:'分拣台 · 积压与处理上限',steps:4,assumptions:'虚构，无真实工厂连接；每轮先到达后处理。',inputs:[{id:'cap',label:'单轮处理上限',min:1,max:2,defaultValue:1,step:1,unit:'件'}],series:[{id:'arrivals',values:[2,0,3,0]}],state:[{id:'queue',initial:'0',next:'max(0,queue+arrivals-cap)'},{id:'completed',initial:'0',next:'completed+min(queue+arrivals,cap)'}],metrics:[{id:'backlog',label:'积压',formula:'queue',unit:'件',tone:'warning'},{id:'done',label:'累计完成',formula:'completed',unit:'件',tone:'success'}],visuals:[{metric:'backlog',style:'bar'},{metric:'done',style:'dot'}]},
  cache:{kind:'simulation',title:'前缀缓存与上下文压缩',steps:18,stepLabel:'轮次',assumptions:'教学假设：20k初始、12k增量，触阈值压缩为50k。费用仅为自定义假设：普通0.003美元/k，缓存0.0003美元/k；非供应商真实报价或真实缓存测量。',inputs:[{id:'threshold',label:'压缩阈值',min:100,max:180,defaultValue:180,step:10,unit:'k'},{id:'mode',label:'前缀策略',min:0,max:2,defaultValue:0,options:[{label:'追加 + 压缩',value:0},{label:'滑动窗口',value:1},{label:'改写前缀',value:2}]}],state:[{id:'used',initial:'20',next:'choose(eq(mode,1),min(threshold,used+12),choose(gte(used+12,threshold),50,used+12))'},{id:'cost',initial:'0',next:'cost+choose(eq(mode,0),used*0.0003+12*0.003,(used+12)*0.003)'},{id:'baseline',initial:'0',next:'baseline+(used+12)*0.003'}],metrics:[{id:'context',label:'上下文占用',formula:'used',unit:'k',tone:'success'},{id:'ratio',label:'容量占用',formula:'used/200*100',unit:'%',tone:'info'},{id:'actualCost',label:'累计假设费用',formula:'cost',unit:'$',tone:'accent'},{id:'baseCost',label:'无缓存基准',formula:'baseline',unit:'$',tone:'warning'}],scene:[{id:'capacity',kind:'rect',x:4,y:40,width:92,height:15,tone:'neutral'},{id:'cached',kind:'rect',x:4,y:40,width:'choose(eq(mode,0),max(0,used-12),0)*0.46',height:15,tone:'success'},{id:'written',kind:'rect',x:'4+choose(eq(mode,0),max(0,used-12),0)*0.46',y:40,width:'choose(eq(mode,0),min(12,used),used)*0.46',height:15,tone:'info'},{id:'line',kind:'line',x:'4+threshold*0.46',y:25,x2:'4+threshold*0.46',y2:65,tone:'warning'},{id:'lineText',kind:'text',x:'min(77,4+threshold*0.46)',y:22,label:'压缩线'},{id:'title',kind:'text',x:4,y:35,label:'已占用',value:'used',unit:'k'},{id:'origin',kind:'text',x:4,y:62,label:'0k'},{id:'end',kind:'text',x:87,y:62,label:'200k'},{id:'legend',kind:'text',x:4,y:74,label:'绿色：假设缓存  蓝色：写入/重算'}],charts:[{title:'上下文占用趋势',metrics:['context']},{title:'累计假设费用对比',metrics:['actualCost','baseCost']}]}
 };
 fixture=http.createServer(async(req,res)=>{
  res.setHeader('Access-Control-Allow-Origin','*');res.setHeader('Access-Control-Allow-Methods','GET,POST,OPTIONS');res.setHeader('Access-Control-Allow-Headers','*');
  if(req.method==='OPTIONS'){res.end();return;}
  if(req.method==='GET'){res.setHeader('Content-Type','application/json');res.end(JSON.stringify(req.url.includes('/v1/models')?{object:'list',data:[{id:model,object:'model'}]}:{models:[{name:model,model,context_length:8192,runner:'llamacpp'}]}));return;}
  let body='';for await(const chunk of req)body+=chunk;
  const request=JSON.parse(body||'{}');
  if(req.url.includes('/api/show')){res.setHeader('Content-Type','application/json');res.end(JSON.stringify({model_info:{'general.architecture':'fixture','fixture.context_length':8192},parameters:'num_ctx 8192'}));return;}
  fixtureCalls++;
  const input=JSON.stringify(request.messages??[]);const spec=input.includes('分拣台')?scenes.sorting:input.includes('前缀')||input.includes('上下文20k')?scenes.cache:input.includes('工厂')||input.includes('工单')?scenes.queue:scenes.tank;
  const content=JSON.stringify({kind:'reply',content:'下面是可操作的教学模拟，参数调整在本地计算。',blocks:[spec]});
  if(req.url.includes('/api/chat')){
   if(request.stream){res.setHeader('Content-Type','application/x-ndjson');res.write(JSON.stringify({done:false,message:{content}})+'\n');res.end(JSON.stringify({done:true,done_reason:'stop',message:{content:''},eval_count:350,prompt_eval_count:100})+'\n');}
   else {res.setHeader('Content-Type','application/json');res.end(JSON.stringify({done:true,done_reason:'stop',message:{content},eval_count:350,prompt_eval_count:100}));}
  }else{res.setHeader('Content-Type','application/json');res.end(JSON.stringify({id:'simulation-fixture',choices:[{index:0,finish_reason:'stop',message:{role:'assistant',content}}]}));}
 }); await new Promise(ok=>fixture.listen(port,'127.0.0.1',ok));
}
const out = await fsp.mkdtemp(path.join(os.tmpdir(),'bm-actual-simulation-'));
console.log('OUTPUT',out);
const tempDir = await fsp.mkdtemp(path.join(os.tmpdir(),'bm-actual-chat-data-'));
const agentPort = await allocatePort(), gatewayPort = await allocatePort();
const origin = `http://127.0.0.1:${gatewayPort}`, agentOrigin = `http://127.0.0.1:${agentPort}`, token='better-me-agent-token';
const logs=[];
const child=spawn(process.execPath,['--import',createRequire(path.join(agentHostDir,'package.json')).resolve('tsx'),path.join(agentHostDir,'src','cli.ts'),'--host','127.0.0.1','--port',String(agentPort),'--origin',origin,'--token',token,'--checkpoint-dir',path.join(tempDir,'checkpoints'),'--runs-dir',path.join(tempDir,'runs'),'--sandbox','auto'],{cwd:agentHostDir,env:{PATH:process.env.PATH,HOME:tempDir,TMPDIR:tempDir,LANG:'en_US.UTF-8',BETTERME_AUTH_MODE:'local',...(fixtureMode?{BETTERME_DIRECT_FREE_CHAT:'1',BETTERME_NATIVE_CHAT_MESSAGES:'1'}:{})},stdio:['ignore','pipe','pipe']});
child.stdout.on('data',d=>logs.push(String(d))); child.stderr.on('data',d=>logs.push(String(d)));
const gateway=createStaticAndProxyGateway(webDistDir,agentOrigin); await new Promise((ok,err)=>{gateway.once('error',err); gateway.listen(gatewayPort,'127.0.0.1',ok)});
let browser,page;let errors=[];const results=[];
const snap=async(name)=>{await page.screenshot({path:path.join(out,name+'.png'),animations:'disabled'}); console.log('SCREEN',name);};
const safeText=async()=>console.log((await page.locator('body').innerText()).slice(0,2500));
try {
 await waitForHealth(`${agentOrigin}/api/v1/agent/health`,token,origin);
 browser=await chromium.launch({executablePath:findChromeExecutable(),headless:true});
 const context=await browser.newContext({viewport:{width:1600,height:1100},acceptDownloads:true});
 await context.route('**/*',async route=>{ const u=new URL(route.request().url()); if(u.origin===origin||u.origin===providerOrigin||(!fixtureMode&&u.origin==='http://localhost:11434')||u.protocol==='data:'||u.protocol==='blob:') await route.continue(); else await route.abort();});
 page=await context.newPage(); page.on('pageerror',e=>errors.push(e.message));
 await page.goto(`${origin}/?workspace=resume`,{waitUntil:'domcontentloaded'});
 await page.locator('button.login-mode-switch').click();
 await page.locator('input[name="displayName"]').fill('本地交互实测');
 await page.locator('input[name="username"]').fill('bm_ui_qa');
 await page.locator('input[name="password"]').fill('TemporaryLocalQa!2026');
 await page.locator('.identity-card button[type="submit"]').click();
 await page.locator('#resume-editor-panel').waitFor({state:'visible',timeout:30000});
 await page.locator('section.workspace-boot').waitFor({state:'detached',timeout:20000}).catch(()=>{});
 const guide=page.locator('dialog.first-run-guide[open]'); const skipGuide=()=>guide.getByRole('button',{name:/关闭并跳过引导|跳过引导|稍后再说/}).first().click();
 if(await guide.isVisible())await skipGuide(); await page.addLocatorHandler(guide,skipGuide);
 await page.locator('button[aria-label="打开系统设置"]').click();
 await page.locator('nav[aria-label="设置分类"] button:has-text("模型与推理")').click();
 await page.locator('button:has-text("模型与 AI 配置")').click();
 await page.locator('button:has-text("Ollama（本地服务）")').click();
 await page.locator('#ai-base-url').fill(providerOrigin+'/v1');
 if(await page.getByText('手动输入',{exact:true}).isVisible()) await page.getByText('手动输入',{exact:true}).click();
 await page.locator('input#ai-model').fill(model);
 await page.locator('button:has-text("保存配置")').click();
 console.log('CONFIG SAVED'); await snap('00-config');
 const choose=page.locator('dialog.ai-config-modal button:has-text("选择 Agent 来源")'); if(await choose.isVisible()) await choose.click();
 await page.locator('dialog.ai-config-modal').waitFor({state:'detached',timeout:8000}).catch(()=>{});
 const sources=page.locator('select[aria-label="统一 Agent 来源"]'); if(await sources.isVisible()) await sources.selectOption('current');
 await page.locator('.os-settings-window .os-traffic button').first().click();
 // Real companion chat in the BetterMe shell, not a component fixture.
 await page.mouse.move(800,1090); await page.waitForTimeout(300); const open=page.getByRole('button',{name:'切换 BetterMe Agent 伴写助手栏'}); await open.click(); console.log('DOCK_OPENED'); await page.getByRole('tab',{name:'伴写对话'}).click(); await page.getByRole('group',{name:'对话上下文'}).getByRole('button',{name:'自由对话'}).click(); console.log('FREE_CHAT_OPENED');
 const composer=page.locator('textarea[aria-label="发送给 Agent"]');
 await composer.waitFor({state:'visible',timeout:12000}); const resizer=page.getByRole('separator',{name:'调节 Agent 面板宽度'}); if(await resizer.isVisible()){ await resizer.focus(); await resizer.press('End'); await page.waitForTimeout(400); }
 await snap('01-chat-ready'); await safeText();
 const scenarios=[
  {name:'tank',prompt:'生成一个可播放的交互式模拟。虚构水箱容量100升，初始0升，10轮，每轮流入3升，可调范围1至10升。画出水位随轮次上升的动画、当前水量和趋势曲线。所有数据都已给出，无需追问。'},
  {name:'queue',prompt:'做一个可播放的交互模拟：虚构工厂初始3个待加工工单，每轮来2个、完成1个，共8轮，可调整到达量1至5。展示队列条形长度和工单数量趋势，不需外部资料。'},
  {name:'cache',prompt:'生成一个可播放的交互模拟：教学假设，初始上下文20k，每轮新增12k tokens，阈值默认180k、可调100到180k；当新增后达到阈值就压缩到50k，模拟18轮。画上下文色块、阈值线、当前使用量和历史趋势。只用上述假设。'},
  {name:'sorting',prompt:'生成一个可播放、暂停、单步、跳到指定轮次的分拣台交互模拟。全部是虚构教学数据。第1～4轮到达量分别是2、0、3、0，从空队列开始，每轮先加入到货，再按处理上限消化积压。处理上限初始为每轮1件，只允许把这个上限改为2件，到达量不可编辑。显示每轮结束的积压与累计完成数，我可以停在第3轮比较两种上限。仅在本地推演。'}
 ];
 const selected = process.env.BM_UI_CASES ? new Set(process.env.BM_UI_CASES.split(',')) : undefined;
 if(selected)for(let j=scenarios.length-1;j>=0;j--)if(!selected.has(scenarios[j].name))scenarios.splice(j,1);
 for (const [i,scenario] of scenarios.entries()){
  const prefix=String(i+1).padStart(2,'0')+'-'+scenario.name;
  if(i>0 && !scenario.sameThread){const newChat=page.getByText('+ 新对话',{exact:true}).first(); if(await newChat.isVisible()) await newChat.click(); else {const dismiss=page.getByRole('button',{name:/关闭.*(?:提示|错误)|Dismiss/i}).first(); if(await dismiss.isVisible()) await dismiss.click(); console.log('NO_PREVIOUS_THREAD_NEW_CHAT');} await composer.waitFor({state:'visible',timeout:10000});}
  const started=Date.now(); let terminal='unknown'; let body='',blocks=[],interaction,restore,order;
  const responses=[]; const track=async r=>{if(r.url().includes('/api/v1/agent/tasks')&&!r.url().includes('/stream')&&!r.url().includes('/ag-ui')){try{ const j=await r.json(); const t=j.task?.kind==='free_chat'?j.task:j.kind==='free_chat'?j:null; if(t){const u=[...(t.conversation?.messages??[])].reverse().find(m=>m.role==='user'); if(u && u.content!==scenario.prompt)return; responses.push({id:t.id,turn:t.turn,status:t.status,reply:t.reply,usage:t.usage,error:t.error});} }catch{}}}; page.on('response',track);
  try {
   await composer.fill(scenario.prompt); await composer.press('Enter');
   let receipt;
   for(let poll=0;poll<240;poll++){
     receipt=[...responses].reverse().find(r=>['awaiting_answer','failed','paused','cancelled','completed'].includes(r.status));
     if(receipt)break;
     await page.waitForTimeout(500);
   }
   terminal=receipt?.status||'unknown';
   await page.waitForTimeout(650);
   const skip=page.getByRole('button',{name:'显示完整回复'}); if(await skip.isVisible()) await skip.click();
   const assistant=page.locator('.agent-companion-chat-message.is-assistant').last();
   if(terminal==='awaiting_answer' && await assistant.isVisible()){
     body=await assistant.innerText({timeout:5000});
     blocks=await assistant.locator('[data-block-status]').evaluateAll(nodes=>nodes.map(n=>({status:n.getAttribute('data-block-status'),kind:n.getAttribute('data-block-kind'),title:n.querySelector('h4')?.textContent})));
     order=await assistant.locator('[data-chat-reply]').evaluateAll(nodes=>nodes.flatMap(node=>Array.from(node.children).map(child=>({kind:child.getAttribute('data-block-kind')??child.getAttribute('data-reply-segment-kind')??child.tagName,text:child.textContent?.trim().slice(0,120)}))));
     const sim=assistant.locator('[data-simulation-step]').first();
     if(await sim.isVisible()){
       let localApiWrites=0;const observeLocal=request=>{if(request.method()==='POST'&&request.url().includes('/api/v1/agent/tasks'))localApiWrites++;};page.on('request',observeLocal);
       const step=()=>sim.getAttribute('data-simulation-step');
       const metrics=()=>sim.locator('[data-simulation-metric]').allTextContents();
       const before={step:await step(),metrics:await metrics()};await sim.evaluate(el=>el.scrollIntoView({block:'start'}));await page.waitForTimeout(200);await snap(prefix+'-controls');await sim.scrollIntoViewIfNeeded();await snap(prefix+'-initial');
       await sim.getByRole('button',{name:'下一步',exact:true}).click();await page.waitForTimeout(200);
       const next={step:await step(),metrics:await metrics()};
       await sim.getByRole('button',{name:'播放',exact:true}).click();await page.waitForTimeout(850);
       await sim.getByRole('button',{name:'暂停',exact:true}).click();const paused={step:await step(),metrics:await metrics()};
       await page.waitForTimeout(850);const still=await step();
       const progress=sim.getByRole('slider',{name:'模拟进度'});await progress.focus();await progress.press('End');await page.waitForTimeout(200);
       const end={step:await step(),metrics:await metrics()};await sim.scrollIntoViewIfNeeded();await snap(prefix+'-end');
       if(fixtureMode&&scenario.name==='cache'){const theme=page.getByRole('button',{name:'切换日间与深色冰晶外观'});if(await theme.isVisible()){await theme.click();await page.waitForTimeout(300);await sim.evaluate(el=>el.scrollIntoView({block:'start'}));await snap(prefix+'-dark-controls');await sim.scrollIntoViewIfNeeded();await snap(prefix+'-dark-end');await theme.click();}}
       const option=sim.locator('.bm-simulation-options button').last();let alternative;if(await option.isVisible()){const label=await option.innerText();await option.click();await progress.focus();await progress.press('End');await page.waitForTimeout(200);alternative={label,step:await step(),metrics:await metrics()};await snap(prefix+'-strategy');}
       await sim.getByRole('button',{name:'重置模拟'}).click();
       const input=sim.locator('.bm-simulation-parameters input[type=range]').first();const old=await input.inputValue();const upper=await input.getAttribute('max');await input.press(Number(old)>=Number(upper)?'ArrowLeft':'ArrowRight');const changed=await input.inputValue();
       await sim.getByRole('button',{name:'下一步',exact:true}).click();await page.waitForTimeout(200);
       const edited={step:await step(),metrics:await metrics()};await sim.scrollIntoViewIfNeeded();await snap(prefix+'-edited');
       let counterfactual;
       if(scenario.name==='sorting'){
         await sim.getByRole('button',{name:'重置模拟'}).click();
         await progress.focus();await progress.press('Home');for(let i=0;i<3;i++)await progress.press('ArrowRight');await page.waitForTimeout(180);
         const low={step:await step(),parameter:await input.inputValue(),metrics:await metrics()};await sim.scrollIntoViewIfNeeded();await snap(prefix+'-round3-cap1');
         await input.press('End');await progress.focus();await progress.press('Home');for(let i=0;i<3;i++)await progress.press('ArrowRight');await page.waitForTimeout(180);
         const high={step:await step(),parameter:await input.inputValue(),metrics:await metrics()};await sim.scrollIntoViewIfNeeded();await snap(prefix+'-round3-cap2');
         counterfactual={low,high,expected:low.step==='3'&&low.parameter==='1'&&low.metrics.join(',')==='2件,3件'&&high.step==='3'&&high.parameter==='2'&&high.metrics.join(',')==='1件,4件'};
       }

       page.off('request',observeLocal);
       interaction={before,next,paused,still,end,alternative,old,changed,edited,counterfactual,localApiWrites,checks:{step:Number(next.step)===Number(before.step)+1,playback:Number(paused.step)>Number(next.step),pause:still===paused.step,seek:Number(end.step)>Number(paused.step),parameterChanged:old!==changed,resetAndStep:edited.step==='1',noLocalPost:localApiWrites===0}};console.log('INTERACTION',JSON.stringify(interaction));
       try{
         await page.reload({waitUntil:'domcontentloaded'});await page.locator('#resume-editor-panel').waitFor({state:'visible',timeout:20000});
         if(!await composer.isVisible()){const writing=page.getByRole('button',{name:'写作助手',exact:true});if(await writing.isVisible())await writing.click({timeout:8000});else{await page.mouse.move(800,(page.viewportSize()?.height??1100)-10);await page.waitForTimeout(350);const open=page.getByRole('button',{name:'切换 BetterMe Agent 伴写助手栏'});if(await open.isVisible())await open.click({timeout:8000});}const tab=page.getByRole('tab',{name:'伴写对话'});if(await tab.isVisible())await tab.click();const free=page.getByRole('group',{name:'对话上下文'}).getByRole('button',{name:'自由对话'});if(await free.isVisible())await free.click();}
         const restored=page.locator('[data-simulation-step]').last();await restored.waitFor({state:'visible',timeout:12000});restore={step:await restored.getAttribute('data-simulation-step'),playing:await restored.getAttribute('data-simulation-playing'),metrics:await restored.locator('[data-simulation-metric]').allTextContents(),parameter:await restored.getByRole('slider').first().inputValue()};await restored.scrollIntoViewIfNeeded();await snap(prefix+'-restore');
         if(i===0){try{await page.setViewportSize({width:390,height:844});await page.waitForTimeout(500);const visible=await restored.isVisible();restore.mobile={visible,overflow:visible?await restored.evaluate(el=>el.scrollWidth>el.clientWidth+2):undefined};if(visible){await restored.scrollIntoViewIfNeeded();await snap(prefix+'-mobile');}}finally{await page.setViewportSize({width:1600,height:1100});}}
       }catch(error){restore={error:String(error)};}
       console.log('RESTORE',JSON.stringify(restore));
     }
   } else {
     body=receipt?.error || 'No completed assistant message';
     await snap(prefix+'-failed');
   }
   // Screenshot the actual full application with the prompt scrolled to the top, then the end if needed.
   const user=page.locator('.agent-companion-chat-message.is-user').last(); if(await user.isVisible()) await user.scrollIntoViewIfNeeded();
   await snap(prefix); if(terminal==='awaiting_answer' && await assistant.isVisible()){ await assistant.scrollIntoViewIfNeeded(); await snap(prefix+'-reply'); const block=assistant.locator('[data-block-status=ready]').first(); if(await block.isVisible()){await block.scrollIntoViewIfNeeded();await snap(prefix+'-block');} }
  }catch(e){ terminal='timeout-or-ui-error'; body=String(e); await snap(prefix+'-error').catch(()=>{});}
  finally {page.off('response',track); const row={...scenario,terminal,ms:Date.now()-started,body,blocks,order,interaction,restore,responses}; results.push(row); await fsp.writeFile(path.join(out,'results.json'),JSON.stringify(results,null,2)); console.log('SCENARIO',JSON.stringify({name:scenario.name,terminal,ms:row.ms,blocks,body:body.slice(0,350),receipts:responses.map(r=>({status:r.status,error:r.error,blocks:r.reply?.blocks?.length}))}));}
 }
} catch(e){ console.log('ERROR',String(e)); if(page){await snap('setup-error').catch(()=>{}); await safeText().catch(()=>{});} }
finally{await fsp.writeFile(path.join(out,'host.log'),logs.join('')); await fsp.writeFile(path.join(out,'page-errors.json'),JSON.stringify(errors,null,2)); await browser?.close().catch(()=>{}); await new Promise(ok=>gateway.close(ok)); child.kill('SIGTERM'); if(fixture)await new Promise(ok=>fixture.close(ok));console.log('FIXTURE_CALLS',fixtureCalls);console.log('COMPLETE',out);}
