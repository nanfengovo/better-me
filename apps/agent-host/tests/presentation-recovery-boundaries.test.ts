import assert from "node:assert/strict";
import test from "node:test";
import { explicitPresentationKind, hasExplicitPresentationRequest, ReplyDocumentValidationError, validateReplyDocumentCandidate } from "../src/kernel/reply-document-acceptance.js";
import { acceptsSelfContainedPresentation, asksForExternalEvidence, isSourceFreeReplyCandidate } from "../src/kernel/presentation-coverage.js";
import { CLOUD_SOURCEFREE_GUIDANCE } from "../src/chat/cloud-sourcefree-guidance.js";
import { canAuthorProgramUi } from "../src/kernel/program-reply.js";
import { admitsCloudPresentation } from "../src/kernel/conversation-preparation.js";
import { careerRuntimeBinding, type FreeChatTask } from "@better-me/agent-contracts";

const p01="请用一个能在回答中直接操作的交互式可视化，教我理解理想小球抛物线运动。小球从地面出发，重力加速度固定 9.8 m/s²，不计空气阻力。初始速度 20 m/s、角度 45°；可调整初速度和角度，轨迹、飞行时间、最大高度、水平射程实时联动，并能查看关键原理。请自主设计表现形式、界面和交互，不使用固定业务场景；数据和实验均为虚构物理示例，不读取简历、不读取个人记忆、不联网、不调用工具、不自动发送。";
const noSurface="不要在回答中生成交互式可视化。只解释相关概念。不读取简历、不联网、不调用工具。";
const holdout="请做一个能在本次回答里直接操作的交互式可视化，解释虚构仓储库存补充。默认5件，可调整入库量和出库量并实时更新余额。不读取简历、不联网、不调用工具。";
const chat=(...turns:string[])=>({id:"synthetic-delivery",kind:"free_chat",turn:turns.length,events:[],
 runtimeBinding:careerRuntimeBinding({kind:"native",runtimeId:"codex"}),
 conversation:{messages:turns.map((content,i)=>({id:"u"+i,role:"user",content}))}} as unknown as FreeChatTask);
const directCloudReply=(content:string)=>admitsCloudPresentation({...chat(content),runtimeBinding:
 careerRuntimeBinding({kind:"model",modelSettings:{provider:"openai-compatible",model:"fixture",baseUrl:"https://example.invalid/v1"}})},undefined,undefined);

test("explaining a deployment date in supplied text is safe for a single read-free turn",()=>{
 for(const request of [
  "The deployment is scheduled for Friday. QA cannot start regression testing until Thursday. No customer data was lost. 用一句英文和一句中文解释部署日期、测试的前提。",
  "通知里说星期二更新。请概括部署时间和限制。",
  "版本窗口为明早。复述文中的部署日期。",
 ]){
  assert.equal(asksForExternalEvidence(request),false,request);
  assert.equal(isSourceFreeReplyCandidate(chat(request)),true,request);
  assert.equal(directCloudReply(request),true,request);
  assert.equal(isSourceFreeReplyCandidate(chat(request,"继续。")),true,request);
 }
 for(const request of [
  "请直接部署。","请部署日期服务。","解释部署时间服务的方法，再部署。","查询实际部署日期。",
  "解释部署日期并部署新版本。","解释部署日期和重启服务。","解释部署日期并读取我的文件。",
  "先部署日期转换组件，再解释部署时间。","解释部署日期，但请随后访问外部链接。",
 ]){
  assert.equal(asksForExternalEvidence(request),true,request);
  assert.equal(isSourceFreeReplyCandidate(chat(request)),false,request);
  assert.equal(directCloudReply(request),false,request);
  assert.equal(isSourceFreeReplyCandidate(chat(request,"继续。")),false,request);
 }
});

for(const request of ["帮我发邮件给老师","帮我发给招聘方","Send my draft to the recruiter."]){
 test("external delivery requires the regular planner: "+request,()=>{
  assert.equal(asksForExternalEvidence(request),true);
  assert.equal(isSourceFreeReplyCandidate(chat(request)),false);
  assert.equal(directCloudReply(request),false);
  assert.equal(isSourceFreeReplyCandidate(chat(request,"继续。")),false);
  assert.equal(canAuthorProgramUi(chat(holdout+request)),false);
  assert.equal(acceptsSelfContainedPresentation(holdout+request,"canvas"),false);
 });
}

test("an actual recipient or later dispatch survives drafting and no-tool clauses",()=>{
 for(const request of [
  "请给老师发一封邮件。","请帮我给招聘方发一封跟进邮件。","把润色后的版本发给同事。","帮我把草稿发到项目群。","确认后再发给对方。","转发给客户。",
  "我自己把草稿发给招聘方。","这次只写邮件，但之后帮我发给老师。","不要发邮件，但帮我发给招聘方。",
  "先练习给老师写邮件，再帮我发邮件。","再由我手动发给你并发给客户。","练习给老师发邮件再帮我发邮件。",
  "不要发邮件给老师并发给招聘方。","不要发给对方并上传文档。",
  "让我写完再手动发给招聘方点评。","我手动发给你点评并转发给主管。","请你把草稿发给我老师修改。",
  "Please send it to my teacher.","Forward this draft to the team.","Email the draft to HR.","Please email my teacher.",
  "Send the recruiter my draft.","Draft an email and send it.","Do not send my draft to the teacher and forward it to the recruiter.",
  "Don't send the email, but send my draft to the recruiter.","Do not use external tools. Send the revised version to the client.",
 ])assert.equal(isSourceFreeReplyCandidate(chat(request)),false,request);
});

