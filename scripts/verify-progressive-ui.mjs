import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { compositionQaScenes } from "./fixtures/composition-qa-scenes.mjs";
import { programQaDraft, programQaPrompt } from "./fixtures/program-ui-qa-draft.mjs";
import { motionFixtures } from "./fixtures/program-ui-motion-qa.mjs";
import { verifyProgramMotion } from "./verify-program-ui-motion.mjs";
import { fleetFixture, fleetPrompt } from "./fixtures/program-ui-fleet-qa.mjs";
const rootDir = process.env.BM_PROGRESSIVE_ROOT||path.resolve(path.dirname(fileURLToPath(import.meta.url)),"..");
const {chromium,_electron}=createRequire(path.join(rootDir,"apps/web/package.json"))("playwright-core");
const isElectron=process.env.BM_PROGRESSIVE_ELECTRON==="1";
const multi=process.env.BM_PROGRESSIVE_MULTI==="1";
const composition=process.env.BM_COMPOSITION_QA==="1";
const localProgramQa=process.env.BM_PROGRAM_LOCAL_QA==="1";
const treeAuthorQa=process.env.BM_PROGRAM_TREE_AUTHOR_QA==="1";
const bodyAuthorQa=process.env.BM_PROGRAM_BODY_AUTHOR_QA==="1";
const jsxAuthorQa=process.env.BM_PROGRAM_JSX_AUTHOR_QA==="1";
const regionAuthorQa=process.env.BM_PROGRAM_REGION_AUTHOR_QA==="1";
const fleetMode=process.env.BM_PROGRAM_REGION_FLEET_QA;
if(fleetMode&&(!regionAuthorQa||!["baseline","heldout"].includes(fleetMode)))throw Error("Fleet QA requires region author QA and baseline or heldout mode");
if([treeAuthorQa,bodyAuthorQa,jsxAuthorQa,regionAuthorQa].filter(Boolean).length>1)throw Error("Select only one author QA profile");
const authorQa=regionAuthorQa?"program-region-experiment":jsxAuthorQa?"program-jsx-experiment":treeAuthorQa?"program-tree-experiment":bodyAuthorQa?"program-body-experiment":undefined;
const qaProgramPrompt=fleetMode?fleetPrompt+(fleetMode==="heldout"?"补充事件：t=7，A 空闲。":""):authorQa?"请在回答中直接提供能操作的交互式可视化，用按钮和滑块调整谢尔宾斯基三角形递归层数（0–3层），图形与数量实时联动。数据为虚构教学示例，不读取简历、不读取个人记忆、不联网、不调用工具。":programQaPrompt;
const motionName=process.env.BM_PROGRAM_MOTION_QA;
const motion=motionName&&Object.hasOwn(motionFixtures,motionName)?motionFixtures[motionName]:undefined;
const missingWasmMode=process.env.BM_PROGRAM_MISSING_WASM;
const missingWasm=missingWasmMode==="1"||missingWasmMode==="html";
if(motionName&&!motion)throw Error("BM_PROGRAM_MOTION_QA must be oscillator or projectile");
if(motion&&localProgramQa&&isElectron)throw Error("local runtime remains developer Web-only; run packaged smoke with BM_PROGRAM_LOCAL_QA=0");
if(missingWasm&&(!motion||!localProgramQa))throw Error("missing WASM is a separate local motion negative case");
const programQa=process.env.BM_PROGRAM_QA==="1"||localProgramQa||Boolean(motion);
const programReplay=process.env.BM_PROGRAM_REPLAY_DRAFT?JSON.parse(fs.readFileSync(process.env.BM_PROGRAM_REPLAY_DRAFT,"utf8")):undefined;
if(authorQa&&(!localProgramQa||motion||programReplay||isElectron))throw Error("Body author QA requires isolated local program Chrome fixture");
const observedExecution=[],activeExecution=new Set();
let motionProviderDone=false,blockedWasm=0;
const barrier=()=>{let open;const promise=new Promise(resolve=>{open=resolve;});return {open,promise};};
const secondBlock=barrier(), terminalBlock=barrier();
async function waitUntil(check,timeoutMs=15000){
 const deadline=Date.now()+timeoutMs;
 while(Date.now()<deadline){const result=check();if(result)return result;await new Promise(r=>setTimeout(r,50));}
 throw Error("Timed out waiting for isolated test condition");
}
// A separate candidate build avoids overwriting the running app’s production assets.
const webDistDir = process.env.BM_PROGRESSIVE_WEB_DIST ?? path.join(rootDir, "apps", "web", "dist");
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
  ".wasm": "application/wasm",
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
  const realDist = localProgramQa?undefined:fs.realpathSync(distDir);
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
          const stream=Readable.fromWeb(upstream.body);
          if(multi&&/\/tasks\/[^/]+\/stream$/u.test(targetUrl.pathname)){
            const record={after:Number(targetUrl.searchParams.get("after")??0),frames:[],res};
            observedExecution.push(record);activeExecution.add(record);let buffer="";
            stream.on("data",chunk=>{
              buffer+=Buffer.from(chunk).toString("utf8");let i;
              while((i=buffer.indexOf("\n\n"))>=0){
                const frame=buffer.slice(0,i);buffer=buffer.slice(i+2);
                const data=frame.split("\n").find(line=>line.startsWith("data: "));
                if(!data)continue;
                try{const payload=JSON.parse(data.slice(6));if(Number.isInteger(payload.seq))record.frames.push({seq:payload.seq,type:payload.type,status:payload.type==="reply_block_progress"?payload.status:undefined,blockIndex:payload.type==="reply_block_progress"?payload.blockIndex:undefined,attemptId:payload.type==="reply_block_progress"?payload.attemptId:undefined});}catch{}
              }
            });
            try{await pipeline(stream,res);}finally{activeExecution.delete(record);}
          }else await pipeline(stream,res);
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
    if(localProgramQa){
      // Existing real Vite UI behind a disposable origin. No live Agent/Job
      // API calls or private paths forwarded to the user's dev server.
      const webRoot=path.join(rootDir,"apps/web"),publicRoot=path.join(webRoot,"public");
      const decoded=decodeURIComponent(reqPath);
      const abs=decoded.startsWith("/@fs/")?path.resolve("/"+decoded.slice(5)):undefined;
      const allowedFs=abs&&[path.join(rootDir,"packages"),path.join(rootDir,"node_modules"),path.join(webRoot,"src"),path.join(webRoot,"node_modules"),path.join(rootDir,"extensions/siwc-react/dist"),publicRoot].some(prefix=>abs.startsWith(prefix+"/"));
      const publicFile=path.resolve(publicRoot,"."+decoded);
      const trackedGeography=abs&&["config/geography/china-administrative/text-aliases.json","config/geography/china-administrative/catalog.json","config/geography/china-administrative/source-manifest.json","config/geography/countries.json"].some(file=>abs===path.join(rootDir,file));
      const permitted=reqPath==="/"||reqPath==="/@react-refresh"||trackedGeography||/^\/(?:src|node_modules|@vite|@id)\//.test(reqPath)||allowedFs||publicFile.startsWith(publicRoot+"/")&&fs.existsSync(publicFile);
      if(!["GET","HEAD"].includes(req.method??"")||!permitted){console.log("QA_DEV_BLOCKED",reqPath.slice(0,160));res.writeHead(404);res.end();return;}
      try{
        const source=await fetch("http://localhost:5173"+rawUrl,{method:req.method,redirect:"manual",signal:AbortSignal.timeout(15000)});
        const headers={};source.headers.forEach((value,key)=>{if(!["transfer-encoding","content-encoding","content-length","set-cookie","location"].includes(key))headers[key]=value;});
        if(source.status>=300&&source.status<400){res.writeHead(404);res.end();return;}
        res.writeHead(source.status,headers);
        if(source.body)await pipeline(Readable.fromWeb(source.body),res);else res.end();
      }catch{if(!res.headersSent)res.writeHead(502);res.end();}
      return;
    }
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

