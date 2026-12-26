import assert from "node:assert/strict";
import { test } from "node:test";
import { createCompanionFollowup, companionFollowupKey, canSendCompanionFollowup, hasCompanionFollowupReceipt, mutateCompanionFollowup, readCompanionFollowup } from "../src/lib/companion-followup-queue";
import { activateStorageOwner } from "../src/lib/private-storage";
import type { ChatMessage } from "../src/services/agent-client";
const taskId="ct_"+"a".repeat(32), runtimeId="model:test", parentMessageId="user-original";
const entry=createCompanionFollowup({id:"companion-queued-12345678-1234-1234-1234-123456789abc",text:"follow-up",taskId,parentMessageId,runtimeId});
const parent:ChatMessage={id:parentMessageId,role:"user",content:"original",hostTaskId:taskId};
const reply={id:"reply",role:"assistant",content:"done",meta:{taskId}} as ChatMessage;
function storage(){const data=new Map<string,string>();return {getItem:(k:string)=>data.get(k)??null,setItem:(k:string,v:string)=>data.set(k,v),removeItem:(k:string)=>data.delete(k)} as unknown as Storage;}
test("Follow-up can only send on exact confirmed predecessor and runtime",()=>{
  const progress={taskId,status:"awaiting_answer"};
  assert.equal(canSendCompanionFollowup(entry,[parent,reply],runtimeId,progress),true);
  assert.equal(canSendCompanionFollowup(entry,[parent],runtimeId,{taskId,status:"running"}),false);
  assert.equal(canSendCompanionFollowup(entry,[parent,reply],"other",progress),false);
  assert.equal(canSendCompanionFollowup(entry,[{...parent,id:"other"},reply],runtimeId,progress),false);
  assert.equal(canSendCompanionFollowup({...entry,state:"dispatching"},[parent,reply],runtimeId,progress),false);
});
test("Follow-up save, edit, claim, unknown and receipt cannot duplicate dispatch",()=>{
 const s=storage(),key="scope";
 assert.equal(mutateCompanionFollowup(s,key,old=>old?false:entry),true);
 assert.equal(mutateCompanionFollowup(s,key,old=>old?false:entry),false);
 assert.equal(mutateCompanionFollowup(s,key,old=>old?.state==="queued"?{...old,text:"edited"}:false),true);
 assert.equal(mutateCompanionFollowup(s,key,old=>old?.state==="queued"?{...old,state:"dispatching"}:false),true);
 assert.equal(mutateCompanionFollowup(s,key,old=>old?.state==="queued"?{...old,state:"dispatching"}:false),false);
 const pending=readCompanionFollowup(s.getItem(key))!;
 assert.equal(hasCompanionFollowupReceipt(pending,[parent,reply]),false);
 const sent:ChatMessage={id:entry.id,role:"user",content:"edited",hostTaskId:taskId};
 assert.equal(hasCompanionFollowupReceipt(pending,[parent,reply,sent]),false);
 assert.equal(hasCompanionFollowupReceipt(pending,[parent,reply,sent,{...reply,id:"reply2"}]),true);
 assert.equal(hasCompanionFollowupReceipt(pending,[parent,reply,{...sent,content:"different"},{...reply,id:"reply2"}]),false);
 assert.equal(mutateCompanionFollowup(s,key,()=>undefined),true);
 assert.equal(s.getItem(key),null);
});
test("Owner and scope isolate queues, corrupt storage fails closed",()=>{
 activateStorageOwner("ownerA");const one=companionFollowupKey("thread-1"),two=companionFollowupKey("thread-2");
 activateStorageOwner("ownerB");const other=companionFollowupKey("thread-1");activateStorageOwner(undefined);
 assert.notEqual(one,two);assert.notEqual(one,other);
 const s=storage();s.setItem(one,"bad");assert.equal(mutateCompanionFollowup(s,one,()=>entry),false);assert.equal(s.getItem(one),"bad");
});
