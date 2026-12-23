/** @jsxRuntime automatic */
import assert from "node:assert/strict";
import test from "node:test";
import { registerHooks } from "node:module";
import { renderToStaticMarkup } from "react-dom/server";
import { Window } from "happy-dom";
import React from "react";
import type { ReplyDocumentOrder, ReplyUiBlock } from "@better-me/agent-contracts";
registerHooks({load(url,context,next){return url.endsWith(".css")?{format:"module",source:"",shortCircuit:true}:next(url,context);}});
const {AgentMarkdownRenderer}=await import("../src/components/AgentMarkdownRenderer");
const donut:ReplyUiBlock={kind:"chart",title:"Budget",chartType:"donut",series:[{name:"Cost",data:[{label:"rent",value:3},{label:"food",value:3}]}]};
const documentOrder:ReplyDocumentOrder=[{kind:"text",text:"Rent covers **"},{kind:"value",ref:{kind:"chartPoint",blockIndex:0,seriesIndex:0,pointIndex:0,field:"share"}},{kind:"text",text:"** of all costs."},{kind:"block",index:0},{kind:"text",text:"Then compare food."}];
test("prose and derived values are continuous Markdown in reading order, without duplicate fallback prose",async()=>{
 const dom=new Window();dom.document.body.innerHTML=renderToStaticMarkup(<AgentMarkdownRenderer content="Legacy fallback" replyBlocks={[donut]} documentOrder={documentOrder} documentFailure={{kind:"partial",rejected:[1]}} replyId="test-doc"/>);
 const root=dom.document.querySelector("[data-chat-reply=test-doc]")!;
 assert.doesNotMatch(root.textContent!,/Legacy fallback/);
 assert.match(root.firstElementChild!.textContent!,/Rent covers 50% of all costs/);
 assert.equal(root.firstElementChild!.querySelector("strong output")?.textContent,"50%");
 assert.equal(root.children[1]?.getAttribute("data-block-status"),"ready");
 assert.match(root.children[2]!.textContent!,/Then compare/);
 assert.match(root.querySelector("[data-document-status=partial]")!.textContent!,/第 2 个组件/);
 await dom.happyDOM.close();
});
test("legacy history without documentOrder still renders its complete text then exactly one component",()=>{
 const html=renderToStaticMarkup(<AgentMarkdownRenderer content="Legacy fallback" replyBlocks={[donut]} replyId="legacy"/>);
 assert.ok(html.indexOf("Legacy fallback") < html.indexOf("data-block-status=\"ready\""));
 assert.equal((html.match(/data-block-status="ready"/g)??[]).length,1);
});