const fixtureMode=true;
const model = fixtureMode?(programQa?(regionAuthorQa?'synthetic-cloud-region-fixture:latest':jsxAuthorQa?'synthetic-cloud-jsx-fixture:latest':treeAuthorQa?'synthetic-cloud-tree-fixture:latest':bodyAuthorQa?'synthetic-cloud-body-fixture:latest':programReplay?'astra-g1-recorded-replay:latest':motion?'program-motion-fixture:latest':'program-fixture:latest'):composition?'composition-fixture:latest':'simulation-fixture:latest'):(process.env.BM_UI_MODEL ?? 'betterme-eval-gemma4-e2b-ctx65536-20261112:latest');
let fixture;let providerOrigin='http://127.0.0.1:11434';let fixtureCalls=0,compositionReplyCount=0;
if(fixtureMode){
 const port=await allocatePort(); providerOrigin='http://127.0.0.1:'+port;
 const scenes={
  tank:{kind:'simulation',title:'水箱容量 · 动态推演',steps:10,stepLabel:'轮次',assumptions:'教学假设：容量100L；初始0L；每轮流入q升，不考虑外流。',inputs:[{id:'q',label:'每轮流入',min:1,max:10,defaultValue:3,step:1,unit:'L'}],state:[{id:'water',initial:'0',next:'min(100,water+q)'}],metrics:[{id:'waterMetric',label:'当前水量',formula:'water',unit:'L',tone:'info'},{id:'space',label:'剩余容量',formula:'100-water',unit:'L'}],scene:[{id:'outline',kind:'rect',x:20,y:10,width:60,height:80,tone:'neutral'},{id:'filled',kind:'rect',x:22,y:'88-water*0.76',width:56,height:'water*0.76',tone:'info'},{id:'txt',kind:'text',x:24,y:7,label:'容量 100L'},{id:'current',kind:'text',x:25,y:96,label:'水量',value:'water',unit:'L'}],charts:[{title:'水量演进',metrics:['waterMetric']}]},
  queue:{kind:'simulation',title:'工单排队 · 动态推演',steps:8,stepLabel:'轮次',assumptions:'虚构：初始3单，每轮到达量可变、处理1单。',inputs:[{id:'arrival',label:'每轮进入',min:1,max:5,defaultValue:2,step:1}],state:[{id:'q',initial:'3',next:'max(0,q+arrival-1)'}],metrics:[{id:'backlog',label:'积压工单',formula:'q',unit:'单',tone:'warning'}],scene:[{id:'road',kind:'rect',x:5,y:30,width:90,height:20,tone:'neutral'},{id:'queue',kind:'rect',x:5,y:30,width:'min(90,q*3)',height:20,tone:'warning'},{id:'station',kind:'circle',x:90,y:70,radius:7,tone:'success',label:'处理'},{id:'label',kind:'text',x:5,y:25,label:'当前待处理',value:'q',unit:'单'}],charts:[{title:'积压工单',metrics:['backlog']}]},
  cache:{kind:'simulation',title:'前缀缓存与上下文压缩',steps:18,stepLabel:'轮次',assumptions:'教学假设：20k初始、12k增量，触阈值压缩为50k。费用仅为自定义假设：普通0.003美元/k，缓存0.0003美元/k；非供应商真实报价或真实缓存测量。',inputs:[{id:'threshold',label:'压缩阈值',min:100,max:180,defaultValue:180,step:10,unit:'k'},{id:'mode',label:'前缀策略',min:0,max:2,defaultValue:0,options:[{label:'追加 + 压缩',value:0},{label:'滑动窗口',value:1},{label:'改写前缀',value:2}]}],state:[{id:'used',initial:'20',next:'choose(eq(mode,1),min(threshold,used+12),choose(gte(used+12,threshold),50,used+12))'},{id:'cost',initial:'0',next:'cost+choose(eq(mode,0),used*0.0003+12*0.003,(used+12)*0.003)'},{id:'baseline',initial:'0',next:'baseline+(used+12)*0.003'}],metrics:[{id:'context',label:'上下文占用',formula:'used',unit:'k',tone:'success'},{id:'ratio',label:'容量占用',formula:'used/200*100',unit:'%',tone:'info'},{id:'actualCost',label:'累计假设费用',formula:'cost',unit:'$',tone:'accent'},{id:'baseCost',label:'无缓存基准',formula:'baseline',unit:'$',tone:'warning'}],scene:[{id:'capacity',kind:'rect',x:4,y:40,width:92,height:15,tone:'neutral'},{id:'cached',kind:'rect',x:4,y:40,width:'choose(eq(mode,0),max(0,used-12),0)*0.46',height:15,tone:'success'},{id:'written',kind:'rect',x:'4+choose(eq(mode,0),max(0,used-12),0)*0.46',y:40,width:'choose(eq(mode,0),min(12,used),used)*0.46',height:15,tone:'info'},{id:'line',kind:'line',x:'4+threshold*0.46',y:25,x2:'4+threshold*0.46',y2:65,tone:'warning'},{id:'lineText',kind:'text',x:'min(77,4+threshold*0.46)',y:22,label:'压缩线'},{id:'title',kind:'text',x:4,y:35,label:'已占用',value:'used',unit:'k'},{id:'origin',kind:'text',x:4,y:62,label:'0k'},{id:'end',kind:'text',x:87,y:62,label:'200k'},{id:'legend',kind:'text',x:4,y:74,label:'绿色：假设缓存  蓝色：写入/重算'}],charts:[{title:'上下文占用趋势',metrics:['context']},{title:'累计假设费用对比',metrics:['actualCost','baseCost']}]}
 };
 fixture=http.createServer(async(req,res)=>{
  res.setHeader('Access-Control-Allow-Origin','*');res.setHeader('Access-Control-Allow-Methods','GET,POST,OPTIONS');res.setHeader('Access-Control-Allow-Headers','*');
  if(req.method==='OPTIONS'){res.end();return;}
  if(req.method==='GET'){res.setHeader('Content-Type','application/json');res.end(JSON.stringify(req.url.includes('/v1/models')?{object:'list',data:[{id:model,object:'model'}]}:{models:[{name:model,model,context_length:8192,runner:'llamacpp'}]}));return;}
  let body='';for await(const chunk of req)body+=chunk;
  const request=JSON.parse(body||'{}');
  if(req.url.includes('/api/show')){res.setHeader('Content-Type','application/json');res.end(JSON.stringify({model_info:{'general.architecture':'fixture','fixture.context_length':65536},parameters:'num_ctx 65536'}));return;}
  if(!req.url.includes('/api/chat')&&!req.url.includes('/v1/chat/completions')){res.writeHead(400,{'Content-Type':'application/json'});res.end(JSON.stringify({error:'Unsupported synthetic fixture route'}));return;}
  fixtureCalls++;
  // Planner and reply are different Host-selected protocols. Follow the
  // actual schema (not a guessed call count) and return an intent receipt
  // whenever the planner requests one; a reply cannot validate as an intent.
  const schemaName=request.response_format?.json_schema?.name??"";
  const schema=request.response_format?.json_schema?.schema??request.format??{};
  // OpenAI-compatible providers can transport the selected intent protocol
  // as system instructions rather than response_format. Only the explicit
  // Host planner markers count, not any occurrence in the user's question.
  const systemMessages=(request.messages??[]).filter(message=>message.role==="system"||message.role==="developer").map(message=>typeof message.content==="string"?message.content:JSON.stringify(message.content)).join("\n");
  const plannerPayload=(request.messages??[]).some(message=>{
    if(message.role!=="user"||typeof message.content!=="string")return false;
    try{const data=JSON.parse(message.content);return Boolean(data&&typeof data==="object"&&Object.hasOwn(data,"available")&&Object.hasOwn(data,"latestRequest")&&Object.hasOwn(data,"loadedSkills"));}catch{return false;}
  });
  const plannerMarker=systemMessages.includes("你还没有权限执行、生成成品或与用户直接交谈")||systemMessages.includes("按 latestRequest 分类")||plannerPayload;
  const isIntent=schemaName==="chat_intent"||Boolean(schema.properties?.operation&&schema.properties?.action)||plannerMarker;
  const invalid={kind:"calculator",title:"无效独立块",inputs:[{id:"x",label:"X",min:0,max:5,defaultValue:2}],outputs:[{label:"非法变量",formula:"unknown*2"}]};
  const scene=composition&&!isIntent?compositionQaScenes[compositionReplyCount++]:undefined;
  if(composition&&!isIntent&&!scene){res.writeHead(400);res.end(JSON.stringify({error:"Unexpected extra composition generation"}));return;}
  const localDraft=localProgramQa?{...programQaDraft,source:programQaDraft.source.replace("({state,event})=>{","({state,event})=>{if([typeof fetch,typeof XMLHttpRequest,typeof WebSocket,typeof Worker,typeof document,typeof window,typeof process,typeof require,typeof localStorage,typeof indexedDB,typeof postMessage].some(value=>value!==\"undefined\"))throw Error(\"unexpected ambient host capability\");")}:programQaDraft;
  const reply=motion?{kind:"reply",content:"以下为隔离的虚构机制验证，不是商业模型输出。",blocks:[motion.draft]}:programQa?{kind:"reply",content:programReplay?"以下为此前真实模型生成的已封存公开教学程序的隔离重放；本轮没有调用商业模型。":"以下为虚构教学演示。递归层数改变时，由隔离计算产生新的三角形序列。",blocks:[programReplay?.draft??localDraft]}:{kind:'reply',content:composition?'以下为虚构数据与本地互动演示。':'下面是可操作的教学模拟，参数调整在本地计算。',blocks:scene?[scene.block]:multi?[scenes.tank,invalid]:[scenes.tank]};
  if(authorQa){
    const advertised=systemMessages.includes(regionAuthorQa?"independent closed frames":jsxAuthorQa?"lowercase catalog JSX":treeAuthorQa?"tree is a nested tree":"body is only the synchronous JavaScript function body");
    if(isIntent||!advertised){
      console.log("AUTHOR_PROTOCOL_REJECTED",JSON.stringify({isIntent,schemaName,authorQa,advertised}));
      res.writeHead(400,{"Content-Type":"application/json"});res.end(JSON.stringify({error:"Expected isolated body author protocol"}));return;
    }
    const {source,...fields}=localDraft;
    const body=source.slice(source.indexOf("=>{")+3,-1);
    const recursiveCalculation=body.slice(0,body.indexOf("return {state:{level},view:"));
    const treeBody=recursiveCalculation+`return {state:{level},tree:{kind:'stack',direction:'column',children:[
      {kind:'text',variant:'heading',text:'每一层都保留三个子三角形'},
      {kind:'grid',columns:2,children:[{kind:'metric',key:'level',label:'递归层数',value:String(level)},{kind:'metric',key:'count',label:'三角形数量',value:String(triangles.length)}]},
      {kind:'scene',key:'canvas',label:'谢尔宾斯基分形',draw:{viewBox:[0,0,100,96],commands:triangles.map(points=>({kind:'polygon',points,fill:'#16a34a',stroke:'#15803d'}))}},
      {kind:'slider',key:'depth',label:'递归层数',min:0,max:3,step:1,value:level},
      {kind:'stack',direction:'row',children:[{kind:'button',key:'next',label:'下一层',tone:'accent',disabled:level===3},{kind:'button',key:'reset',label:'重置',disabled:level===0}]},
      {kind:'text',variant:'caption',text:'图形与数量共用同一递归计算。'}
    ]}};`;
    const jsxBody=recursiveCalculation+`return {state:{level},tree:<stack direction="column">
      <text variant="heading" text="每一层都保留三个子三角形"/>
      <grid columns={2}><metric key="level" label="递归层数" value={String(level)}/><metric key="count" label="三角形数量" value={String(triangles.length)}/></grid>
      <scene key="canvas" label="谢尔宾斯基分形" draw={{viewBox:[0,0,100,96],commands:triangles.map(points=>({kind:'polygon',points,fill:'#16a34a',stroke:'#15803d'}))}}/>
      <slider key="depth" label="递归层数" min={0} max={3} step={1} value={level}/>
      <stack direction="row"><button key="next" label="下一层" tone="accent" disabled={level===3}/><button key="reset" label="重置" disabled={level===0}/></stack>
      <text variant="caption" text="图形与数量共用同一递归计算。"/>
    </stack>};`;
    if(fleetMode){
      reply.content="以下为虚构车队回放机制验证，不是商业模型输出。";reply.blocks=fleetFixture(fleetMode==="heldout");
    }else if(regionAuthorQa){
      const reducer=body.slice(0,body.indexOf("const triangles=[]"))+"return {level};";
      const view="const level=state.level;"+jsxBody.slice(jsxBody.indexOf("const triangles=[]")).replace("return {state:{level},tree:","return ").replace("</stack>};","</stack>;");
      reply.blocks=[{kind:"programRegionRoot",key:"primary",title:fields.title,runtime:fields.runtime,initialStateJson:fields.initialStateJson,reducer,view},
        {kind:"programRegion",key:"detail",view:`return <stack direction="column"><metric key="next-count" label="下一层预计三角形数" value={String(Math.pow(3,state.level+1))}/><text variant="caption" text="此区域与主画布共享当前递归层数。"/></stack>;`}];
    }else reply.blocks=[{...fields,body:jsxAuthorQa?jsxBody:treeAuthorQa?treeBody:body}];
  }
  const content=isIntent?JSON.stringify({operation:"对话交互",action:"text",question:"",skills:[],count:0,languages:[],criteria:[],topics:[],layout:"without_headings"})
    :JSON.stringify(reply);
  async function streamReply(send){
   if(regionAuthorQa&&!isIntent){
     send('{"kind":"reply","blocks":['+JSON.stringify(reply.blocks[0])+',');console.log("PROGRAM_REGION_ROOT_SENT");
     await Promise.race([secondBlock.promise,new Promise(ok=>setTimeout(ok,25000))]);
     send(JSON.stringify(reply.blocks[1]));console.log("PROGRAM_REGION_APPEND_SENT");
     await Promise.race([terminalBlock.promise,new Promise(ok=>setTimeout(ok,25000))]);
     send('],"content":'+JSON.stringify(reply.content)+'}');return;
   }
   if(localProgramQa&&!isIntent){
     send(content.slice(0,-2));console.log("PROGRAM_CANDIDATE_SENT");
     await Promise.race([terminalBlock.promise,new Promise(ok=>setTimeout(ok,25000))]);
     if(motion)motionProviderDone=true;
     send(content.slice(-2));return;
   }
   if(composition||programQa){send(content.slice(0,-2));await new Promise(ok=>setTimeout(ok,350));send(content.slice(-2));return;}
   if(!multi||isIntent){send(content.slice(0,-2));console.log('EARLY BLOCK SENT');await new Promise(ok=>setTimeout(ok,8000));send(content.slice(-2));return;}
   send(JSON.stringify({...reply,blocks:[scenes.tank]}).slice(0,-2));console.log("EARLY BLOCK SENT");
   await Promise.race([secondBlock.promise,new Promise(ok=>setTimeout(ok,20000))]);
   send(","+JSON.stringify(invalid));console.log("INVALID BLOCK SENT");
   await Promise.race([terminalBlock.promise,new Promise(ok=>setTimeout(ok,20000))]);
   send("]}");
  }
  console.log("FIXTURE_DISPATCH",JSON.stringify({path:req.url,stream:request.stream===true,schemaName,isIntent}));
  if(req.url.includes('/api/chat')){
   if(request.stream){res.setHeader('Content-Type','application/x-ndjson');res.flushHeaders();await streamReply(delta=>res.write(JSON.stringify({done:false,message:{content:delta}})+'\n'));res.end(JSON.stringify({done:true,done_reason:'stop',message:{content:''},eval_count:350,prompt_eval_count:100})+'\n');}
   else {res.setHeader('Content-Type','application/json');res.end(JSON.stringify({done:true,done_reason:'stop',message:{content},eval_count:350,prompt_eval_count:100}));}
  }else if(request.stream){res.setHeader('Content-Type','text/event-stream');res.flushHeaders();
 const frame=(delta,reason=null)=>'data: '+JSON.stringify({id:'simulation-fixture',object:'chat.completion.chunk',created:1,model,choices:[{index:0,delta:{content:delta},finish_reason:reason}]})+'\n\n';
 await streamReply(delta=>res.write(frame(delta)));
 res.write(frame('', 'stop'));res.end('data: [DONE]\n\n');
 }else{res.setHeader('Content-Type','application/json');res.end(JSON.stringify({id:'simulation-fixture',choices:[{index:0,finish_reason:'stop',message:{role:'assistant',content}}]}));}
 }); await new Promise(ok=>fixture.listen(port,'127.0.0.1',ok));
}
const out = await fsp.mkdtemp('/tmp/bm-progressive-evidence-');
console.log('OUTPUT',out);
const tempDir = await fsp.mkdtemp('/tmp/bm-actual-chat-data-');
const agentPort = await allocatePort(), gatewayPort = await allocatePort();
const origin = `http://127.0.0.1:${gatewayPort}`, agentOrigin = `http://127.0.0.1:${agentPort}`, token='better-me-agent-token';
const logs=[];
// Production Host routes/adapters; only the isolated credential encryption
// backend and checkpoint storage are synthetic. Never depend on the user's
// system Keychain, or weaken the real application's fail-closed policy.
const hostSource=`
import { createAgentServer } from ${JSON.stringify(pathToFileURL(path.join(agentHostDir,"src/server.ts")).href)};
import { createTestCredentialEncryption } from ${JSON.stringify(pathToFileURL(path.join(agentHostDir,"src/chatgpt/credential-encryption.ts")).href)};
import { MemorySaver } from "@langchain/langgraph";
import path from "node:path";
const root=process.env.HOME;
const server=createAgentServer({host:"127.0.0.1",port:${agentPort},authToken:${JSON.stringify(token)},allowedOrigins:[${JSON.stringify(origin)}],
 identityDirectory:path.join(root,"accounts"),runsDirectory:path.join(root,"runs"),understandingDirectory:path.join(root,"understanding"),
 checkpointer:new MemorySaver(),sourceCredentialEncryption:createTestCredentialEncryption(),pricingSyncEnabled:false,runtimeDefinitions:[]});
let stopping=false;
function stop(){if(stopping)return;stopping=true;const guard=setTimeout(()=>process.exit(0),5000);guard.unref();server.close(()=>{clearTimeout(guard);process.exit(0);});}
process.once("SIGTERM",stop);process.once("SIGINT",stop);
`;
const child=spawn(process.execPath,['--import',createRequire(path.join(agentHostDir,'package.json')).resolve('tsx'),'--input-type=module','--eval',hostSource],{cwd:agentHostDir,env:{PATH:process.env.PATH,HOME:tempDir,TMPDIR:tempDir,LANG:'en_US.UTF-8',NODE_ENV:'test',BETTERME_AUTH_MODE:'local',BETTERME_DIRECT_FREE_CHAT:'1',BETTERME_NATIVE_CHAT_MESSAGES:'1',...(authorQa?{BETTERME_CLOUD_UI_AUTHOR_PROFILE:authorQa}:{})},stdio:['ignore','pipe','pipe']});
child.stdout.on('data',d=>logs.push(String(d))); child.stderr.on('data',d=>logs.push(String(d)));
const gateway=createStaticAndProxyGateway(webDistDir,agentOrigin); await new Promise((ok,err)=>{gateway.once('error',err); gateway.listen(gatewayPort,'127.0.0.1',ok)});
let browser,page;let errors=[];let passed=false;
const snap=async(name)=>{await page.screenshot({path:path.join(out,name+'.png'),animations:'disabled'}); console.log('SCREEN',name);};
const revealDock=async()=>{const {width,height}=await page.evaluate(()=>({width:window.innerWidth,height:window.innerHeight}));await page.mouse.move(width/2,height/2);await page.mouse.move(width/2,height-3);await page.waitForTimeout(500);};
async function runCompositionQa(){
 assert.ok(!isElectron,"composition responsive pass uses isolated Chrome viewport control");
 const records=[],taskPosts=[];
 page.on('request',r=>{if(r.method()==='POST'&&r.url().includes('/api/v1/agent/tasks'))taskPosts.push(r.url());});
 const composer=page.locator('textarea[aria-label="发送给 Agent"]');
 async function ensureCompanion(){
  if(!await composer.isVisible()){
   await revealDock();
   const open=page.getByRole('button',{name:'切换 BetterMe Agent 伴写助手栏'});
   if(await open.isVisible())await open.click({timeout:10000});
   const tab=page.getByRole('tab',{name:'伴写对话'});
   if(await tab.isVisible())await tab.click();
  }
  const free=page.getByRole('group',{name:'对话上下文'}).getByRole('button',{name:'自由对话'});
  if(await free.isVisible()&&(!await composer.isVisible()||(await free.getAttribute('aria-pressed'))!=='true'))await free.click();
  await composer.waitFor({state:'visible',timeout:15000});
 }
 async function resize(width){
  await page.setViewportSize({width,height:width===1440?1000:900});
  await ensureCompanion();
  if(width===1440){
   const resizer=page.getByRole('separator',{name:'调节 Agent 面板宽度'});
   if(await resizer.isVisible()){await resizer.focus();await resizer.press('End');}
  }
  await page.waitForTimeout(400);
 }
 async function theme(mode){
  if(await page.locator("html").getAttribute("data-theme")===mode)return;
  const settings=page.locator('button[aria-label="打开系统设置"]');
  if(!await settings.isVisible()){
   const collapse=page.getByRole('button',{name:'收起 BetterMe Agent'});
   if(await collapse.isVisible())await collapse.click();
   else {
     const close=page.getByRole('button',{name:'关闭 Agent 伴侣'});
     if(await close.isVisible())await close.click();
   }
  }
  await settings.click({timeout:10000});
  await page.locator('nav[aria-label="设置分类"] button:has-text("外观")').click();
  await page.getByRole('group',{name:'界面主题'}).getByRole('button',{name:mode==='dark'?'深色':'浅色',exact:true}).click();
  await page.waitForFunction(expected=>document.documentElement.dataset.theme===expected,mode);
  await page.locator('.os-settings-window .os-traffic button').first().click();
  await ensureCompanion();
  const resizer=page.getByRole('separator',{name:'调节 Agent 面板宽度'});
  if(await resizer.isVisible()){await resizer.focus();await resizer.press('End');}
 }
 const cardFor=scene=>page.locator('section[data-block-kind="composition"][data-block-status="ready"]').filter({has:page.getByRole('heading',{name:scene.block.title,exact:true})});
 async function capture(card,sceneIndex,width,mode){
  await card.scrollIntoViewIfNeeded();
  const state=await card.evaluate(el=>{
   const body=el.querySelector('.bm-compose-body'),bounds=body.getBoundingClientRect(),style=getComputedStyle(body);
   const bodyContentWidth=bounds.width-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight);
   const grids=[...body.querySelectorAll('.bm-compose-grid')].map(grid=>({width:grid.clientWidth,scrollWidth:grid.scrollWidth,columns:getComputedStyle(grid).gridTemplateColumns.trim().split(/\s+/).length,requested: Number(grid.className.match(/bm-compose-cols-(\d)/)?.[1]??2)}));
   return {width:innerWidth,bodyContentWidth,bodyWidth:body.clientWidth,bodyScroll:body.scrollWidth,grid:grids,theme:document.documentElement.dataset.theme,dark:el.classList.contains('is-dark'),surface:getComputedStyle(el).backgroundColor,overflowing:[...body.querySelectorAll('.bm-compose-node')].filter(node=>node.clientWidth>0&&node.scrollWidth>node.clientWidth+2).map(node=>node.dataset.compositionNode)};
  });
  assert.equal(state.width,width);assert.equal(state.theme,mode);assert.equal(state.dark,mode==='dark');
  assert.ok(state.bodyScroll<=state.bodyWidth+2,'composition body must not horizontally overflow: '+JSON.stringify(state));
  assert.deepEqual(state.overflowing,[],'composition nodes must stay within allocated width');
  if(mode==='dark')assert.equal(state.surface,'rgb(10, 10, 10)','composition uses Obsidian surface');
  for(const grid of state.grid){
   assert.ok(grid.scrollWidth<=grid.width+2,'grid horizontal overflow');
   const expected=state.bodyContentWidth<=360?1:state.bodyContentWidth<=520?Math.min(grid.requested,2):grid.requested;
   assert.equal(grid.columns,expected,'grid responsive column count');
  }
  const filename=`composition-${sceneIndex+1}-${mode}-${width}`;
  await card.screenshot({path:path.join(out,filename+'.png'),animations:'disabled'});
  if(width===1440)await snap(filename+'-full');
  records.push({scene:sceneIndex+1,width,mode,...state});
  console.log('COMPOSITION_LAYOUT',JSON.stringify(records.at(-1)));
 }
 for(const [index,scene] of compositionQaScenes.entries()){
  await resize(1440);await theme('light');
  const priorCalls=fixtureCalls,priorPosts=taskPosts.length;
  await composer.fill(scene.prompt);await composer.press('Enter');
  const card=cardFor(scene);await card.waitFor({state:'visible',timeout:45000});
  await page.getByTestId('agent-companion-live-stream').waitFor({state:'hidden',timeout:15000});
  const metric=card.locator(`[data-composition-metric="${scene.metric}"] strong`);
  const shape=card.locator(`[data-composition-shape="${scene.shape}"]`);
  assert.equal(await metric.innerText(),scene.before);assert.equal(await shape.getAttribute(scene.attribute),scene.shapeBefore);
  const generatedCalls=fixtureCalls,generatedPosts=taskPosts.length;
  assert.ok(generatedCalls>priorCalls&&generatedCalls-priorCalls<=2);assert.ok(generatedPosts>priorPosts);
  await card.getByRole('button',{name:scene.click,exact:true}).click();
  assert.equal(await metric.innerText(),scene.after);assert.equal(await shape.getAttribute(scene.attribute),scene.shapeAfter);
  await capture(card,index,1440,'light');
  await theme('dark');await capture(card,index,1440,'dark');
  await resize(640);await capture(card,index,640,'dark');
  await resize(390);await capture(card,index,390,'dark');
  assert.equal(await metric.innerText(),scene.after);assert.equal(await shape.getAttribute(scene.attribute),scene.shapeAfter);
  assert.equal(taskPosts.length,generatedPosts,'local controls/appearance/viewport must not create or restart tasks');
  assert.equal(fixtureCalls,generatedCalls,'local controls and responsive layout must not call the model');
 }
 assert.equal(compositionReplyCount,2);assert.equal(errors.length,0);
 await fsp.writeFile(path.join(out,'composition-qa-report.json'),JSON.stringify({synthetic:true,fixtureCalls,taskPosts:taskPosts.length,compositionReplyCount,pageErrors:errors.length,layouts:records},null,2));
 passed=true;console.log('COMPOSITION_QA_PASS',JSON.stringify({scenes:2,layouts:records.length,fixtureCalls,taskPosts:taskPosts.length,localExtraRequests:0,pageErrors:errors.length}));
}

