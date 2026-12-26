import assert from "node:assert/strict";
import test from "node:test";
import {OfflineHtmlAppBlockSchema,OfflineHtmlAppPreviewBlockSchema,offlineHtmlAppDigest,offlineHtmlAppPreviewDigest,serializeOfflineHtmlStaticPreview} from "@better-me/agent-contracts";
import {admitOfflineHtmlApp,admitOfflineHtmlAppForTask,createOfflineHtmlAppPreview,type OfflineHtmlAdmissionAuthority} from "../src/sandbox/offline-html-admission.js";

const scope={artifactId:"app:test",ownerId:"owner-a",taskId:"task-a",turn:1,attemptId:"attempt-1",revision:1};
const authority:OfflineHtmlAdmissionAuthority={...scope,localDevOptIn:true,sourceFree:true,assertCurrent:()=>{}};
const draft=(html:string)=>({kind:"offline_html_app",version:"offline-html-app-v1",title:"virtual app",html});
const document=(body:string,head="")=>'<!doctype html><html lang="en"><head>'+head+"</head><body>"+body+"</body></html>";

test("two independently authored markup domains admit a meaningful static tree, never executable source",()=>{
 const samples=[
   document('<main class="panel"><h1>Recipe proportions</h1><table><tbody><tr><th>Flour</th><td>300 g</td></tr></tbody></table><button>Recalculate</button><script><![CDATA[window.example = () => 2 < 3;]]></script></main>','<style>.panel { padding: 12px; background-color: #ffffff; } h1 { color: #225588; }</style>'),
   document('<section><h2>Orbit sketch</h2><svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="14" fill="#123456"/><path d="M 0 10 L 100 85" stroke="#123456"/></svg><input type="range" min="0" max="100" value="25"/><script><![CDATA[const x = Math.sin(0.5);]]></script></section>'),
 ];
 for(const [i,html] of samples.entries()){
   const block=admitOfflineHtmlApp(draft(html),{...authority,artifactId:"app:"+i});
   assert.equal(block.artifact.html,html);
   assert.equal(block.receipt.preview,"static_admitted");assert.equal(block.receipt.execution,"blocked_pending_isolation");
   const {codeHash,...unsigned}=block.artifact;assert.equal(codeHash,offlineHtmlAppDigest(unsigned));
   const source=serializeOfflineHtmlStaticPreview(block.artifact.staticPreview);
   assert.match(source,/script-src 'none'/);assert.doesNotMatch(source,/<script|window\.example|Math\.sin/u);
   assert.match(source,i===0?/Recipe proportions/:/Orbit sketch/);
   assert.match(source,i===0?/background-color:#ffffff/:/<circle/);
   assert.match(source,/ disabled/u);
 }
});
test("default, non-local, non-source-free, stale authority and injected model authority fail closed",()=>{
 const d=draft(document("<p>Sample</p>"));
 assert.throws(()=>admitOfflineHtmlApp(d),/admission_disabled/);
 assert.throws(()=>admitOfflineHtmlApp(d,{...authority,sourceFree:false}),/admission_disabled/);
 assert.throws(()=>admitOfflineHtmlApp(d,{...authority,localDevOptIn:false}),/admission_disabled/);
 let calls=0;
 assert.throws(()=>admitOfflineHtmlApp(d,{...authority,assertCurrent:()=>{if(++calls===2)throw Error("revoked")}}),/revoked/);
 assert.throws(()=>admitOfflineHtmlApp({...d,ownerId:"owner-b",capabilities:["network"]},authority),/draft_invalid/);
});
test("malformed markup, external static resources, active attrs, namespace/reparse and CSS egress escape attempts rejected",()=>{
 const cases=[
  document('<img src="https://example.invalid/a"/>'),document('<div onclick="alert(1)">x</div>'),
  document('<script src="https://example.invalid/a"></script>'),document('<iframe srcdoc="x"></iframe>'),
  document('<object data="http://example.invalid"/>'),document('<a href="https://example.invalid/">go</a>'),
  document('<svg viewBox="0 0 1 1"><foreignObject><p>x</p></foreignObject></svg>'),
  document('<svg viewBox="0 0 1 1"><use href="#x"/></svg>'),
  document('<svg viewBox="0 0 1 1"><rect fill="url(https://example.invalid)" x="0" y="0" width="1" height="1"/></svg>'),
  document('<div style="background-image:url(https://example.invalid/a)">x</div>'),
  document('<div style="color:&#117;rl(https://example.invalid/a)">x</div>'),
  document('<div>x</div>','<style><![CDATA[@import "https://example.invalid/x";]]></style>'),
  document('<div>x</div>','<style>.x { background-color: url(https://example.invalid); }</style>'),
  document('<div>x</div>','<style>.x { background-color: u\\72l(https://example.invalid); }</style>'),
  document('<div>x</div>','<meta http-equiv="refresh" content="0;url=https://example.invalid"/>'),
  document('<div style="padding:1px;position:fixed">x</div>'),
  document('<div xmlns="http://evil.invalid">x</div>'),
  document('<p>mismatched</div>'),
  '<!DOCTYPE html [<!ENTITY leak SYSTEM "file:///private/forbidden">]><html><body><p>&leak;</p></body></html>',
  document("<canvas width=\"9999\" height=\"9999\"/>"),
  document('<svg viewBox="0 0 1 1"><path d="M 0 0 L 99999999999 1"/></svg>'),
  document('<div style="width:9999vw">x</div>'),
 ];
 for(const html of cases)assert.throws(()=>admitOfflineHtmlApp(draft(html),authority),/offline_html_/u,html.slice(0,90));
});
test("arbitrary script may be sealed but even attempted network, navigation and infinite loop cannot enter the static document",()=>{
 const html=document('<p>&lt;script&gt;quoted&lt;/script&gt;</p><script><![CDATA[fetch("https://example.invalid");location.href="https://example.invalid";while(true){}]]></script>');
 const block=admitOfflineHtmlApp(draft(html),authority);
 const out=serializeOfflineHtmlStaticPreview(block.artifact.staticPreview);
 assert.doesNotMatch(out,/example\.invalid|while\(true\)|<script>/u);
 assert.match(out,/&lt;script&gt;quoted&lt;\/script&gt;/u);
 assert.equal(block.receipt.execution,"blocked_pending_isolation");
});
test("integrity includes source and projection, scope cannot be edited; safe serializer independently refuses forged unsafe attrs",()=>{
 const block=admitOfflineHtmlApp(draft(document('<h1>Alpha</h1>')),authority);
 for(const change of [
  {...block,artifact:{...block.artifact,ownerId:"owner-b"}},
  {...block,artifact:{...block.artifact,html:document("<p>other</p>")}},
  {...block,receipt:{...block.receipt,attemptId:"another"}},
  {...block,receipt:{...block.receipt,execution:"enabled"}},
 ])assert.equal(OfflineHtmlAppBlockSchema.safeParse(change).success,false);
 const forged=structuredClone(block.artifact.staticPreview);
 const element=forged.nodes.find(n=>n.kind==="element")!;
 if(element.kind!=="element")throw Error("not element");
 element.attrs.srcdoc="<script>alert(1)</script>";
 assert.throws(()=>serializeOfflineHtmlStaticPreview(forged));
});
test("source, XML hierarchy, projection and style budgets are enforced",()=>{
 for(const html of [
  document("<p>"+"字".repeat(18000)+"</p>"),document("<div>".repeat(25)+"text"+"</div>".repeat(25)),
  document("<span>x</span>".repeat(500)),document("<p style=\"color:blue;"+" ".repeat(2200)+"\">text</p>"),
 ])assert.throws(()=>admitOfflineHtmlApp(draft(html),authority),/offline_html_/u);
});

test("task-aware admission derives exact authority only from original source-free running task",()=>{
 const raw=draft(document("<p>Inquiry sketch</p>"));
 const task={kind:"free_chat",id:"ct_fixture",ownerId:"owner-a",turn:2,revision:9,status:"running",conversation:{messages:[{
   role:"user",content:"设计一个当前对话可交互的虚构小工具。不读简历，不联网，不调用工具。"
 }]}} as unknown as import("@better-me/agent-contracts").FreeChatTask;
 const options={localDevOptIn:true,attemptId:"try-2",blockIndex:1,assertCurrent:()=>{}};
 const block=admitOfflineHtmlAppForTask(raw,task,options);
 assert.equal(block.artifact.artifactId,"offline-app:ct_fixture:2:1");assert.equal(block.receipt.ownerId,"owner-a");
 assert.equal(block.receipt.revision,9);assert.equal(block.receipt.attemptId,"try-2");assert.equal(block.receipt.turn,2);
 assert.throws(()=>admitOfflineHtmlAppForTask(raw,{...task,status:"awaiting_answer"},options),/admission_disabled/);
 assert.throws(()=>admitOfflineHtmlAppForTask(raw,task,{...options,localDevOptIn:false}),/admission_disabled/);
 assert.throws(()=>admitOfflineHtmlAppForTask(raw,{...task,conversation:{...task.conversation,context:{resumeSummary:{headline:"synthetic",skills:[]}}}},options),/admission_disabled/);
 const positive={...task,conversation:{messages:[{...task.conversation.messages[0]!,content:"读取我的简历生成页面"}]}};
 assert.throws(()=>admitOfflineHtmlAppForTask(raw,positive,options),/admission_disabled/);
});

test("public projection binds exact private source digest and scope without exporting any JS or raw HTML",()=>{
 const privateBlock=admitOfflineHtmlApp(draft(document('<p>Static</p><script><![CDATA[const secretSourceOnlyMarker = 1;]]></script>')),authority);
 const previewAuthority={expectedScope:scope,assertCurrent:()=>{}};
 const publicBlock=createOfflineHtmlAppPreview(privateBlock,previewAuthority);
 assert.throws(()=>createOfflineHtmlAppPreview(privateBlock),/authorization_required/);
 assert.throws(()=>createOfflineHtmlAppPreview(privateBlock,{...previewAuthority,expectedScope:{...scope,ownerId:"owner-b"}}),/scope_changed/);
 let reads=0;
 assert.throws(()=>createOfflineHtmlAppPreview(privateBlock,{...previewAuthority,assertCurrent:()=>{if(++reads===2)throw Error("lease_revoked")}}),/lease_revoked/);
 assert.equal(Object.hasOwn(publicBlock.artifact,"html"),false);
 assert.doesNotMatch(JSON.stringify(publicBlock),/secretSourceOnlyMarker/);
 assert.equal(publicBlock.artifact.codeHash,privateBlock.artifact.codeHash);
 assert.equal(publicBlock.receipt.previewHash,publicBlock.artifact.previewHash);
 const {previewHash,...unsigned}=publicBlock.artifact;assert.equal(offlineHtmlAppPreviewDigest(unsigned),previewHash);
 assert.equal(OfflineHtmlAppPreviewBlockSchema.safeParse(publicBlock).success,true);
 for(const invalid of [
  {...publicBlock,artifact:{...publicBlock.artifact,html:"<script>bad</script>"}},
  {...publicBlock,artifact:{...publicBlock.artifact,sourceHash:"0".repeat(64)}},
  {...publicBlock,artifact:{...publicBlock.artifact,ownerId:"owner-b"}},
  {...publicBlock,receipt:{...publicBlock.receipt,attemptId:"late-attempt"}},
 ])assert.equal(OfflineHtmlAppPreviewBlockSchema.safeParse(invalid).success,false);
});
