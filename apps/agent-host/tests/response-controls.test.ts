import assert from "node:assert/strict";
import test from "node:test";
import {probeCatalogInteraction} from "../src/kernel/catalog-interaction-proof.js";
import {parseSourceFreeMarkdownReply} from "../src/kernel/markdown-reply-wire.js";
import {careerTaskProtocol} from "../src/kernel/model-protocol.js";
import {requestedResponseControl} from "../src/kernel/response-controls.js";
import {validateExplicitPresentation} from "../src/kernel/reply-document-acceptance.js";

const choice = "帮我读一下这份虚构通知，出两道可以作答的题，答完再解释原文依据。";
const draft = "给一个可编辑的小练习，让我先写再给反馈。";
const passage = "The exhibit opens Monday. Tickets are free on Tuesday.";
const first = {prompt:"When does the exhibit open?", options:["Monday","Tuesday"], answer:"Monday", explanation:"This is the opening day.", evidence:"opens Monday"};
const second = {prompt:"When are tickets free?", options:["Sunday","Tuesday"], answer:"Tuesday", explanation:"This concerns the ticket price.", evidence:"free on Tuesday"};
const wire=(data:unknown)=>passage+"\n\n\x60\x60\x60bm-form\n"+JSON.stringify(data)+"\n\x60\x60\x60";
const signal = new AbortController().signal;

test("specific response affordances are independent of subject, ordinary conversation stays ordinary",()=>{
  for(const prompt of [choice,"给我两个能答题的例子，最后再展示解释","用虚构数据出一道可选答案的交互题，提交后显示原文依据。","Make a short quiz. Let me choose an answer and show feedback after I submit."])assert.equal(requestedResponseControl(prompt),"choice",prompt);
  for(const prompt of [draft,"给我可编辑的多行写作区，写好后放到聊天草稿再发送。","请设计一个练习，让我输入自己的回答并获得点评。","Give me a writing exercise where I can edit my draft and get feedback."])assert.equal(requestedResponseControl(prompt),"draft",prompt);
  for(const prompt of ["早上好","我该怎么选岗位？","直接告诉我选择题的答案","逐句跟我练口语，等我回答后再追问","同事问‘让我选答案再提交’，这句话是什么意思？","不要设计选择题，只用文字解释","请用纯文本给我两个能答题的例子","怎么设计一个可选答案的交互题？","Write React code for an interactive quiz allowing me to choose an answer.","Review my draft. Could this be clearer?","Build a chart and show a slider.","给我三个例子方便讲解，不用作答。"])assert.equal(requestedResponseControl(prompt),undefined,prompt);
});

test("only the Host-negotiated reply-only wire advertises bounded response data",()=>{
  const protocol=(opts:Record<string,unknown>)=>careerTaskProtocol("free_chat",undefined,{mode:"cloud_presentation",program:false,...opts});
  assert.match(protocol({uiMode:"auto",responseControl:"choice"}).instructions,/bm-form/);
  assert.match(protocol({uiMode:"interactive",responseControl:"draft"}).instructions,/bm-form/);
  assert.doesNotMatch(protocol({uiMode:"auto"}).instructions,/bm-form/);
  assert.throws(()=>protocol({uiMode:"text",responseControl:"draft"}));
  assert.throws(()=>protocol({uiMode:"auto",program:true,authorProfile:"program-jsx-experiment",responseControl:"choice"}));
});

test("multi-choice state must survive every selection and show actual feedback on submit",async()=>{
  const content=parseSourceFreeMarkdownReply(wire({items:[first,second]}),{kind:"choice",request:choice}).content;
  assert.ok(content.startsWith(passage));assert.doesNotMatch(content,/bm-form/);
  const proof=await probeCatalogInteraction(content,choice,signal);
  assert.equal(proof?.valid,true,JSON.stringify(proof));
  assert.equal(proof?.submittedFeedback,true,JSON.stringify(proof));
  assert.equal(proof?.answeredChoices,2);
  assert.doesNotThrow(()=>validateExplicitPresentation(choice,{content},proof));
  assert.throws(()=>validateExplicitPresentation(choice,{content:passage}),/requested_/);
  const noSubmit="It is a quiz.\n\x60\x60\x60bm-ui\nconst [x,s]=useState('');return <Stack><Radio options={['A','B']} value={x} onChange={s}/><Progress value={x?1:0} max={1}/><Button label='Check' onClick={()=>{}}/></Stack>;\n\x60\x60\x60";
  const invalid=await probeCatalogInteraction(noSubmit,choice,signal);
  assert.throws(()=>validateExplicitPresentation(choice,{content:noSubmit},invalid),/requested_/);
});

test("a draft is editable, resettable and staged exactly, never auto-sent or graded by a keyword",async()=>{
  const content=parseSourceFreeMarkdownReply(wire({label:"Your reply",placeholder:"What would you recommend?"}),{kind:"draft",request:draft}).content;
  const proof=await probeCatalogInteraction(content,draft,signal);
  assert.ok(proof?.valid&&proof.edited===1&&proof.reset&&proof.stageDraft,JSON.stringify(proof));
  assert.doesNotThrow(()=>validateExplicitPresentation(draft,{content},proof));
  assert.throws(()=>validateExplicitPresentation(draft,{content:passage}),/requested_/);
});

test("malformed, mismatched, invented and privileged form fields cannot become executable source",async()=>{
  const opts={kind:"choice" as const,request:choice};
  for(const item of [{...first,answer:"Friday"},{...first,evidence:"not present"},{...first,options:["Monday","Monday"]},{...first,command:"run"},{...first,explanation:"I accessed your private files."}]){
    assert.throws(()=>parseSourceFreeMarkdownReply(wire({items:[item,second]}),opts),/invalid_plain_chat_reply/);
  }
  assert.throws(()=>parseSourceFreeMarkdownReply(wire({items:[first]}),opts),/invalid_plain_chat_reply/);
  assert.throws(()=>parseSourceFreeMarkdownReply(wire({items:[first,second]}),{kind:"draft",request:draft}),/invalid_plain_chat_reply/);
  const escaped={...first,prompt:'"; throw Error("escaped"); // </Radio> \x60\x60\x60'};
  const content=parseSourceFreeMarkdownReply(wire({items:[escaped,second]}),opts).content;
  assert.doesNotMatch(content,/<\/Radio>/);
  assert.ok((await probeCatalogInteraction(content,choice,signal))?.valid);
});