async function runProgramQa(){
 assert.ok(!isElectron,"program responsive checks use Chrome viewport");
 const recorded=[],programPosts=[],taskPosts=[];
 page.on("request",req=>{
   if(req.method()!=="POST"||!req.url().includes("/api/v1/agent/tasks"))return;
   if(req.url().endsWith("/program-ui"))programPosts.push(req);
   else taskPosts.push(req.url());
 });
 const composer=page.locator('textarea[aria-label="发送给 Agent"]');
 const card=page.locator('section[data-block-kind="program"][data-block-status="ready"]').last();
 const scene=card.locator("[data-program-validation]");
 async function ensureCompanion(){
   const free=()=>page.getByRole("group",{name:"对话上下文"}).getByRole("button",{name:"自由对话"});
   if(!await composer.isVisible()){
     const visibleFree=free();
     if(!await visibleFree.isVisible()){
       await revealDock();
       const open=page.getByRole("button",{name:"切换 BetterMe Agent 伴写助手栏"});
       if(await open.isVisible())await open.click({timeout:10000});
       const tab=page.getByRole("tab",{name:"伴写对话"});if(await tab.isVisible())await tab.click();
     }
     if(await free().isVisible())await free().click();
   }
   await composer.waitFor({state:"visible",timeout:15000});
 }
 async function viewport(width){
   await page.setViewportSize({width,height:width===1440?(programReplay?1600:1000):900});await ensureCompanion();
   if(width===1440){const resizer=page.getByRole("separator",{name:"调节 Agent 面板宽度"});if(await resizer.isVisible()){await resizer.focus();await resizer.press("End");}}
   await page.waitForTimeout(400);
 }
 async function theme(mode){
   if(await page.locator("html").getAttribute("data-theme")===mode)return;
   const settings=page.locator('button[aria-label="打开系统设置"]');
   if(!await settings.isVisible()){
     const collapse=page.getByRole("button",{name:"收起 BetterMe Agent"});
     if(await collapse.isVisible())await collapse.click();
   }
   await settings.click({timeout:10000});
   await page.locator('nav[aria-label="设置分类"] button:has-text("外观")').click();
   await page.getByRole("group",{name:"界面主题"}).getByRole("button",{name:mode==="dark"?"深色":"浅色",exact:true}).click();
   await page.waitForFunction(expected=>document.documentElement.dataset.theme===expected,mode);
   await page.locator(".os-settings-window .os-traffic button").first().click();
   await ensureCompanion();await viewport(1440);
 }
 async function verify(seq,level,n){
   await card.locator(`[data-program-sequence="${seq}"]`).waitFor({state:"visible",timeout:20000});
   assert.equal(await card.locator('[data-program-node="level"] strong').innerText(),String(level));
   assert.equal(await card.locator('[data-program-node="count"] strong').innerText(),String(n));
   assert.equal(await card.locator('polygon[data-program-shape]').count(),n);
   assert.equal(await card.getByRole('slider',{name:"递归层数"}).inputValue(),String(level));
   const polygons=await card.locator('polygon[data-program-shape]').evaluateAll(nodes=>nodes.map(node=>node.getAttribute("points")));
   assert.equal(new Set(polygons).size,n,"recursive geometry must be distinct");
   assert.ok(polygons.every(p=>p?.split(" ").length===3),"all projected leaf polygons are triangles");
   const metricPixels=polygons.map(points=>points.split(" ").map(coord=>coord.split(",").map(Number))).map(([a,b,c])=>Math.abs(a[0]*(b[1]-c[1])+b[0]*(c[1]-a[1])+c[0]*(a[1]-b[1]))/2);
   const area=metricPixels.reduce((sum,value)=>sum+value,0);
   assert.ok(Math.abs(area-3360*(0.75**level))<0.1,"actual SVG leaf triangle areas must follow the fractal");
   recorded.push({sequence:seq,level,triangles:n,area});
   console.log("PROGRAM_GEOMETRY",JSON.stringify(recorded.at(-1)));
 }
 async function capture(name,width){
   await card.scrollIntoViewIfNeeded();
   const layout=await card.evaluate(el=>{
     const overlaps=[];
     for(const column of el.querySelectorAll(".bm-program-column")){
       const children=[...column.children].filter(node=>node.hasAttribute("data-program-node"));
       for(let i=1;i<children.length;i++){
         const previous=children[i-1],next=children[i],a=previous.getBoundingClientRect(),b=next.getBoundingClientRect();
         if(b.top<a.bottom-1)overlaps.push({before:previous.dataset.programNode,after:next.dataset.programNode,pixels:a.bottom-b.top});
       }
     }
     const figures=[...el.querySelectorAll(".bm-program-scene")].map(figure=>{
       const frame=figure.getBoundingClientRect(),svg=figure.querySelector("svg").getBoundingClientRect();
       const parent=figure.closest(".bm-program-node")?.getBoundingClientRect();
       return {label:figure.querySelector("figcaption")?.textContent,height:svg.height,figureHeight:frame.height,contained:svg.top>=frame.top-1&&svg.bottom<=frame.bottom+1&&(!parent||frame.bottom<=parent.bottom+1)};
     });
     return {width:innerWidth,cardWidth:el.clientWidth,cardScroll:el.scrollWidth,nodes:[...el.querySelectorAll(".bm-program-node")].filter(node=>node.clientWidth>0&&node.scrollWidth>node.clientWidth+2).map(node=>node.dataset.programNode),theme:document.documentElement.dataset.theme,overlaps,figures};
   });
   assert.equal(layout.width,width);assert.ok(layout.cardScroll<=layout.cardWidth+2);assert.deepEqual(layout.nodes,[]);
   assert.deepEqual(layout.overlaps,[],"program stack siblings must not overlap");
   assert.ok(layout.figures.every(figure=>figure.contained),"SVG viewports must reserve their full height in flow");
   await card.screenshot({path:path.join(out,name+".png"),animations:"disabled"});
   if(width===1440)await snap(name+"-full");
   // A tall reply is deliberately scrollable. Full-card capture can include
   // the sticky companion toolbar/composer; also capture the whole drawing in
   // its actual scrolled viewport, proving the figure is not visually covered.
   const figures=card.locator(".bm-program-scene"),visibility=[];
   for(let i=0;i<await figures.count();i++){
     const figure=figures.nth(i);
     await figure.evaluate(el=>el.scrollIntoView({block:"center",inline:"nearest",behavior:"instant"}));
     await page.waitForTimeout(250);
     const svg=figure.locator("svg");
     const visible=await svg.evaluate(el=>{
       const r=el.getBoundingClientRect();
       return [[r.left+r.width/2,r.top+4],[r.left+r.width/2,r.bottom-4],[r.left+4,r.top+r.height/2],[r.right-4,r.top+r.height/2]].every(([x,y])=>{
         const hit=document.elementFromPoint(x,y);return !!hit&&(hit===el||el.contains(hit));
       });
     });
     const filename=name+"-scene"+(i===0?"":"-"+(i+1))+".png";
     if(visible){await figure.screenshot({path:path.join(out,filename),animations:"disabled"});console.log("PROGRAM_SCENE_UNOBSCURED",filename);}
     else console.log("PROGRAM_SCENE_CAPTURE_PARTIAL",filename);
     visibility.push(visible);
   }
   console.log("PROGRAM_LAYOUT",JSON.stringify({...layout,sceneUnobscured:visibility}));return {...layout,sceneUnobscured:visibility};
 }
 await viewport(1440);await theme("light");
 if(localProgramQa){
   const reads=[],posts=[],workerErrors=[];
   page.on("request",r=>{const p=new URL(r.url()).pathname;if(p.endsWith("/program-ui-preview"))reads.push(r);if(r.method()==="POST"&&p.startsWith("/api/v1/agent/tasks"))posts.push(p);});
   page.on("console",msg=>{if(msg.type()==="error"&&/worker|wasm|content security policy/i.test(msg.text())){const detail=msg.text().slice(0,200);workerErrors.push(detail);console.log("PROGRAM_LOCAL_WORKER_ERROR",detail);}});
   page.on("response",r=>{const p=new URL(r.url()).pathname;if(p.endsWith(".wasm"))console.log("PROGRAM_LOCAL_WASM_RESPONSE",JSON.stringify({status:r.status(),type:r.headers()["content-type"]}));});
   // One monotonic browser clock. Resource responseEnd marks actual verified
   // preview retrieval, not the Host's first validation timestamp or paint.
   const browserNow=()=>page.evaluate(()=>performance.now());
   await composer.fill(qaProgramPrompt);
   await page.evaluate(()=>{performance.setResourceTimingBufferSize(4096);performance.clearResourceTimings();});
   const submitRequested=await browserNow();await composer.press("Enter");
   const live=page.getByTestId("program-local-live-preview");
   await live.waitFor({state:"visible",timeout:35000});
   const firstLiveVisibleObserved=await browserNow();
   async function previewResponseEnd(){return page.evaluate(since=>performance.getEntriesByType("resource").filter(e=>e.startTime>=since&&new URL(e.name).pathname.endsWith("/program-ui-preview")&&e.responseEnd>0).map(e=>e.responseEnd).sort((a,b)=>a-b)[0]??null,submitRequested);}
   if(fleetMode){
     const metric=(scope,key)=>scope.locator(`[data-program-node="${key}"] dd`);
     const seq=scope=>scope.locator("[data-program-sequence]");
     const waitSeq=(scope,n)=>scope.locator(`[data-program-sequence="${n}"]`).waitFor({state:"visible",timeout:6000});
     const range=live.getByRole("slider",{name:"回放时间",exact:true});
     assert.equal(await metric(live,"status").innerText(),"未知");
     const before=posts.length,modelBefore=fixtureCalls;
     const actionDispatch=await browserNow();await range.focus();await range.press("ArrowRight");await waitSeq(live,1);
     assert.equal(await metric(live,"status").innerText(),"行驶");
     const actionConfirmed=await browserNow();const firstPreviewResponseEnd=await previewResponseEnd();
     assert.ok(firstPreviewResponseEnd!==null&&firstPreviewResponseEnd>=submitRequested&&firstPreviewResponseEnd<=actionConfirmed,JSON.stringify({firstPreviewResponseEnd,submitRequested,actionConfirmed}));
     // Native keyboard input (no force or synthetic event injection).
     for(let i=0;i<6;i++){await range.press("ArrowRight");await waitSeq(live,i+2);}
     assert.equal(await range.inputValue(),"6");assert.equal(await metric(live,"status").innerText(),"等待");
     await live.getByRole("button",{name:"车辆 B",exact:true}).click();await waitSeq(live,8);
     assert.equal(await metric(live,"status").innerText(),"行驶");
     const original=await range.elementHandle();secondBlock.open();
     await metric(live,"evidence").waitFor({state:"visible",timeout:15000});
     assert.equal(await metric(live,"evidence").innerText(),"t=4s · B 行驶");assert.equal(await range.inputValue(),"6");assert.equal(await seq(live).getAttribute("data-program-sequence"),"8");
     assert.equal(await page.evaluate(el=>el.isConnected,original),true);
     await snap("fleet-region-appended");
     await live.getByRole("button",{name:"车辆 A",exact:true}).click();await waitSeq(live,9);
     assert.equal(await metric(live,"evidence").innerText(),"t=4s · A 等待");
     await range.focus();await range.press("ArrowRight");await waitSeq(live,10);
     assert.equal(await metric(live,"evidence").innerText(),fleetMode==="heldout"?"t=7s · A 空闲":"t=4s · A 等待");
     terminalBlock.open();const final=page.locator(".bm-program-host-view").last();await waitSeq(final,10);
     const terminalVisibleObserved=await browserNow();assert.equal(await metric(final,"vehicle").innerText(),"A");
     assert.equal(await metric(final,"evidence").innerText(),fleetMode==="heldout"?"t=7s · A 空闲":"t=4s · A 等待");
     const finalRange=final.getByRole("slider",{name:"回放时间",exact:true});assert.equal(await finalRange.inputValue(),"7");
     await finalRange.focus();await finalRange.press("End");await waitSeq(final,11);assert.equal(await metric(final,"evidence").innerText(),"t=9s · A 行驶");
     assert.equal(posts.length,before);assert.equal(fixtureCalls,modelBefore);assert.equal(fixtureCalls,1);assert.equal(programPosts.length,0);
     await snap("fleet-final");const timing={clock:"browser performance.now",submitRequested,firstPreviewResponseEnd,firstLiveVisibleObserved,actionDispatch,actionConfirmed,terminalVisibleObserved,confirmedBeforeTerminal:true};
     await fsp.writeFile(path.join(out,"program-local-qa-report.json"),JSON.stringify({synthetic:true,fleetMode,fixtureCalls,commercialModelCalls:0,programPosts:0,timing,errors,workerErrors},null,2));
     assert.deepEqual(workerErrors,[]);assert.deepEqual(errors,[]);passed=true;console.log("PROGRAM_FLEET_QA_PASS",JSON.stringify(timing));return;
   }
   assert.equal(await live.locator("[data-program-sequence]").getAttribute("data-program-sequence"),"0");
   const before=posts.length,modelBefore=fixtureCalls,readBefore=reads.length;
   const next=live.getByRole("button",{name:"下一层",exact:true});await next.scrollIntoViewIfNeeded();const actionDispatch=await browserNow();await next.click();
   await live.locator('[data-program-sequence="1"]').waitFor({state:"visible",timeout:6000});
   assert.match(await live.locator('[data-program-node="count"]').innerText(),/3/);
   const actionConfirmed=await browserNow(),firstPreviewResponseEnd=await previewResponseEnd();
   assert.equal(posts.length,before);assert.equal(fixtureCalls,modelBefore);assert.equal(reads.length,readBefore);
   await snap("program-live-local");
   await composer.fill("虚构下一轮草稿");await composer.evaluate(el=>{el.focus();el.setSelectionRange(2,2);});
   if(regionAuthorQa){
     const originalButton=await next.elementHandle();
     secondBlock.open();
     await live.locator('[data-program-node="next-count"] dd').waitFor({state:"visible",timeout:15000});
     assert.equal(await live.locator('[data-program-node="next-count"] dd').innerText(),"9");
     assert.equal(await live.locator("[data-program-sequence]").getAttribute("data-program-sequence"),"1");
     assert.equal(await live.locator('[data-program-node="count"] dd').innerText(),"3");
     assert.equal(await page.evaluate(el=>el.isConnected,originalButton),true,"old region must remain mounted");
     assert.deepEqual(await composer.evaluate(el=>({focused:el===document.activeElement,start:el.selectionStart})),{focused:true,start:2});
     await snap("program-region-appended");
     await next.click();await live.locator('[data-program-sequence="2"]').waitFor({state:"visible",timeout:6000});
     assert.equal(await live.locator('[data-program-node="count"] dd').innerText(),"9");
     assert.equal(await live.locator('[data-program-node="next-count"] dd').innerText(),"27");
     await composer.evaluate(el=>{el.focus();el.setSelectionRange(2,2);});
   }
   terminalBlock.open();
   const final=page.locator(".bm-program-host-view").last();await final.locator(`[data-program-sequence="${regionAuthorQa?2:1}"]`).waitFor({state:"visible",timeout:20000});
   const terminalVisibleObserved=await browserNow();
   assert.match(await final.locator('[data-program-node="count"]').innerText(),regionAuthorQa?/9/:/3/);
   if(regionAuthorQa)assert.equal(await final.locator('[data-program-node="next-count"] dd').innerText(),"27");
   const focus=await composer.evaluate(el=>({focused:el===document.activeElement,start:el.selectionStart,end:el.selectionEnd,value:el.value}));
   assert.deepEqual(focus,{focused:true,start:2,end:2,value:"虚构下一轮草稿"});
   await page.keyboard.insertText("X");assert.equal(await composer.inputValue(),"虚构X下一轮草稿");
   assert.equal(posts.length,before);assert.equal(fixtureCalls,modelBefore);assert.equal(programPosts.length,0);
   if(authorQa)assert.equal(fixtureCalls,1,"negotiated author profile uses one model dispatch");
   if(jsxAuthorQa||regionAuthorQa){
     const range=final.getByRole("slider",{name:"递归层数",exact:true});
     await range.focus();await range.press("ArrowRight");
     await final.locator(`[data-program-sequence="${regionAuthorQa?3:2}"]`).waitFor({state:"visible",timeout:6000});
     assert.match(await final.locator('[data-program-node="count"]').innerText(),regionAuthorQa?/27/:/9/);
     if(regionAuthorQa)assert.equal(await final.locator('[data-program-node="next-count"] dd').innerText(),"81");
     assert.equal(await composer.inputValue(),"虚构X下一轮草稿");
     assert.equal(fixtureCalls,1);assert.equal(programPosts.length,0);
     await snap("program-final-jsx-slider");
   }
   await snap("program-final-local-with-draft");
   await fsp.writeFile(path.join(out,"program-local-qa-report.json"),JSON.stringify({synthetic:true,authorProfile:authorQa??"canonical",fixtureCalls,previewReads:reads.length,taskPosts:posts,programPosts:programPosts.length,focus,pageErrors:errors,workerErrors,commercialModelCalls:0,timing:{clock:"browser performance.now",submitRequested,firstPreviewResponseEnd,firstLiveVisibleObserved,actionDispatch,actionConfirmed,terminalVisibleObserved,confirmedBeforeTerminal:true}},null,2));
   assert.deepEqual(workerErrors,[]);assert.deepEqual(errors,[]);passed=true;console.log("PROGRAM_LOCAL_QA_PASS");return;
 }
 await composer.fill(qaProgramPrompt);await composer.press("Enter");
 await card.waitFor({state:"visible",timeout:60000});
 await page.getByTestId("agent-companion-live-stream").waitFor({state:"hidden",timeout:15000});
 if(programReplay){
   const originalHash=createHash("sha256").update(programReplay.draft.source).digest("hex");
   const main=card.locator('[data-program-node="fractal"] svg');
   const mainPolygons=main.locator("polygon[data-program-shape]");
   const measurements=[];
   let baseArea;
   async function stage(seq,level,count,overlay=0){
     await card.locator(`[data-program-sequence="${seq}"]`).waitFor({state:"visible",timeout:20000});
     const metric=await card.locator('[data-program-node="number"] strong').innerText();
     const areaText=await card.locator('[data-program-node="area"] strong').innerText();
     assert.equal(parseInt(metric,10),count);
     assert.ok(Math.abs(parseFloat(areaText)-100*(0.75**level))<.02);
     assert.equal(await mainPolygons.count(),count+overlay);
     const areas=await mainPolygons.evaluateAll(nodes=>nodes.map(node=>{
       const p=node.getAttribute("points").split(" ").map(pair=>pair.split(",").map(Number));
       return Math.abs(p.reduce((sum,a,i)=>sum+a[0]*p[(i+1)%p.length][1]-p[(i+1)%p.length][0]*a[1],0))/2;
     }));
     const projectedArea=areas.reduce((a,b)=>a+b,0);
     if(seq===0)baseArea=projectedArea;
     if(!overlay)assert.ok(Math.abs(projectedArea/baseArea-(0.75**level))<.002,"actual SVG polygons preserve expected area ratio");
     const figures=await card.locator(".bm-program-scene").evaluateAll(figures=>figures.map(el=>({caption:el.querySelector("figcaption")?.innerText??"",polygons:el.querySelectorAll("polygon[data-program-shape]").length})));
     measurements.push({seq,level,count,overlay,metric,areaText,projectedArea,figures});console.log("ASTRA_REPLAY_GEOMETRY",JSON.stringify(measurements.at(-1)));
   }
   await stage(0,0,1);assert.equal(await scene.getAttribute("data-program-interaction-checked"),"true");
   const originalCalls=fixtureCalls,originalTaskPosts=taskPosts.length;assert.equal(programPosts.length,0);
   await capture("astra-g1-replay-initial-light",1440);
   await card.getByRole("button",{name:"1 次",exact:true}).click();await stage(1,1,3);
   await card.getByRole("button",{name:"2 次",exact:true}).click();await stage(2,2,9);
   await card.getByRole("button",{name:"3 次",exact:true}).click();await stage(3,3,27);
   const light=await capture("astra-g1-replay-level3-light",1440);assert.ok(light.sceneUnobscured.every(Boolean),"wide light scenes must be fully visible");
   await viewport(390);await stage(3,3,27);
   const mobileLight=await capture("astra-g1-replay-level3-light-390",390);assert.ok(mobileLight.sceneUnobscured.every(Boolean),"mobile light scenes must be fully visible by scrolling");
   await viewport(1440);await theme("dark");await stage(3,3,27);
   const dark=await capture("astra-g1-replay-level3-dark",1440);assert.ok(dark.sceneUnobscured.every(Boolean),"wide dark scenes must be fully visible");
   await viewport(390);await stage(3,3,27);
   const mobileDark=await capture("astra-g1-replay-level3-dark-390",390);assert.ok(mobileDark.sceneUnobscured.every(Boolean),"mobile dark scenes must be fully visible by scrolling");
   await viewport(1440);
   await card.getByRole("button",{name:"突出顶部副本",exact:true}).click();await stage(4,3,27,1);
   const focus=await capture("astra-g1-replay-highlight-dark",1440);assert.ok(focus.sceneUnobscured.every(Boolean),"all focus diagrams must be fully visible");
   assert.ok(measurements.at(-1).figures.some((f,i)=>i>0&&f.polygons===18),"actual recorded comparison scene must contain its 18 polygons");
   await card.getByRole("button",{name:"↺ 回到初始三角形",exact:true}).click();await stage(5,0,1);
   assert.equal(programPosts.length,5);assert.equal(taskPosts.length,originalTaskPosts);assert.equal(fixtureCalls,originalCalls);assert.equal(errors.length,0);
   const first=programPosts[0],headers=await first.allHeaders(),taskPath=new URL(first.url()).pathname.replace(/\/program-ui$/,"");
   const response=await page.request.get(origin+taskPath,{headers:{Authorization:headers.authorization,"X-BetterMe-Owner":headers["x-betterme-owner"]}});
   assert.ok(response.ok());const raw=await response.json(),task=raw.task??raw;
   const installed=task.reply.blocks.find(block=>block.kind==="program");
   assert.equal(createHash("sha256").update(installed.artifact.source).digest("hex"),originalHash,"replayed program source must be byte-for-byte the real model artifact");
   assert.deepEqual(installed.artifact.initialState,JSON.parse(programReplay.draft.initialStateJson));assert.equal(task.usage.modelCalls,originalCalls);assert.equal(task.usage.toolCalls,0);
   const events=programPosts.map(req=>req.postDataJSON());assert.deepEqual(events.map(body=>body.expectedSequence),[0,1,2,3,4]);
   await fsp.writeFile(path.join(out,"astra-g1-recorded-replay-report.json"),JSON.stringify({replay:true,sourceTask:programReplay.sourceTask,originalCodeHash:programReplay.codeHash,sourceSha256:originalHash,isolatedResealCodeHash:installed.artifact.codeHash,fixtureCalls:originalCalls,commercialModelCalls:0,programPosts:events.length,toolCalls:task.usage.toolCalls,pageErrors:errors.length,measurements,layouts:[light,mobileLight,dark,mobileDark,focus],events:events.map(body=>({expectedSequence:body.expectedSequence,event:body.event}))},null,2));
   passed=true;console.log("ASTRA_G1_REPLAY_PASS",JSON.stringify({fixtureCalls,commercialModelCalls:0,programPosts:events.length,pageErrors:errors.length,sourceSha256:originalHash}));
   return;
 }
 await verify(0,0,1);
 assert.equal(await scene.getAttribute("data-program-interaction-checked"),"true","Host must actually sample interaction, not merely accept initial syntax");
 const initialCalls=fixtureCalls, initialTaskPosts=taskPosts.length;
 assert.ok(initialCalls>=1&&initialCalls<=2);assert.equal(programPosts.length,0);
 await capture("program-initial-light-1440",1440);
 await card.getByRole("button",{name:"下一层",exact:true}).click();await verify(1,1,3);
 await card.getByRole("slider",{name:"递归层数"}).press("ArrowRight");await verify(2,2,9);
 await card.getByRole("button",{name:"下一层",exact:true}).click();await verify(3,3,27);
 assert.ok(await card.getByRole("button",{name:"下一层",exact:true}).isDisabled());
 const lightLayout=await capture("program-level3-light-1440",1440);
 await theme("dark");await verify(3,3,27);const darkLayout=await capture("program-level3-dark-1440",1440);
 await viewport(390);await verify(3,3,27);const mobileLayout=await capture("program-level3-dark-390",390);
 await viewport(1440);await page.reload({waitUntil:"domcontentloaded"});
 await page.locator('#resume-editor-panel').waitFor({state:"visible",timeout:30000});
 await page.locator('section.workspace-boot').waitFor({state:"detached",timeout:20000}).catch(()=>{});
 await ensureCompanion();await verify(3,3,27);
 await capture("program-refresh-dark-1440",1440);
 assert.equal(programPosts.length,3,"refresh and theme changes must not invoke program events");
 await card.getByRole("button",{name:"重置",exact:true}).click();await verify(4,0,1);
 const eventBodies=programPosts.map(req=>req.postDataJSON());
 assert.deepEqual(eventBodies.map(body=>body.expectedSequence),[0,1,2,3]);
 assert.deepEqual(eventBodies.map(body=>body.event.type),["press","input","press","press"]);
 assert.ok(eventBodies.every(body=>!Object.hasOwn(body,"source")&&!Object.hasOwn(body,"artifact")));
 assert.equal(fixtureCalls,initialCalls,"program actions may not call model again");
 assert.equal(taskPosts.length,initialTaskPosts,"program actions may not create, resume, restart or replan a task");
 const first=programPosts[0];const headers=await first.allHeaders();const taskPath=new URL(first.url()).pathname.replace(/\/program-ui$/,"");
 const response=await page.request.get(origin+taskPath,{headers:{Authorization:headers.authorization,"X-BetterMe-Owner":headers["x-betterme-owner"]}});
 assert.ok(response.ok(),"must read authoritative task usage after actual UI events");
 const raw=await response.json();const task=raw.task??raw;
 assert.equal(task.usage.modelCalls,initialCalls);assert.equal(task.usage.toolCalls,0);
 assert.equal(task.status,"awaiting_answer");
 assert.equal(errors.length,0);
 await fsp.writeFile(path.join(out,"program-qa-report.json"),JSON.stringify({synthetic:true,fixtureCalls,initialTaskPosts,programPosts:programPosts.length,modelCalls:task.usage.modelCalls,toolCalls:task.usage.toolCalls,pageErrors:errors.length,geometry:recorded,layouts:[lightLayout,darkLayout,mobileLayout],events:eventBodies.map(body=>({expectedSequence:body.expectedSequence,event:body.event}))},null,2));
 passed=true;console.log("PROGRAM_QA_PASS",JSON.stringify({fixtureCalls,programPosts:programPosts.length,modelCalls:task.usage.modelCalls,toolCalls:task.usage.toolCalls,pageErrors:errors.length}));
}

