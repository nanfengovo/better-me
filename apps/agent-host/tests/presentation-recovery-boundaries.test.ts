import assert from "node:assert/strict";
import test from "node:test";
import { explicitPresentationKind, hasExplicitPresentationRequest, ReplyDocumentValidationError, validateReplyDocumentCandidate } from "../src/kernel/reply-document-acceptance.js";
import { acceptsSelfContainedPresentation, asksForExternalEvidence } from "../src/kernel/presentation-coverage.js";
import { CLOUD_SOURCEFREE_GUIDANCE } from "../src/chat/cloud-sourcefree-guidance.js";
import { canAuthorProgramUi } from "../src/kernel/program-reply.js";
import { careerRuntimeBinding, type FreeChatTask } from "@better-me/agent-contracts";

const p01="请用一个能在回答中直接操作的交互式可视化，教我理解理想小球抛物线运动。小球从地面出发，重力加速度固定 9.8 m/s²，不计空气阻力。初始速度 20 m/s、角度 45°；可调整初速度和角度，轨迹、飞行时间、最大高度、水平射程实时联动，并能查看关键原理。请自主设计表现形式、界面和交互，不使用固定业务场景；数据和实验均为虚构物理示例，不读取简历、不读取个人记忆、不联网、不调用工具、不自动发送。";
const noSurface="不要在回答中生成交互式可视化。只解释相关概念。不读取简历、不联网、不调用工具。";
const holdout="请做一个能在本次回答里直接操作的交互式可视化，解释虚构仓储库存补充。默认5件，可调整入库量和出库量并实时更新余额。不读取简历、不联网、不调用工具。";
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
