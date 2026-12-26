import test from "node:test";
import assert from "node:assert/strict";
import { CompositionBlockSchema, ReplyUiBlockSchema, projectCompositionStepper, applyCompositionTextInsert, applyCompositionTextResetGroup, replyDocumentSemanticIssues } from "@better-me/agent-contracts";
import { inspectCompositionInteraction } from "../src/kernel/interactive-fulfillment.js";
import { validateReplyDocumentCandidate, validateExplicitPresentation } from "../src/kernel/reply-document-acceptance.js";
const english={kind:"composition",root:"flow",nodes:[
 {id:"flow",kind:"stepper",children:["update","summary"],completion:[{child:"update",condition:{kind:"textCheck",target:"check1"}},{child:"summary",condition:{kind:"textCheck",target:"check2"}}]},
 {id:"update",kind:"section",title:"Status update",children:["draft1","check1","insert","reset"]},
 {id:"summary",kind:"section",title:"Summary",children:["draft2","check2"]},
 {id:"draft1",kind:"editor",label:"Update",maxLength:100},
 {id:"check1",kind:"textCheck",target:"draft1",checks:[{id:"word",kind:"contains",label:"Reason",text:"because"}]},
 {id:"insert",kind:"textInsert",target:"draft1",label:"Phrase",text:"because"},
 {id:"reset",kind:"textReset",targets:["draft1","draft2"],label:"Reset"},
 {id:"draft2",kind:"editor",label:"Summary",maxLength:100},
 {id:"check2",kind:"textCheck",target:"draft2",checks:[{id:"count",kind:"wordCountMax",label:"Concise",count:3}]},
]};
const algorithm={kind:"composition",root:"flow",inputs:[{id:"n",label:"Iteration",min:0,max:4,defaultValue:0,step:1}],nodes:[
 {id:"flow",kind:"stepper",children:["prepare","done"],completion:[{child:"prepare",condition:{kind:"formula",formula:"gte(n,1)"}},{child:"done",condition:{kind:"formula",formula:"eq(n,4)"}}]},
 {id:"prepare",kind:"section",title:"Initial pass",children:["control","note"]},
 {id:"done",kind:"section",title:"Final pass",children:["metric"]},
 {id:"control",kind:"slider",input:"n"},{id:"note",kind:"text",text:"Explore each step."},{id:"metric",kind:"metric",label:"Iteration",formula:"n"},
]};
function stepper(block:ReturnType<typeof CompositionBlockSchema.parse>){const node=block.nodes.find(n=>n.kind==="stepper");assert.ok(node?.kind==="stepper");return node;}
test("English exercise step completion derives only from the real independent drafts, reset restores conditions",()=>{
 const b=CompositionBlockSchema.parse(english),node=stepper(b);assert.doesNotThrow(()=>validateReplyDocumentCandidate({kind:"reply",content:"Exercise",blocks:[b]}));
 assert.deepEqual(projectCompositionStepper(b,node,{},{}),{steps:[{id:"update",title:"Status update",status:"unknown"},{id:"summary",title:"Summary",status:"unknown"}],completed:0,total:2,allBound:false});
 assert.equal(projectCompositionStepper(b,node,{}, {draft1:"",draft2:""})?.completed,0); // max count alone cannot pass empty
 const insert=b.nodes.find(n=>n.kind==="textInsert")!;assert.equal(insert.kind,"textInsert");if(insert.kind!=="textInsert")return;
 const draft=applyCompositionTextInsert(b,insert,"",0,0)!;const updated=projectCompositionStepper(b,node,{}, {draft1:draft,draft2:"a concise note"});assert.equal(updated?.completed,2);
 const reset=b.nodes.find(n=>n.kind==="textReset")!;assert.equal(reset.kind,"textReset");if(reset.kind!=="textReset")return;
 assert.equal(projectCompositionStepper(b,node,{},applyCompositionTextResetGroup(b,reset)!.drafts)?.completed,0);
});
test("Algorithm explanation step statuses respond to true numeric state; back/reset do not fake completion",()=>{
 const b=CompositionBlockSchema.parse(algorithm),node=stepper(b);assert.deepEqual(replyDocumentSemanticIssues([b]),[]);assert.ok(inspectCompositionInteraction(b).changed);
 assert.deepEqual([0,1,4,0].map(n=>projectCompositionStepper(b,node,{n},{})?.completed),[0,1,2,0]);
 assert.doesNotThrow(()=>validateExplicitPresentation("设计一个交互画布。",{content:"Explore the steps",blocks:[b]}));
});
test("schema rejects malformed/dangling step completion, fake constant conditions and unsupported node types",()=>{
 const root=algorithm.nodes[0]!;
 for(const patch of [
  {children:["prepare","missing"]},{children:["prepare","prepare"]},
  {completion:[{child:"prepare",condition:{kind:"formula",formula:"1"}},{child:"done",condition:{kind:"formula",formula:"eq(n,4)"}}]},
  {completion:[{child:"done",condition:{kind:"formula",formula:"gte(n,1)"}},{child:"prepare",condition:{kind:"formula",formula:"eq(n,4)"}}]},
  {kind:"stepperUnknown"},{completed:2},{onClick:"send"},
 ])assert.equal(ReplyUiBlockSchema.safeParse({...algorithm,nodes:[{...root,...patch},...algorithm.nodes.slice(1)]}).success,false);
 const bad={...english,nodes:english.nodes.map(n=>n.id==="flow"?{...n,completion:[{child:"update",condition:{kind:"textCheck",target:"check2"}},{child:"summary",condition:{kind:"textCheck",target:"check1"}}]}:n)};
 assert.equal(CompositionBlockSchema.safeParse(bad).success,false);
});
test("finite initial state does not excuse a non-binary reachable completion or dead hidden controls",()=>{
 const bad={...algorithm,nodes:algorithm.nodes.map(n=>n.id==="flow"?{...n,completion:[{child:"prepare",condition:{kind:"formula",formula:"n"}},{child:"done",condition:{kind:"formula",formula:"eq(n,4)"}}]}:n)};
 const b=CompositionBlockSchema.parse(bad);assert.equal(projectCompositionStepper(b,stepper(b),{n:2},{}),null);assert.equal(inspectCompositionInteraction(b).invalid,true);
 assert.throws(()=>validateReplyDocumentCandidate({kind:"reply",content:"Result",blocks:[b]}),/requested_surface_invalid_state/);
 const hidden={...algorithm,nodes:algorithm.nodes.map(n=>n.id==="control"?{id:"control",kind:"text",text:"No input control"}:n)};
 assert.equal(CompositionBlockSchema.safeParse(hidden).success,false);
});
test("navigation-only stepper reports unknown conditions rather than invented progress; old tabs remain supported",()=>{
 const b=CompositionBlockSchema.parse({...algorithm,nodes:algorithm.nodes.map(n=>n.id==="flow"?{id:"flow",kind:"stepper",children:["prepare","done"]}:n)});
 assert.equal(projectCompositionStepper(b,stepper(b),{n:3},{})?.allBound,false);
 assert.ok(CompositionBlockSchema.safeParse({...algorithm,nodes:algorithm.nodes.map(n=>n.id==="flow"?{id:"flow",kind:"tabs",children:["prepare","done"]}:n)}).success);
});

