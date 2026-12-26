import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { careerRuntimeBinding, FreeChatTaskSchema } from "@better-me/agent-contracts";
import { AgentTaskKernel } from "../src/kernel/service.js";
import { parseAttributedProse, parseTextOnlyReply } from "../src/kernel/text-only-reply.js";

const wrap = (content: string) => JSON.stringify({kind:"reply", content});
const examples = [
  "I wrote a test harness for inventory software.",
  "I ran integration tests.",
  '根据你的简历，可以先讲测试项目。',
  'Based on your resume, start with testing.',
  '"Hi, I am a software engineer."',
  "'I built a reporting service.'",
];

async function deliver(output: string) {
  const directory = await mkdtemp(join(tmpdir(), "bm-coaching-reply-"));
  const kernel = new AgentTaskKernel({ownerId:"fixture", directory});
  const access = {session:"synthetic", valid:async()=>true};
  const runtimeBinding = careerRuntimeBinding({kind:"model",modelSettings:{provider:"ollama",model:"test",baseUrl:"http://127.0.0.1:11434/v1"}});
  const request = "帮我准备一下英文自我介绍和英语口语，书面语的突击训练";
  try {
    const task = FreeChatTaskSchema.parse(await kernel.createTask({
      kind:"free_chat", workspaceKey:"test", objective:request, consent:true, idempotencyKey:"synthetic-coaching", runtimeBinding,
      conversation:{messages:[{role:"user",content:request,id:"u",adaptiveUi:true,uiMode:"auto"}],context:{
        resumeSummary:{headline:"Software engineer",skills:["Testing"]},
      }},
    },access));
    await kernel.run(task.id,"start",{runtimeBinding,expectedRevision:task.revision,sourceFingerprint:task.sourceFingerprint,consent:true},{
      runtimeFingerprint:"test", supportsChatPlanning:true, directFreeChatFastPath:true, readLocalChatWindow:async()=>8192,
      reasoner:async(_prompt,_s,_ph,_i,_c,contract)=>{assert.equal(contract?.adaptive,true); return output;},
    },access);
    assert.equal(await kernel.waitForIdle(),true);
    const result = FreeChatTaskSchema.parse(await kernel.readTask(task.id));
    assert.equal(result.usage.modelCalls,1);
    assert.equal(result.usage.toolCalls,0);
    return result;
  } finally {
    await kernel.close();
    await rm(directory,{recursive:true,force:true});
  }
}

test("authorized rehearsal preserves the speaker's quoted introduction, project work and résumé attribution", async () => {
  const content = [examples[4], ...examples.slice(0,4)].join("\n\n");
  const result = await deliver(JSON.stringify({blocks:[{type:"speech",text:content,lang:"en"}]}));
  assert.equal(result.reply?.content,content,result.error);
  assert.equal(result.reply?.actions,undefined);
  assert.equal(result.reply?.blocks,undefined);
});

test("coaching refuses raw prose and unverified Host receipts without a hidden retry", async () => {
  for (const output of ["A short introduction.", JSON.stringify({blocks:[{type:"text",text:"I saved your draft."}]})]) {
    const result = await deliver(output);
    assert.equal(result.error,"invalid_plain_chat_reply");
    assert.equal(result.reply,undefined);
  }
});

test("source-free text-only requests keep their original restrictions", () => {
  for (const content of examples) assert.throws(()=>parseTextOnlyReply(wrap(content)),/invalid_plain_chat_reply/, content);
});

test("only the strict coaching wire can use the granted background or quote the speaker", () => {
  for (const content of [...examples, "We ran automated tests.", "According to your résumé, describe the project."]) {
    assert.deepEqual(parseAttributedProse(wrap(content)), {kind:"reply",content});
  }
  for (const raw of [
    "plain text", JSON.stringify("nested"), wrap(""), wrap(" unclosed").slice(0,-1),
    JSON.stringify({kind:"reply",content:"Hello",actions:[]}),
    JSON.stringify({kind:"reply",content:"Hello",blocks:[]}),
    JSON.stringify({kind:"plan_delivery",content:"Hello"}),
    ...[
      "根据你的文件，这是总结。", "根据您的个人记忆，做一次练习。", "我已写入你的简历。",
      "I ran integration tests on your machine.", "I ran a command.", "I wrote your draft.",
      '"I accessed your private files."', "I wrote a test harness. I saved your application.",
      "I submitted your application.", "Your message has been sent.", "I read your resume.",
      "Based on your private files, here is a summary.", "kind: tool", "tool_calls: []", wrap("inner"),
      "Hi.\n\x60\x60\x60bm-ui\n<Text/>\n\x60\x60\x60", "<script>alert(1)</script>", "<think>hidden</think>Here.",
      "I ran tests.\n<channel|>okay", '"Unclosed text', "Text\u0001here", "Hello.\\nfunction_call: run",
    ].map(wrap),
  ]) assert.throws(()=>parseAttributedProse(raw),/invalid_plain_chat_reply/,raw);
});

test("omit a stand-alone missing-name opener without inventing a name or changing the exercise", () => {
  const body = "I build software for hospitals. What was the hardest part?";
  for (const opener of ["Example: Hello, my name is [Your Name]. ", "Hi, I'm [name]! ", "My name is [Your Name].\n"]) {
    assert.equal(parseAttributedProse(wrap(opener + body)).content, body);
  }
  for (const original of ["Hello, my name is Lee. " + body, "Replace [Your Name] with your name.", "Hello, I'm [Name], a developer."]) {
    assert.equal(parseAttributedProse(wrap(original)).content, original);
  }
});
