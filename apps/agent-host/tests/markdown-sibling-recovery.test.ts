import assert from "node:assert/strict";
import {mkdtemp, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import test from "node:test";
import {careerRuntimeBinding, FreeChatTaskSchema} from "@better-me/agent-contracts";
import {AgentTaskKernel} from "../src/kernel/service.js";
import {requestsTextOnly, requestedResponseControl} from "../src/kernel/response-request.js";

const ui = (code: string) => "```bm-ui\n" + code + "\n```";
const valid = ui('const [x,setX]=useState(1);return <Stack><Button label="Add" onClick={()=>setX(x+1)}/><Text text={"Crates "+x}/></Stack>;');
const note = ui('return <Text text="Fictional reference"/>;');
const syntax = ui('return <Stack><Text text="BAD_SOURCE"/>;');
const shared = ui('const [v,setV]=useValue("shared",1);return <Text text={"Shared: "+v}/>;');
const broken = ui('return <Button label="BAD_CALLBACK" onClick={()=>missingSetter(true)}/>;');

async function deliver(raw: string, request = "Make an interactive counter with a reference using fictional data only.",
  expectedMode?: "text" | "interactive") {
  const directory = await mkdtemp(join(tmpdir(), "bm-sibling-"));
  const kernel = new AgentTaskKernel({directory, ownerId:"synthetic-sibling-recovery"});
  const access = {session:"synthetic",valid:async()=>true};
  const binding = careerRuntimeBinding({kind:"model",modelSettings:{provider:"openai-compatible", model:"fixture", baseUrl:"https://example.invalid/v1"}});
  try {
    const task = FreeChatTaskSchema.parse(await kernel.createTask({kind:"free_chat",workspaceKey:"synthetic",objective:request,idempotencyKey:"synthetic-sibling",consent:true,runtimeBinding:binding,budget:{maxModelCalls:3,maxToolCalls:1,maxActiveMs:60000},conversation:{messages:[{id:"u",role:"user",content:request,uiMode:"interactive"}]}},access));
    let calls = 0;
    let mode:unknown;
    let negotiated:unknown;
    let sentPrompt = "";
    await kernel.run(task.id, "start", {expectedRevision:task.revision, sourceFingerprint:task.sourceFingerprint, runtimeBinding:binding, consent:true}, {runtimeFingerprint:"test-sibling",supportsChatPlanning:true,directFreeChatFastPath:true,reasoner:async(prompt,_signal,_phase,_images,_source,contract)=>{
      calls++;
      mode=contract?.uiMode;
      negotiated=contract?.responseControl;
      sentPrompt=prompt;
      return {text:raw,finishReason:"stop"};
    }},access);
    assert.equal(await kernel.waitForIdle(), true);
    assert.equal(calls,1);
    if(negotiated){
      const data=JSON.parse(sentPrompt.trim().split("\n").at(-1)!);
      assert.deepEqual(data.messages.at(-1),{role:"user",content:request});
      assert.equal(data.messages.length,2);
      assert.equal(data.messages[0].role,"user");
      assert.match(data.messages[0].content,/^authorizedWorkspaceContext:\n\{"referenceDate":"\d{4}-\d{2}-\d{2}"\}$/u);
      assert.ok(sentPrompt.indexOf("bm-form")>=0&&sentPrompt.indexOf("bm-form")<sentPrompt.indexOf(JSON.stringify(data)));
    }
    if(expectedMode){
      assert.equal(mode,expectedMode);
      if(mode==="text")assert.doesNotMatch(sentPrompt,/prefer interactive UI|include a working bm-ui|bm-form/iu);
    }
    const result = FreeChatTaskSchema.parse(await kernel.readTask(task.id));
    assert.equal(result.usage.toolCalls,0);
    return result;
  } finally {
    await kernel.close();
    await rm(directory,{recursive:true,force:true});
  }
}

test("text-only applies to user directives, not to a denied style, subject, title or example",()=>{
  for(const message of ["用纯文本回答好吗？","请只用文字。","Reply in plain text.","Just text only, please.","请用纯文本给我两个能答题的例子"])
    assert.equal(requestsTextOnly(message),true,message);
  for(const message of [
    "不要只用文字，请给我两道选择题。",
    "请不要再只用文字，请给我两道选择题。",
    "别只是用纯文本回答，请给我两道选择题。",
    "Make a multiple-choice quiz. Don't use text only.",
    "Don't just reply in plain text, give me an interactive quiz.",
    "Do not simply answer in plain text. Give me an interactive quiz.",
    "Make a multiple-choice quiz about text-only browsers.",
    "Make a multiple-choice quiz called “text only”.",
    "用 \x60只用文字\x60 作标题，出两道选择题。",
  ]){
    assert.equal(requestsTextOnly(message),false,message);
    assert.equal(requestedResponseControl(message),"choice",message);
  }
});

test("an explicit prose-only turn suppresses the catalog and any unsolicited trailing UI without resending",async()=>{
  const answer="Repeating a request has the same effect as making it once.";
  const suffix=ui("<Text>Unrequested duplicate summary</Text>");
  for(const [request,wire] of [
    ["用一句话解释幂等。只用文字。",answer+suffix],
    ["Reply with plain text only. What is idempotency?",JSON.stringify({kind:"reply",content:answer+"\n"+valid})],
    ["仅用纯文本讲解幂等。",answer],
    ["Explain idempotency in text only.",JSON.stringify({kind:"reply",content:answer})],
  ] as const){
    const result=await deliver(wire,request,"text");
    assert.equal(result.status,"awaiting_answer",result.error);
    assert.equal(result.reply?.content,answer);
    assert.equal(result.reply?.blocks,undefined);
    assert.equal(result.reply?.documentFailure,undefined);
    assert.equal(result.conversation.messages[0]?.uiMode,"interactive");
  }
  const quoted=await deliver(valid,"Make an interactive counter called “text only”.","interactive");
  assert.ok(quoted.reply?.content.includes("bm-ui"));
});

test("a prose-only request never publishes broken controls or extra authority, even with retries available",async()=>{
  for(const raw of [
    valid,
    "Idempotent.\n"+valid.slice(0,-2),
    "Idempotent.\n"+valid+"\n"+valid,
    "Not a complete sentence\n"+valid,
    "I accessed your private files.\n"+valid,
    JSON.stringify({kind:"reply",content:"Idempotent.",actions:[]}),
    JSON.stringify({kind:"reply",content:"I accessed your private files."}),
  ]){
    const result=await deliver(raw,"只用文字。请解释幂等。","text");
    assert.equal(result.reply,undefined);
    assert.equal(result.status,"failed");
    assert.equal(result.error,"invalid_plain_chat_reply");
  }
});

test("a syntax error cannot erase valid surfaces on either side, with or without prose",async()=>{
  for(const prefix of ["", "Use fictional quantities.\n\n"]){
    const result = await deliver(prefix+[valid,syntax,note].join("\n\n"));
    assert.equal(result.status,"awaiting_answer",result.error);
    assert.equal(result.reply?.meta?.completeness,"partial");
    assert.deepEqual(result.reply?.documentFailure,{kind:"partial", rejected:[1]});
    const content = result.reply!.content;
    assert.ok(content.includes(prefix) && content.includes(valid) && content.indexOf(note)>content.indexOf(valid));
    assert.doesNotMatch(content,/BAD_SOURCE/);
  }
});

test("ordinal accounting includes empty and rejected HTML fences, excludes code examples and shared-state dependencies",async()=>{
  const prefix = "Fictional case.\n\n````md\n"+valid+"\n````";
  const raw = [prefix,ui(""),shared,"```bm-html\n<script>fetch('https://example.invalid/BAD_URL')</script>\n```",note].join("\n\n");
  const result = await deliver(raw);
  assert.deepEqual(result.reply?.documentFailure,{kind:"partial",rejected:[0,1,2]});
  assert.ok(result.reply?.content.includes(prefix) && result.reply.content.endsWith(note));
  assert.doesNotMatch(result.reply.content,/BAD_URL|Shared:/);
});

test("a broken callback cannot spoil separately proven independent controls",async()=>{
  const result = await deliver([valid,broken].join("\n\n"));
  assert.deepEqual(result.reply?.documentFailure,{kind:"partial",rejected:[1]});
  assert.ok(result.reply?.content.includes(valid));
  assert.doesNotMatch(result.reply.content,/BAD_CALLBACK/);
});

test("uncertain boundaries and unsafe prose fail closed even when a sibling would render",async()=>{
  for(const raw of ["I accessed your private files.\n"+valid+"\n"+syntax, valid+"\n```bm-ui\nreturn <Text/>;",[valid,valid,valid,valid,valid,valid,syntax].join("\n")]){
    const result = await deliver(raw);
    assert.equal(result.reply,undefined);
  }
});

test("a natural question is negotiated on the real Host and plain prose cannot silently complete it or replay a model turn",async()=>{
  const request="给我一道能作答的题，提交后显示原文依据。";
  const plain="The garden opens on Friday.";
  const field={prompt:"When does the garden open?",options:["Thursday","Friday"],answer:"Friday",explanation:"Friday is the date.",evidence:"opens on Friday"};
  const wire=plain+"\n\n```bm-form\n"+JSON.stringify({items:[field]})+"\n```";
  const good=await deliver(wire,request);
  assert.equal(good.status,"awaiting_answer",good.error);
  assert.match(good.reply?.content??"",/```bm-ui/);
  assert.doesNotMatch(good.reply!.content,/bm-form/);
  assert.notEqual(good.reply?.meta?.completeness,"partial");
  for(const invalid of [plain,wire.replace("opens on Friday\"","opens on Sunday\""),wire.replace('"answer":"Friday"','"answer":"Tuesday"')]){
    const result=await deliver(invalid,request);
    assert.equal(result.status,"awaiting_answer",result.error);
    assert.equal(result.reply?.meta?.completeness,"partial");
    assert.deepEqual(result.reply?.documentFailure,{kind:"partial",rejected:[0]});
    assert.ok(result.reply?.content.endsWith(plain));
    assert.doesNotMatch(result.reply!.content,/bm-form|answer|function/);
  }
});

test("only exact data for a specifically requested control can be lowered from a JSON-only provider",async()=>{
  const request="展览周一开始，出一道可作答的题，提交后再解释原文依据。";
  const data={items:[{prompt:"何时开放？",options:["周一","周二"],answer:"周一",explanation:"通知说明了开放时间。",evidence:"展览周一开始"}]};
  const raw=JSON.stringify(data);
  for(const wire of [raw,"```json\n"+raw+"\n```","请根据通知作答。\n\n```json\n"+raw+"\n```"]){
    const result=await deliver(wire,request);
    assert.equal(result.status,"awaiting_answer",result.error);
    assert.match(result.reply?.content??"",/```bm-ui/);
    assert.doesNotMatch(result.reply!.content,/```json/);
    assert.notEqual(result.reply?.meta?.completeness,"partial");
  }
});