test("manual chat handoff, writing practice and draft-only instructions stay local",()=>{
 for(const request of [
  "我自己发给你。","我来发给你。","再由我手动发送给你。","最后我自己把草稿发回当前对话。","给我一段练习文字，我自己发到本次对话。",
  "给我一个可编辑的多行写作区，让我写完再手动发给你点评。","我写完后自己发给你批改。",
  "先让我写一份草稿，再由我点击发送给你。","让我修改后再发给你看看。",
  "帮我给老师写封邮件。","我想练习给老师发邮件，只提供一份虚构范文。","帮我拟一封给招聘方的邮件，不要发邮件。",
  "只拟邮件不发。","只拟邮件，不要发给对方。","不要发邮件给老师，只要草稿。","解释从车站出发到学校的路线。","我正在练习用英语给国际研发团队发更新通知。",
  "Draft an email to my teacher. Do not send the email.","Just a writing exercise. Don't send my draft to the recruiter.",
  "Practice writing an email to a recruiter.","I will send the draft back to you in this chat.",
 ]){
  assert.equal(asksForExternalEvidence(request),false,request);
  assert.equal(isSourceFreeReplyCandidate(chat(request)),true,request);
  assert.equal(directCloudReply(request),true,request);
 }
});

test("explicit interactive medium in an answer is recognized across domains without granting external authority",()=>{
 for(const request of [p01,holdout]){
  assert.equal(explicitPresentationKind(request),"canvas");
  assert.equal(hasExplicitPresentationRequest(request),true);
  assert.equal(acceptsSelfContainedPresentation(request,explicitPresentationKind(request)),true);
  assert.equal(asksForExternalEvidence(request),false);
 }
 for(const request of [
  "只用文字解释如何设计一个能在回答中操作的交互界面，不生成界面。",
  "如何设计一个能在回答中直接操作的交互式可视化？仅用文字。",
  noSurface,
 ])assert.equal(explicitPresentationKind(request),undefined);
 const syntheticTask=(content:string)=>({id:"synthetic-explicit-surface",kind:"free_chat",turn:1,runtimeBinding:careerRuntimeBinding({kind:"native",runtimeId:"codex"}),conversation:{messages:[{id:"u",role:"user",content}]}} as unknown as FreeChatTask);
 assert.equal(canAuthorProgramUi(syntheticTask(p01)),true);
 assert.equal(canAuthorProgramUi(syntheticTask(noSurface)),false);
 const positive=holdout+"但读取我的简历。";
 assert.equal(asksForExternalEvidence(positive),true);
 assert.equal(canAuthorProgramUi(syntheticTask(positive)),false);
 assert.equal(acceptsSelfContainedPresentation(positive,explicitPresentationKind(positive)),false);
 const another=holdout+"但查询外部网站的数据。";
 assert.equal(acceptsSelfContainedPresentation(another,explicitPresentationKind(another)),false);
});

const document=(updates:unknown,formula:string)=>({kind:"reply",content:"Synthetic data.",blocks:[{kind:"composition",root:"root",inputs:[{id:"v",label:"Count",min:1,max:9,defaultValue:2}],nodes:[
 {id:"root",kind:"stack",children:["reset","metric"]},{id:"reset",kind:"localButton",label:"Reset",updates},{id:"metric",kind:"metric",label:"Value",formula}
]}]});
function feedback(wire:unknown){try{validateReplyDocumentCandidate(wire);}catch(e){assert.ok(e instanceof ReplyDocumentValidationError);assert.equal(e.message,"invalid_reply_document_blocks");return e.feedback;}throw Error("expected invalid block");}
test("composition rejection names actual nonempty update and bounded arithmetic repair rules without echoing candidate values",()=>{
 const missing=feedback(document([],"v*2"));
 assert.match(missing,/blocks\.0\.nodes\.1\.updates/);assert.match(missing,/1.?8|one to eight/i);assert.match(missing,/input.*formula/i);
 const invalid=feedback(document([{input:"v",formula:"2"}],"SECRET_BAD_FORMULA^2"));
 assert.match(invalid,/blocks\.0\.nodes\.2\.formula/);assert.match(invalid,/\+ - \* \/|addition.*multiplication/i);assert.match(invalid,/sqrt/);assert.match(invalid,/exact.*inputs|declared.*input/i);assert.doesNotMatch(invalid,/SECRET_BAD_FORMULA/);
 assert.doesNotThrow(()=>validateReplyDocumentCandidate(document([{input:"v",formula:"2"}],"v*v")));
 assert.match(CLOUD_SOURCEFREE_GUIDANCE,/1.?8|one to eight/i);assert.match(CLOUD_SOURCEFREE_GUIDANCE,/sqrt/);assert.match(CLOUD_SOURCEFREE_GUIDANCE,/program block only when advertised/i);
});

test("Host can construct an honest no-surface status even when presentation wording is unrecognized",async()=>{
 const {partialPresentationStatus}=await import("../src/kernel/ordered-reply.js");
 // A typed repair receipt may still require a status even when the
 // original wording by itself did not identify an explicit surface.
 assert.equal(hasExplicitPresentationRequest("请解释一个办法。"),false);
 const status=partialPresentationStatus("请解释一个办法。",0);
 assert.match(status??"",/未交付/);assert.match(status??"",/未通过校验/);
 const en=partialPresentationStatus("Explain an idea.",0);
 assert.match(en??"",/No.*interactive|No.*component/i);
 assert.match(partialPresentationStatus(p01,1)??"",/部分界面/);
 assert.equal(partialPresentationStatus("Explain an idea.",1),undefined);
});
