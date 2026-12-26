import test from "node:test";
import assert from "node:assert/strict";
import * as contracts from "@better-me/agent-contracts";
import { planChatIntent, planChatDelivery } from "../src/kernel/free-chat.js";
import { deliveryProtocol } from "../src/kernel/chat-delivery.js";

const request = "帮我准备一下英文自我介绍和英语口语，书面语的突击训练";
test("sourced practice preserves planned review, avoids gratuitous translations and repeated citation indices", () => {
  const task={kind:"free_chat",turn:1,events:[],runtimeBinding:{id:"antigravity:example",location:"cloud"},conversation:{messages:[{id:"u",role:"user",content:request,adaptiveUi:true as const,uiMode:"auto"}],context:{resumeSummary:{headline:"Fictional developer",skills:["Go"]}}}} as unknown as contracts.FreeChatTask;
  const skills={loaded:[],canLoad:true};
  const initial = planChatIntent(task,[],skills);

  assert.doesNotMatch(initial.prompt,/Fictional developer/);
  const draft = planChatDelivery(task,[{kind:"chat_delivery",turn:1,state:{plan:{kind:"plan_delivery",count:0,criteria:["intro","practice"],languages:["en"]}}}],undefined,skills)!;
  assert.match(draft.prompt,/Fictional developer/);

  assert.match(deliveryProtocol({phase:"review",criteriaCount:2,count:0}).instructions,/省略 itemNos/);
});

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { AgentTaskKernel } from "../src/kernel/service.js";

for (const provider of ["ollama","openai-compatible"] as const) {
  test(provider+" read-only rehearsal with a résumé uses one reply call and no UI proof or delivery review", async t=>{
    const directory=await mkdtemp(join(tmpdir(),"practice-test-"));
    const kernel=new AgentTaskKernel({ownerId:"fixture",directory});
    t.after(async()=>{await kernel.close();await rm(directory,{recursive:true,force:true});});
    const access={session:"synthetic",valid:async()=>true};
    const runtimeBinding=contracts.careerRuntimeBinding({kind:"model",modelSettings:{provider,model:"test",baseUrl:provider==="ollama"?"http://127.0.0.1:11434/v1":"https://example.invalid/v1"}});
    const task=contracts.FreeChatTaskSchema.parse(await kernel.createTask({kind:"free_chat",workspaceKey:"synthetic",objective:request,consent:true,idempotencyKey:"synthetic-practice",runtimeBinding,
      conversation:{messages:[{role:"user",content:request,id:"u",adaptiveUi:true as const,uiMode:"auto"}],context:{resumeSummary:{headline:"Fictional developer",skills:["Go"]}}}},access));
    const calls:string[]=[];
    const answer="I build inventory software with Go.\n\nWhat trade-off did you make?\n\nWrite a status update that identifies one risk.";
    await kernel.run(task.id,"start",{runtimeBinding,expectedRevision:task.revision,sourceFingerprint:task.sourceFingerprint,consent:true},{
      runtimeFingerprint:"test",supportsChatPlanning:true,directFreeChatFastPath:provider==="ollama",readLocalChatWindow:async()=>8192,
      reasoner:async(prompt,_s,_ph,_i,_c,contract,_r,_b,_o,preview,native)=>{
        calls.push(prompt); assert.ok(!preview && !native);
        assert.equal(contract?.adaptive,true);
        return JSON.stringify({blocks:[{type:"speech",lang:"en-US",text:answer}]});
      }},access);
    for(let i=0;i<300;i++){
      const done=contracts.FreeChatTaskSchema.parse(await kernel.readTask(task.id));
      if(done.status==="running"){await delay(10);continue;}
      assert.equal(done.reply?.content,answer,done.error);assert.equal(calls.length,1);
      assert.match(calls[0]!,/Fictional developer/);
      assert.equal(done.usage.toolCalls,0);
      assert.ok(!done.events.some(e=>/criteria|evidence checked/.test(e.detail)));
      return;
    }
    assert.fail("timeout");
  });
}

import { prepareAdaptiveReply } from "../src/kernel/adaptive-reply.js";


test("a one-call rehearsal cannot swallow explicit control, source, action, quota requirements", () => {
  const prepare = (content:string, history = false) => {
    const latest = {id:"today", role:"user" as const, content, adaptiveUi:true as const,uiMode:"auto" as const};
    const task = {
      events:[],runtimeBinding:{id:"cloud:fixture",location:"cloud"},usage:{toolCalls:0},
      conversation:{messages:history?[{role:"assistant",content:"Earlier"},latest]:[latest],
        context:{resumeSummary:{headline:"Test",skills:["Go"]}}},
    } as unknown as contracts.FreeChatTask;
    return prepareAdaptiveReply(task,/三道题/u);
  };
  assert.ok(prepare(request));
  assert.ok(prepare(request,true));
  assert.ok(prepare("解释数据库索引"));
  for(const other of ["只用纯文本回答","帮我练习英语口语，给我选择题，答完给出反馈，附上自检",
    "陪我练英语口语，出三道题","陪我练英语口语，写入简历","给我一份14天英语写作训练计划表",
    "Please practice English speaking and save a file","练习英语写作，请联网检索例句"]) {
    assert.equal(prepare(other),undefined,other);
  }
});

test("an old private answer is absent after either revocation or replacement",()=>{
  for (const context of [undefined,{resumeSummary:{headline:"new-grant",skills:[]}}]){
    const task={events:[],contextStartId:"new",runtimeBinding:{id:"cloud:fixture",location:"cloud"},usage:{toolCalls:0},
      conversation:{context,messages:[{id:"old",role:"user",content:"Remember my preference"},
        {id:"a",role:"assistant",content:"UNSHARED_BACKGROUND"},{id:"new",role:"user",content:"Help me rehearse",adaptiveUi:true}]}} as unknown as contracts.FreeChatTask;
    const prompt=prepareAdaptiveReply(task,/exact/u)?.prompt;
    assert.ok(prompt);
    assert.doesNotMatch(prompt,/UNSHARED_BACKGROUND/);
    assert.match(prompt,/Remember my preference/);
    if(context)assert.match(prompt,/new-grant/);
  }
});