try {
 await waitForHealth(`${agentOrigin}/api/v1/agent/health`,token,origin);
 let context;
 if(isElectron){
  const profileRoot=await fsp.mkdtemp(path.join(fs.realpathSync(os.tmpdir()),"betterme-desktop-qa-"));
  browser=await _electron.launch({executablePath:process.env.BM_ELECTRON_PATH,args:[path.join(rootDir,"apps/desktop/dist/main/index.cjs"),"--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"],env:{PATH:process.env.PATH,HOME:tempDir,TMPDIR:os.tmpdir(),LANG:'en_US.UTF-8',NODE_ENV:'test',BETTERME_DESKTOP_QA_MODE:'external-reuse-only',BETTERME_DESKTOP_QA_BACKGROUND:'1',BETTERME_DESKTOP_QA_HOST_URL:agentOrigin,BETTERME_DESKTOP_QA_WEB_URL:origin,BETTERME_DESKTOP_QA_TOKEN:token,BETTERME_DESKTOP_QA_PROFILE_ROOT:profileRoot}});
  page=await browser.firstWindow(); context=page.context();
  const windows=await browser.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().map(w=>({visible:w.isVisible(),focused:w.isFocused()})));
  assert.ok(windows.every(w=>!w.visible&&!w.focused),"QA shall not activate foreground windows");console.log("QA_WINDOWS",JSON.stringify(windows));
 }else{
  browser=await chromium.launch({executablePath:findChromeExecutable(),headless:true,args:["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"]});
  context=await browser.newContext({viewport:{width:1600,height:1100},acceptDownloads:true});
 }
 if(localProgramQa&&context.routeWebSocket)await context.routeWebSocket('**/*',socket=>socket.close());
 await context.route('**/*',async route=>{ const u=new URL(route.request().url());
   if(missingWasm&&u.pathname.endsWith(".wasm")){blockedWasm++;if(missingWasmMode==="html")await route.fulfill({status:200,contentType:"text/html",body:"<!doctype html><title>synthetic invalid wasm</title>"});else await route.abort();return;}
   if(u.origin===origin||u.origin===providerOrigin||u.protocol==='data:'||u.protocol==='blob:') await route.continue(); else await route.abort();});
 page??=await context.newPage(); page.on('pageerror',e=>errors.push(e.message));
 if(isElectron){
   // Main already owns the initial navigation. A second page.goto can abort
   // its loadURL while it is still bringing up the isolated window.
   await page.waitForURL(url=>url.origin===origin,{waitUntil:'domcontentloaded',timeout:60000});
 }else await page.goto(`${origin}/?workspace=resume${localProgramQa?"&programRuntime=local":""}`,{waitUntil:'domcontentloaded'});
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
 if(programQa){
   // Program authoring is not exposed to the Ollama local-budget route.
   // Select the real OpenAI-compatible adapter with a disposable loopback
   // provider and a synthetic credential; no request reaches OpenAI.
   await page.locator('button:has-text("OpenAI 官方")').click();
   await page.locator('#ai-base-url').fill(providerOrigin+'/v1');
   await page.locator('#ai-api-key').fill("sk-synthetic-program-fixture-not-a-real-key");
 }else{
   await page.locator('button:has-text("Ollama（本地服务）")').click();
   await page.locator('#ai-base-url').fill(providerOrigin+'/v1');
 }

 if(await page.getByText('手动输入',{exact:true}).isVisible()) await page.getByText('手动输入',{exact:true}).click();
 await page.locator('input#ai-model').fill(model);
 const dlg=page.locator('dialog.ai-config-modal');
 await dlg.getByRole('button',{name:'保存配置',exact:true}).click();
 // New vault flow keeps the dialog open after save and explicitly offers
 // "完成" / "继续添加连接". Do not mistake click completion for saved config.
 await dlg.getByText('已保存「'+model+'」的连接配置',{exact:true}).waitFor({timeout:30000});
 console.log('CONFIG SAVED VERIFIED'); await snap('00-config');
 await dlg.getByRole('button',{name:'完成',exact:true}).click();
 await dlg.waitFor({state:'detached',timeout:30000});
 const sources=page.locator('select[aria-label="统一 Agent 来源"]'); if(await sources.isVisible()) await sources.selectOption('current');
 await page.locator('.os-settings-window .os-traffic button').first().click();
 // Real companion chat in the BetterMe shell, not a component fixture.
 await revealDock(); const open=page.getByRole('button',{name:'切换 BetterMe Agent 伴写助手栏'}); await open.click(); console.log('DOCK_OPENED'); await page.getByRole('tab',{name:'伴写对话'}).click(); await page.getByRole('group',{name:'对话上下文'}).getByRole('button',{name:'自由对话'}).click(); console.log('FREE_CHAT_OPENED');
 const composer=page.locator('textarea[aria-label="发送给 Agent"]');
 await composer.waitFor({state:'visible',timeout:12000}); const resizer=page.getByRole('separator',{name:'调节 Agent 面板宽度'}); if(await resizer.isVisible()){ await resizer.focus(); await resizer.press('End'); await page.waitForTimeout(400); }
 await snap('01-chat-ready');

 if(motion){
   const taskWrites=[],workerErrors=[],wasmResponses=[];
   let programPosts=0;
   page.on("request",r=>{
     const p=new URL(r.url()).pathname;
     if(r.method()==="POST"&&p.startsWith("/api/v1/agent/tasks")){
       taskWrites.push(p);if(p.endsWith("/program-ui"))programPosts++;
     }
   });
   page.on("console",msg=>{if(msg.type()==="error"&&/worker|wasm|content security policy/i.test(msg.text()))workerErrors.push(msg.text().slice(0,200));});
   page.on("response",r=>{if(new URL(r.url()).pathname.endsWith(".wasm"))wasmResponses.push({status:r.status(),mime:r.headers()["content-type"]});});
   const receipt=await verifyProgramMotion({page,fixture:motion,fixtureName:motionName,localMode:localProgramQa,
     missingWasm,electron:isElectron,releaseProvider:()=>terminalBlock.open(),providerDone:()=>motionProviderDone,
     readCounters:()=>({modelCalls:fixtureCalls,taskWrites:[...taskWrites],programPosts,blockedWasm}),capture:snap});
   if(localProgramQa&&!missingWasm){
     assert.ok(wasmResponses.some(r=>r.status===200&&r.mime?.includes("application/wasm")),"must see actual WASM asset");
     assert.deepEqual(workerErrors,[]);
   }
   assert.deepEqual(errors,[]);
   await fsp.writeFile(path.join(out,"program-motion-qa-report.json"),JSON.stringify({...receipt,wasmResponses,workerErrors,pageErrors:errors},null,2));
   passed=true;console.log("PROGRAM_MOTION_QA_PASS",JSON.stringify({fixture:motionName,localMode:localProgramQa,missingWasm,checks:receipt.checks,commercialModelCalls:0}));
 }else if(programQa){
   await runProgramQa();
 }else if(composition){
   await runCompositionQa();
 }else{
 const prompt='根据以下虚构数据生成一个可播放的交互模拟：容量100升的水箱，初始0升，10轮每轮流入3升，调节1到10升。无需读取简历或调用外部工具。';
 const t0=Date.now(),requests=[];page.on('request',r=>{if(r.method()==='POST'&&r.url().includes('/api/v1/agent/tasks'))requests.push(r.url());});
 await composer.fill(prompt);await composer.press('Enter');
 const local=page.locator('[data-block-status=local-ready]').last();
 await local.waitFor({state:'visible',timeout:25000});
 const early=Date.now()-t0;const postsBefore=requests.length,callsBefore=fixtureCalls;const sim=local.locator('[data-simulation-step]');
 await sim.waitFor({state:'visible',timeout:5000});
 await sim.getByRole('slider').first().press('ArrowRight');
 await sim.getByRole('button',{name:'下一步',exact:true}).click();
 const value=await sim.getByRole('slider').first().inputValue();
 const step=await sim.getAttribute('data-simulation-step');
 const metrics=await sim.locator('[data-simulation-metric]').allTextContents();
 await snap('02-local-ready-edited');
 assert.equal(value,'4');assert.equal(step,'1');assert.ok(metrics.some(v=>v.includes('4')));assert.equal(requests.length,postsBefore,'local-only controls must not issue another task POST');
 let reconnectEvidence;
 if(multi){
   assert.ok(callsBefore>=1&&callsBefore<=2,"fixture permits direct reply or planner plus reply");
   assert.match(await page.getByTestId("agent-companion-live-stream").innerText(),/下面是可操作的教学模拟/);
   const original=await waitUntil(()=>[...activeExecution].find(record=>record.frames.some(f=>f.type==="reply_block_progress"&&f.status==="ready")));
   const readySeq=original.frames.find(f=>f.type==="reply_block_progress"&&f.status==="ready").seq;
   original.res.destroy();console.log("SSE_EXECUTION_DISCONNECTED",readySeq);
   const reconnected=await waitUntil(()=>[...activeExecution].find(record=>record!==original&&record.after>=readySeq));
   assert.equal(await sim.getByRole("slider").first().inputValue(),"4");assert.equal(await sim.getAttribute("data-simulation-step"),"1");
   assert.equal(requests.length,postsBefore,"reconnect must not restart task");assert.equal(fixtureCalls,callsBefore,"must not generate again during reconnect or refresh");
   secondBlock.open();
   const rejected=page.locator('[data-block-status="failed"]').last();
   await rejected.waitFor({state:"visible",timeout:15000});
   assert.equal(await rejected.locator("input,button").count(),0);
   assert.equal(await sim.getByRole("slider").first().inputValue(),"4");
   assert.equal(await sim.getAttribute("data-simulation-step"),"1");
   await rejected.scrollIntoViewIfNeeded();await snap("02b-reconnect-invalid-independent");
   reconnectEvidence={readySeq,resumeAfter:reconnected.after,firstFrames:original.frames.map(f=>({seq:f.seq,type:f.type,status:f.status,blockIndex:f.blockIndex}))};
   terminalBlock.open();
 }
 const final=page.locator('[data-block-status=ready] [data-simulation-step]').last();
 await final.waitFor({state:'visible',timeout:35000});
 if(multi){
   const snapshot=()=>page.evaluate(()=>({blocks:[...document.querySelectorAll('[data-block-status]')].map(el=>({id:el.getAttribute('data-block-id'),status:el.getAttribute('data-block-status'),slider:el.querySelector('input[type=range]')?.value,step:el.querySelector('[data-simulation-step]')?.getAttribute('data-simulation-step')})),preview:!!document.querySelector('[data-testid=agent-companion-live-stream]')}));
   const first=await snapshot();console.log("FINAL_FIRST",JSON.stringify(first));
   assert.deepEqual(first.blocks.filter(b=>b.status==="ready").map(b=>[b.slider,b.step]),[["4","1"]],"first committed render must not reset or duplicate the local control");
   await page.getByTestId("agent-companion-live-stream").waitFor({state:"hidden",timeout:10000});
   const settled=await snapshot();console.log("FINAL_SETTLED",JSON.stringify(settled));
   assert.deepEqual(settled.blocks.filter(b=>b.status==="ready").map(b=>[b.slider,b.step]),[["4","1"]]);
 }
 assert.equal(await final.getByRole('slider').first().inputValue(),'4');assert.equal(await final.getAttribute('data-simulation-step'),'1');
 const completionMs=Date.now()-t0;
 await snap('03-final-preserved');assert.equal(errors.length,0);
 if(multi){
   await page.locator('[data-document-status="partial"]').waitFor({state:"visible",timeout:10000});
   assert.equal(await page.locator('[data-block-status="ready"] [data-simulation-step]').count(),1);
   assert.match(await page.locator(".agent-companion-chat-message.is-assistant").last().innerText(),/下面是可操作的教学模拟/);
   const afterCommitPosts=requests.length;
   await page.reload({waitUntil:"domcontentloaded"});
   await page.locator('#resume-editor-panel').waitFor({state:'visible',timeout:30000});
   if(!await page.locator('textarea[aria-label="发送给 Agent"]').isVisible()){
     await revealDock();
     const reopening=page.getByRole('button',{name:'切换 BetterMe Agent 伴写助手栏'});
     if(await reopening.isVisible())await reopening.click();
     const companionTab=page.getByRole('tab',{name:'伴写对话'});
     if(await companionTab.isVisible())await companionTab.click();
     const free=page.getByRole('group',{name:'对话上下文'}).getByRole('button',{name:'自由对话'});
     if(await free.isVisible())await free.click();
   }
   await final.waitFor({state:"visible",timeout:20000});
   await page.locator('[data-document-status="partial"]').waitFor({state:"visible",timeout:10000});
   assert.equal(await final.getByRole("slider").first().inputValue(),"4");assert.equal(await final.getAttribute("data-simulation-step"),"1");
   assert.equal(requests.length,afterCommitPosts,"refresh must not restart task");assert.equal(fixtureCalls,callsBefore,"must not generate again during reconnect or refresh");
   const streams=observedExecution.map(({after,frames})=>({after,frames}));
   assert.ok(streams.length>=2);
   for(const record of streams){assert.ok(record.frames.every((f,i)=>f.seq>record.after&&(i===0||f.seq>record.frames[i-1].seq)),"SSE cursor order/duplicate regression");}
   const progressive=streams.flatMap(s=>s.frames).filter(f=>f.type==="reply_block_progress");
   assert.equal(progressive.filter(f=>f.status==="ready").length,1);
   assert.equal(progressive.filter(f=>f.status==="degraded").length,1);
   assert.equal(new Set(progressive.map(f=>f.attemptId)).size,1);
   await fsp.writeFile(path.join(out,"execution-reconnect.json"),JSON.stringify({reconnectEvidence,streams,fixtureCalls,taskPosts:requests.length,pageErrors:errors.length},null,2));
   await final.getByRole("slider").first().scrollIntoViewIfNeeded();await snap("04-refresh-preserved");
 }
 assert.equal(errors.length,0);
 passed=true; console.log('PROGRESSIVE_PASS',JSON.stringify({multi,earlyMs:early,totalMs:completionMs,value,step,metrics,localWrites:requests.length-postsBefore,posts:requests.length,pageErrors:errors.length,fixtureCalls,reconnectEvidence}));

 }
} catch(e){ console.log('ERROR',String(e)); if(page){await snap('setup-error').catch(()=>{});} }
finally{if(multi)await fsp.writeFile(path.join(out,'execution-reconnect-raw.json'),JSON.stringify(observedExecution.map(({after,frames})=>({after,frames:frames.map(({seq,type,status,blockIndex,attemptId})=>({seq,type,status,blockIndex,attemptId}))})),null,2));secondBlock.open();terminalBlock.open();await fsp.writeFile(path.join(out,'host.log'),logs.join('')); await fsp.writeFile(path.join(out,'page-errors.json'),JSON.stringify(errors,null,2)); await browser?.close().catch(()=>{}); await new Promise(ok=>gateway.close(ok)); child.kill('SIGTERM'); if(fixture)await new Promise(ok=>fixture.close(ok));console.log('FIXTURE_CALLS',fixtureCalls);console.log('COMPLETE',out);}

if(!passed)process.exitCode=1;