test("Progress witness distinguishes actual completion count from navigation or unrelated moving values",()=>{
 const numeric=CompositionBlockSchema.parse(algorithm);
 const text=CompositionBlockSchema.parse(english);
 assert.equal(inspectCompositionInteraction(numeric).progressObserved,true);
 assert.equal(inspectCompositionInteraction(text).progressObserved,true);
 const nav=CompositionBlockSchema.parse({...algorithm,nodes:algorithm.nodes.map(n=>n.id==="flow"?{id:"flow",kind:"stepper",children:["prepare","done"]}:n)});
 assert.equal(inspectCompositionInteraction(nav).changed,true);
 assert.equal(inspectCompositionInteraction(nav).progressObserved,false);
 // State changes and step status swaps alone do not prove a changing completion count.
 const sameCount=CompositionBlockSchema.parse({...algorithm,nodes:algorithm.nodes.map(n=>n.id==="flow"?{...n,completion:[{child:"prepare",condition:{kind:"formula",formula:"eq(n,0)"}},{child:"done",condition:{kind:"formula",formula:"gt(n,0)"}}]}:n)});
 assert.equal(inspectCompositionInteraction(sameCount).changed,true);
 assert.equal(inspectCompositionInteraction(sameCount).progressObserved,false);
});

test("Impossible literal checks do not furnish progress evidence; arbitrary labels cannot certify progress",()=>{
 const b=CompositionBlockSchema.parse({...english,nodes:english.nodes.map(n=>n.kind==="textCheck"?{...n,checks:[{id:"a",kind:"wordCountMin",label:"Progress",count:9},{id:"b",kind:"wordCountMax",label:"Complete",count:2}]}:n)});
 assert.equal(inspectCompositionInteraction(b).progressObserved,false);
});
