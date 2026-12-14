import assert from "node:assert/strict";
import test from "node:test";
import http from "node:http";
import { once } from "node:events";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { MemorySaver } from "@langchain/langgraph";
import { CareerTaskSchema, CorrectionMemoryItem, careerRuntimeBinding, type CareerTask } from "@better-me/agent-contracts";
import { careerTaskSourceFingerprint } from "@better-me/core";
import { createInitialDocument } from "@better-me/storage";
import { createAgentServer } from "../src/server.js";
import { registerTestIdentity } from "./fixtures/identity.js";

/** Telemetry stays content-free. Owner-visible digests are checked separately. */
const telemetry = (trace: unknown) => { const { digest: _d, memory: _m, compaction: _c, ...rest } = (trace ?? {}) as Record<string, unknown>; return rest; };
const digestSecrets = /apiKey|sourceFingerprint|providerObservation|providerCallOrdinal|Authorization|Bearer /u;


test("text writing uses two explicit task turns, confirms the exact plan, and restart/read/repeated commands never redispatch", { timeout: 60_000 }, async () => {
  const directory=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),"betterme-text-http-")));
  let calls=0, lastPrompt="";
  const provider=http.createServer(async(req,res)=>{
    let bytes=""; for await(const chunk of req)bytes+=chunk;
    const body=JSON.parse(bytes),prompt=body.messages.at(-1).content;
    lastPrompt = prompt;
    const state=JSON.parse(prompt.split("\n\n").at(-1));
    calls++;
    const own=state.evidence.find((e:{sourceId:string})=>e.sourceId==="resume:f");
    const omitted=state.evidence.find((e:{sourceId:string})=>e.sourceId==="resume:g");
    const output=state.rewriteSources ? {kind:"source_rewrites",selectedIds:[],rewrites:[
      {fieldId:"f",sentenceIndex:0,text:"维护既有缓存测试。"},
      {fieldId:"g",sentenceIndex:0,text:"整理旧资料，耗时减少 98%。"},
    ]}:state.writingPhase==="plan"?{kind:"material_plan",selections:[
      {fieldId:"f",include:true,reason:"缓存测试与岗位直接相关。",evidenceIds:[own.id]},
      {fieldId:"g",include:false,reason:"旧资料未体现本岗位关注点，保留原稿不删除。",evidenceIds:[omitted.id]},
    ],questions:[{id:"q1",fieldId:"f",question:"缓存测试中你实际补了什么？没有记录的指标可以说未知。",evidenceIds:[own.id]}]}:
      {kind:"draft",patches:[{fieldId:"f",targetRef:state.resume.fields[0].targetRef,originalText:"维护缓存测试。",proposedText:"维护缓存测试并补充异常分支。",evidenceIds:[own.id,...state.evidence.filter((e:{sourceId:string})=>e.sourceId.startsWith("answer:")).map((e:{id:string})=>e.id)],rationale:"仅采用已确认的实际补充。"}],unknowns:["耗时和上线指标未知，不填写数字。"]};
    const usage=state.writingPhase==="plan"?{prompt_tokens:37,completion_tokens:11,total_tokens:48}:undefined;
    res.setHeader("Content-Type","application/json");res.end(JSON.stringify({id:"text-fixture",object:"chat.completion",model:body.model,usage,choices:[{index:0,finish_reason:"stop",message:{role:"assistant",content:JSON.stringify(output)}}]}));
  });
  provider.listen(0,"127.0.0.1");await once(provider,"listening");const pa=provider.address();assert.ok(pa&&typeof pa!=="string");
  const runtime={kind:"model" as const,modelSettings:{provider:"custom" as const,model:"text-fixture",baseUrl:`http://127.0.0.1:${pa.port}/v1`,apiKey:"SYNTHETIC-TEXT-KEY-NEVER-SAVE"}},runtimeBinding=careerRuntimeBinding(runtime);
  let server:http.Server|undefined,base="";
  const open=async()=>{server=createAgentServer({host:"127.0.0.1",port:0,authToken:"text-token",allowedOrigins:[],runtimeDefinitions:[],identityDirectory:path.join(directory,"accounts"),runsDirectory:path.join(directory,"runs"),understandingDirectory:path.join(directory,"understanding"),checkpointer:new MemorySaver() as never});await once(server,"listening");const address=server.address();assert.ok(address&&typeof address!=="string");base=`http://127.0.0.1:${address.port}`;};
  const close=async()=>{if(server){const current=server;server=undefined;await new Promise<void>(resolve=>current.close(()=>resolve()));}};
  let identity:Awaited<ReturnType<typeof registerTestIdentity>>;
  const call=(route:string,body?:unknown)=>fetch(`${base}/api/v1/agent/tasks${route}`,{method:body===undefined?"GET":"POST",headers:{...identity.headers,Authorization:"Bearer text-token","Content-Type":"application/json"},...(body===undefined?{}:{body:JSON.stringify(body)})});
  const task=async(res:Response)=>{const body=await res.json();assert.ok(res.ok,JSON.stringify(body));return CareerTaskSchema.parse(body.task);};
  const poll=async(id:string)=>{for(let n=0;n<100;n++){const t=await task(await call(`/${id}`));if(t.status!=="running")return t;await delay(20);}throw Error("text fixture did not settle");};
  const command=(t:CareerTask)=>({expectedRevision:t.revision,sourceFingerprint:t.resume.sourceFingerprint,runtimeBinding,runtime,consent:true});
  try{
    await open();identity=await registerTestIdentity(base,"text-token","text-only-synthetic");
    const input={workflow:"text_v1",idempotencyKey:"text-loop-stable-command-1",workspaceKey:"synthetic-text",objective:"先选材与追问，确认后成稿。",runtimeBinding,consent:true,budget:{maxModelCalls:2,maxToolCalls:1,maxActiveMs:300000},job:{title:"合成测试岗位",company:"",description:"缓存测试与异常分支。"},resume:{id:"synthetic-r",name:"合成简历",sourceFingerprint:"synthetic-version-1",fields:[{id:"f",targetRef:{kind:"profile_headline",locale:"zh"},originalText:"维护缓存测试。"},{id:"g",targetRef:{kind:"claim_text",experienceId:"synthetic-e",claimId:"synthetic-c",locale:"zh"},originalText:"整理旧资料。"}]}};
    for (const toolPolicy of [
      { allowBuild: true, installedVersionIds: [] },
      { allowBuild: false, installedVersionIds: [`tool_${"a".repeat(32)}`] },
    ]) {
      const response = await call("", { ...input, toolPolicy });
      assert.equal(response.status, 422);
      assert.equal((await response.json()).error, "writing_text_only_no_tools");
      assert.equal(calls, 0);
    }
    const historyId = "synthetic-memory-source-history";
    let t=await task(await call("",{ ...input, sourceHistoryId: historyId }));assert.equal(calls,0);
    assert.equal((await call(`/${t.id}/start`,command(t))).status,202);t=await poll(t.id);
    assert.equal(t.status,"awaiting_answer");assert.equal(calls,1);assert.ok(t.writingPlan?.hash);assert.equal(t.writingPlan?.selections.length,2);assert.equal(t.draft,undefined);
    await close();await open();for(let n=0;n<3;n++)t=await task(await call(`/${t.id}`));assert.equal(calls,1);
    const confirmation={planHash:t.writingPlan!.hash,selectedFieldIds:["f"],answers:[{questionId:"q1",text:"我维护缓存测试并补充异常分支，耗时与上线指标未知。"}],confirmed:true};
    assert.equal((await call(`/${t.id}/answer`,{...command(t),answer:JSON.stringify({...confirmation,planHash:"stale"})})).status,422);assert.equal(calls,1);
    assert.equal((await call(`/${t.id}/answer`,{...command(t),answer:JSON.stringify({...confirmation,confirmed:false})})).status,422);assert.equal(calls,1);
    const grant={...command(t),answer:JSON.stringify(confirmation)};
    assert.equal((await call(`/${t.id}/answer`,grant)).status,202);assert.equal((await call(`/${t.id}/answer`,grant)).status,409);
    t=await poll(t.id);assert.equal(t.status,"awaiting_review");assert.equal(t.draft?.patches.length,1);assert.equal(t.writingConfirmation?.answers[0]?.text,confirmation.answers[0]!.text);assert.equal(calls,2);
    const receipt={expectedRevision:t.revision,draftHash:t.draft!.hash,versionId:"synthetic-edition-1",receiptId:"synthetic-receipt-1",approvedPatchIds:t.draft!.patches.map(p=>p.id)};
    t=await task(await call(`/${t.id}/receipt`,receipt));assert.equal(t.status,"completed");assert.equal((await task(await call(`/${t.id}/receipt`,receipt))).receipt?.versionId,receipt.versionId);
    await close();await open();assert.equal((await task(await call(`/${t.id}`))).status,"completed");assert.equal(calls,2);
    const raw=await fs.readFile(path.join(directory,"accounts","owners",identity.principal.id,"career-tasks-v1",`${t.id}.json`),"utf8");assert.ok(!raw.includes(runtime.modelSettings.apiKey));
    const rows=JSON.parse(raw).recent.filter((r:{writingPhase?:string})=>r.writingPhase);
    assert.deepEqual(rows.map((r:{providerCallOrdinal:number})=>r.providerCallOrdinal),[1,2]);
    assert.deepEqual(rows.map((r:{writingPhase:string})=>r.writingPhase),["resume_text_plan","resume_text_draft"]);
    const timings=rows.map((r:{providerObservation:{wallMs:number}})=>r.providerObservation.wallMs);
    assert.ok(timings.every((ms:number)=>Number.isSafeInteger(ms)&&ms>=0));
    assert.deepEqual(rows.map((r:{providerObservation:unknown})=>r.providerObservation),[
      {wallMs:timings[0],inputTokens:37,outputTokens:11},{wallMs:timings[1]},
    ]);
    assert.doesNotMatch(JSON.stringify(t),/providerObservation|providerCallOrdinal/);
    const planCall = t.events.find(entry => entry.trace?.phase === "resume_text_plan" && entry.kind === "model");
    const planResult = t.events.find(entry => entry.trace?.resultOf === planCall?.sequence);
    assert.ok(planCall?.trace?.context);
    assert.equal(planResult?.trace?.inputTokens, 37);
    assert.equal(planResult?.trace?.outputTokens, 11);
    assert.equal(planResult?.trace?.outcome, "ok");
    assert.ok(planCall.trace.context.beforeBytes > planCall.trace.context.afterBytes);
    for (const key of ["beforeBytes", "afterBytes"] as const) {
      assert.equal(planCall.trace.context.parts.reduce((n, part) => n + part[key], 0), planCall.trace.context[key]);
    }
    assert.doesNotMatch(JSON.stringify(t.events.map(entry => telemetry(entry.trace))), /我维护缓存测试|合成补充材料|sourceFingerprint|apiKey/);
    assert.doesNotMatch(JSON.stringify(t.events.map(entry => entry.trace)), digestSecrets);
    const restore = async (kind: "question" | "answer" | "draft" | "receipt") => {
      const selected = t.events.find(entry => entry.kind === kind)!;
      return task(await call(`/${t.id}/fork`, {
        expectedRevision: t.revision, sourceFingerprint: t.resume.sourceFingerprint, checkpointSequence: selected.trace!.restartFrom!,
        eventSequence: selected.sequence, note: "", idempotencyKey: "restore-node-" + kind,
      }));
    };
    for (const kind of ["question", "answer"] as const) {
      const branch = await restore(kind);
      assert.equal(branch.status, "awaiting_answer");
      assert.deepEqual(branch.writingPlan, t.writingPlan);
      assert.equal(branch.writingConfirmation, undefined);
      assert.equal(branch.evidence.some(item => item.sourceId.startsWith("answer:")), false);
    }
    for (const kind of ["draft", "receipt"] as const) {
      const branch = await restore(kind);
      assert.equal(branch.status, "awaiting_review");
      assert.equal(branch.receipt, undefined);
      assert.deepEqual(branch.draft?.patches, t.draft?.patches);
      assert.notEqual(branch.draft?.hash, t.draft?.hash);
      assert.equal(branch.draft?.semanticReview?.draftHash, branch.draft?.hash);
    }
    assert.equal(calls, 2, "inspecting or restoring an approval does not dispatch or publish");
    assert.deepEqual((await task(await call(`/${t.id}`))).receipt, t.receipt);

    const document = createInitialDocument();
    const source = document.resumeViews[0]!;
    const experience = document.factBase.experiences[0]!;
    const claim = experience.claims[0]!;
    document.factBase.profile.headline = { zh: "维护缓存测试。" };
    claim.text.zh = "整理旧资料。";
    const rewriteInput = {
      ...input, writingPolicy: "source_rewrite", idempotencyKey: "synthetic-source-rewrite",
      budget: { ...input.budget, maxModelCalls: 5 },
      workspaceKey: document.documentId!, sourceHistoryId: "history-exact-source-001",
      resume: { id: source.id, name: source.name, sourceFingerprint: await careerTaskSourceFingerprint(document, source.id),
        fields: [input.resume.fields[0], { ...input.resume.fields[1], targetRef: { kind: "claim_text", experienceId: experience.id, claimId: claim.id, locale: "zh" } }] },
      materials: [{ id: "synthetic-note", label: "补充材料", text: "合成补充材料，供撤回验证。", kind: "user_statement" }],
    };
    let rewrite=await task(await call("",rewriteInput));
    rewrite = await task(await call(`/${rewrite.id}/shared/source`, { expectedRevision: rewrite.revision, consent: true, document }));
    assert.equal(rewrite.sharedWorkspace, true);
    assert.equal((await call(`/${rewrite.id}/start`,command(rewrite))).status,202);
    rewrite=await poll(rewrite.id);
    assert.equal(rewrite.status,"awaiting_answer");
    const useExisting={planHash:rewrite.writingPlan!.hash,selectedFieldIds:["f","g"],confirmed:true,
      answers:rewrite.writingPlan!.questions.map(q=>({questionId:q.id,text:"没有补充"}))};
    assert.equal((await call(`/${rewrite.id}/answer`,{...command(rewrite),answer:JSON.stringify(useExisting)})).status,202);
    rewrite=await poll(rewrite.id);
    assert.equal(rewrite.status,"awaiting_review");
    assert.deepEqual(rewrite.draft?.patches.map(item=>item.proposedText),["维护既有缓存测试。"]);
    assert.match(rewrite.draft!.unknowns[0]!,/字段「g」.*保留原文/);
    assert.equal(rewrite.evidence.some(item=>item.sourceId.startsWith("answer:")),false);
    assert.ok(rewrite.draft?.semanticReview?.flaggedPatchIds.includes(rewrite.draft.patches[0]!.id));

    const { workflow: _workflow, writingPolicy: _policy, ...followUp } = rewriteInput;
    const request={...followUp,idempotencyKey:"synthetic-follow-up",investigation:{workflowTaskId:rewrite.id,draftHash:rewrite.draft!.hash,unverifiedIndexes:[0]}};
    assert.equal((await call("",{...request,investigation:{...request.investigation,draftHash:"outdated-hash"}})).status,409);
    assert.equal((await call("",{...request,investigation:{...request.investigation,unverifiedIndexes:[1]}})).status,422);
    const investigation=await task(await call("",request));
    assert.deepEqual(investigation.investigation,{workflowTaskId:rewrite.id,draftHash:rewrite.draft!.hash,questions:rewrite.draft!.unknowns});
    assert.equal(investigation.status,"ready");
    assert.equal(calls,4,"preparing an investigation does not dispatch a model");

    const firstNode = rewrite.checkpoints?.find(node => node.kind === "created");
    assert.ok(firstNode);
    assert.deepEqual(rewrite.checkpoints?.map(node => node.kind), ["created", "question", "answer", "draft"]);
    assert.equal(rewrite.checkpoints?.at(-1)?.parentSequence, rewrite.checkpoints?.at(-2)?.sequence);
    const forkRequest = { expectedRevision: rewrite.revision, sourceFingerprint: rewrite.resume.sourceFingerprint,
      checkpointSequence: firstNode.sequence, note: "重跑时先核对缓存测试的表达", idempotencyKey: "synthetic-fork-request-01" };
    const fork = await task(await call(`/${rewrite.id}/fork`, forkRequest));
    assert.equal(fork.parentTaskId, rewrite.id);
    assert.equal(fork.sourceHistoryId, rewrite.sourceHistoryId);
    assert.equal(fork.status, "ready");
    assert.equal(fork.draft, undefined);
    assert.equal(fork.receipt, undefined);
    assert.equal((await task(await call(`/${rewrite.id}/fork`, forkRequest))).id, fork.id);
    assert.equal((await call(`/${rewrite.id}/fork`, { ...forkRequest, note: "不同批注" })).status, 409);
    assert.equal(calls, 4, "fork only prepares a new branch");

    const otherLogin = await fetch(base + "/api/v1/agent/identity/sign-in", {
      method: "POST", headers: { Authorization: "Bearer text-token", "Content-Type": "application/json" },
      body: JSON.stringify({ username: identity.principal.username, password: "synthetic-only-password-2026" }),
    });
    assert.equal(otherLogin.status, 200, await otherLogin.clone().text());
    const otherSession = otherLogin.headers.getSetCookie()[0]!.split(";")[0]!;
    const fromDesktop = (route: string, body?: unknown, session = otherSession, owner = identity.principal.id) =>
      fetch(base + "/api/v1/agent/tasks" + route, {
        method: body === undefined ? "GET" : "POST",
        headers: { Cookie: session, "X-BetterMe-Owner": owner, Authorization: "Bearer text-token", "Content-Type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    assert.notEqual(otherSession, identity.cookie);
    const review = { expectedRevision: rewrite.revision, consent: true, draftHash: rewrite.draft!.hash,
      approvedPatchIds: rewrite.draft!.patches.map(patch => patch.id) };
    assert.equal((await call(`/${rewrite.id}/shared/adopt`, review)).status, 422);
    const approved = { ...review, acknowledgedSemanticPatchIds: review.approvedPatchIds };
    const saved = await Promise.all([
      fromDesktop(`/${rewrite.id}/shared/adopt`, approved).then(task),
      call(`/${rewrite.id}/shared/adopt`, approved).then(task),
    ]);
    assert.ok(saved[0]!.receipt);
    assert.deepEqual(saved[0]!.receipt, saved[1]!.receipt);
    const readEdition = async (response: Response) => {
      assert.equal(response.status, 200, await response.clone().text());
      return response.json();
    };
    const edition = await readEdition(await fromDesktop(`/${rewrite.id}/shared/edition`));
    assert.equal(edition.resumeId, saved[0]!.receipt!.versionId);
    assert.equal(edition.document.resumeViews.find((row: { id: string }) => row.id === edition.resumeId).isolatedFactBase.profile.headline.zh, "维护既有缓存测试。");
    assert.equal(edition.document.resumeViews.length, 1);
    assert.deepEqual(await readEdition(await call(`/${rewrite.id}/shared/edition`)), edition);
    const stranger = await registerTestIdentity(base, "text-token", "separate-synthetic-account");
    assert.equal((await fromDesktop(`/${rewrite.id}/shared/edition`, undefined, stranger.cookie, stranger.principal.id)).status, 404);
    const answeredNode = rewrite.checkpoints?.find(node => node.kind === "answer");
    assert.ok(answeredNode?.confirmationHash);
    const rerun = await task(await fromDesktop(`/${rewrite.id}/fork`, { ...forkRequest, expectedRevision: saved[0]!.revision,
      checkpointSequence: answeredNode.sequence, idempotencyKey: "synthetic-rerun-confirmed" }));
    assert.deepEqual(rerun.writingConfirmation, rewrite.writingConfirmation);
    assert.equal(calls, 4);
    assert.equal((await fromDesktop(`/${rerun.id}/start`, command(rerun))).status, 202);
    const rerunDraft = await poll(rerun.id);
    assert.equal(rerunDraft.status, "awaiting_review");
    assert.ok(rerunDraft.draft);
    assert.equal(rerunDraft.receipt, undefined);
    assert.equal(calls, 5);

    const note = saved[0]!.evidence.find(item => item.sourceId === "material:synthetic-note")!;
    const proposeNote = (expectedRevision: number) => call(`/${rewrite.id}/facts`, {
      expectedRevision, text: note.excerpt, evidenceIds: [note.id],
    });
    const pendingNote = await task(await proposeNote(saved[0]!.revision));
    const pendingId = pendingNote.facts.at(-1)!.id;
    const afterRevoke = await task(await call(`/${rewrite.id}/revoke-material`, {
      expectedRevision: pendingNote.revision, materialId: "synthetic-note", consent: true,
    }));
    assert.equal(afterRevoke.status, "completed");
    assert.deepEqual(afterRevoke.receipt, saved[0]!.receipt);
    assert.equal(afterRevoke.evidence.some(item => item.revokedSource), true);
    assert.doesNotMatch(JSON.stringify(afterRevoke), /合成补充材料，供撤回验证/);
    assert.equal((await proposeNote(afterRevoke.revision)).status, 409);
    assert.equal((await fromDesktop(`/${rewrite.id}/facts/${pendingId}/approve`, { expectedRevision: afterRevoke.revision })).status, 409);
    const revokedBranch = await task(await fromDesktop(`/${rerun.id}`));
    assert.equal(revokedBranch.status, "paused");
    assert.equal(revokedBranch.draft, undefined);
    assert.equal(revokedBranch.receipt, undefined);
    const revokedPatchIds = rerunDraft.draft.patches.map(patch => patch.id);
    assert.equal((await fromDesktop(`/${rerun.id}/shared/adopt`, {
      expectedRevision: revokedBranch.revision, consent: true, draftHash: rerunDraft.draft.hash,
      approvedPatchIds: revokedPatchIds, acknowledgedSemanticPatchIds: revokedPatchIds,
    })).status, 409);
    await close(); await open();
    const persistedFork = await task(await call(`/${fork.id}`));
    assert.equal(persistedFork.status, "ready");
    assert.equal(persistedFork.branch?.note, forkRequest.note);
    assert.equal(persistedFork.materials.length, 0);
    assert.deepEqual(await readEdition(await fromDesktop(`/${rewrite.id}/shared/edition`)), edition);
    assert.equal((await fromDesktop(`/${rewrite.id}/shared/source`)).status, 200);
    assert.equal((await call("/history/revoke", { workspaceKey: rewrite.workspaceKey, historyId: rewrite.sourceHistoryId, consent: true })).status, 200);
    assert.equal((await fromDesktop(`/${rewrite.id}/shared/source`)).status, 404);
    const verifyRevokedViews = async () => {
      for (const id of [rewrite.id, rerun.id, fork.id]) {
        const redacted = await task(await fromDesktop(`/${id}`));
        assert.equal(redacted.sourceHistoryRevoked, true);
        assert.doesNotMatch(JSON.stringify(redacted), /维护(?:既有)?缓存测试|整理旧资料/);
        if (id === rewrite.id) {
          assert.deepEqual(redacted.receipt, saved[0]!.receipt);
          assert.equal(redacted.draft?.hash, redacted.receipt?.draftHash);
          assert.deepEqual(redacted.draft?.patches.map(row => row.id), redacted.receipt?.approvedPatchIds);
        }
      }
    };
    await verifyRevokedViews();
    await close(); await open();
    await verifyRevokedViews();
    const staleRequest = await call("", { ...rewriteInput, idempotencyKey: "synthetic-deleted-snapshot" });
    assert.equal(staleRequest.status, 409);
    const staleFollowUp = await call("", { ...request, sourceHistoryId: undefined, idempotencyKey: "synthetic-deleted-follow-up" });
    assert.equal(staleFollowUp.status, 409);
    const blocked = await task(await call(`/${fork.id}`));
    assert.equal(blocked.sourceHistoryRevoked, true);
    assert.equal((await call(`/${fork.id}/resume`, command(blocked))).status, 409);
    assert.deepEqual(await readEdition(await fromDesktop(`/${rewrite.id}/shared/edition`)), edition);
    assert.equal(calls, 5);

    const originalAnswer = t.evidence.find(item => item.sourceId.startsWith("answer:"))!;
    const memoryPath = "/correction-memory";
    const memoryScope = new URLSearchParams({ workspaceKey: t.workspaceKey, resumeId: t.resume.id, sourceFingerprint: t.resume.sourceFingerprint });
    const prepare = { action: "prepare", sourceTaskId: t.id, expectedRevision: t.revision, evidenceId: originalAnswer.id, focus: "environment" };
    const memory = async (response: Response) => CorrectionMemoryItem.parse((await readEdition(response)).item);
    assert.equal((await call(memoryPath, { ...prepare, expectedRevision: t.revision - 1 })).status, 409);
    assert.equal((await call(memoryPath, { ...prepare, evidenceId: t.evidence[0]!.id })).status, 422);
    const pending = await memory(await call(memoryPath, prepare));
    assert.equal(pending.status, "pending");
    assert.equal(pending.source?.quote, originalAnswer.excerpt);
    assert.deepEqual(await memory(await call(memoryPath, prepare)), pending);
    const newRuntime = { ...runtime, modelSettings: { ...runtime.modelSettings, model: "second-text-fixture" } };
    const newBinding = careerRuntimeBinding(newRuntime);
    const nextInput = { ...input, resume: { ...input.resume, sourceFingerprint: "synthetic-new-version" },
      job: { ...input.job, title: "合成新岗位" }, runtimeBinding: newBinding,
      writingPolicy: "source_rewrite", idempotencyKey: "recheck-saved-correction-1" };
    assert.equal((await call("", { ...nextInput, memoryReference: pending.reference })).status, 409);
    assert.equal((await fromDesktop(memoryPath, { action: "approve", reference: pending.reference, consent: true },
      stranger.cookie, stranger.principal.id)).status, 409);
    const active = await memory(await call(memoryPath, { action: "approve", reference: pending.reference, consent: true }));
    await close(); await open();
    assert.deepEqual((await readEdition(await call(`${memoryPath}?${memoryScope}`))).items, [active]);
    assert.deepEqual((await readEdition(await fromDesktop(`${memoryPath}?${memoryScope}`, undefined, stranger.cookie, stranger.principal.id))).items, []);
    assert.equal((await call("", { ...nextInput, workspaceKey: "different-workspace", memoryReference: active.reference })).status, 409);
    assert.equal((await call("", { ...nextInput, resume: { ...nextInput.resume, fields: nextInput.resume.fields.slice(1) }, memoryReference: active.reference })).status, 422);
    const changed = { ...nextInput, idempotencyKey: "changed-field-memory-check", resume: { ...nextInput.resume,
      fields: [{...nextInput.resume.fields[0]!, originalText: "保障缓存验证。"}] }, memoryReference: active.reference };
    assert.equal((await call("", changed)).status, 409);
    assert.equal((await call("", { ...changed, correctionCarry: {fieldId: "g", consent: true} })).status, 409);
    const carried = await task(await call("", { ...changed, correctionCarry: {fieldId: "f", consent: true} }));
    assert.equal(carried.writingMemory?.purpose === "recheck_correction" && carried.writingMemory.carriedFieldId, "f");
    assert.deepEqual((await readEdition(await call(memoryPath))).items, [active]);
    assert.equal(calls, 5, "review and owner checks do not dispatch models");

    let recall = await task(await call("", { ...nextInput, memoryReference: active.reference }));
    assert.equal(recall.writingMemory?.purpose, "recheck_correction");
    const recalledCommand = (current: CareerTask) => ({ ...command(current), runtime: newRuntime, runtimeBinding: newBinding });
    assert.equal((await call(`/${recall.id}/start`, recalledCommand(recall))).status, 202);
    recall = await poll(recall.id);
    assert.equal(recall.status, "awaiting_answer");
    assert.match(recall.writingPlan!.questions[0]!.question, /测试、压测还是生产/);
    assert.equal(recall.writingPlan!.questions[0]!.fieldId, "f");
    assert.ok(!lastPrompt.includes(originalAnswer.excerpt));
    assert.equal(recall.evidence.some(item => item.id === originalAnswer.id), false);
    const revoked = await memory(await call(memoryPath, { action: "revoke", reference: active.reference, consent: true }));
    assert.equal(revoked.status, "revoked");
    assert.equal(revoked.source, undefined);
    assert.deepEqual((await readEdition(await call(`${memoryPath}?${memoryScope}`))).items, []);
    const recallAnswer = { planHash: recall.writingPlan!.hash, selectedFieldIds: ["f"], confirmed: true,
      answers: recall.writingPlan!.questions.map(question => ({ questionId: question.id, text: "没有补充" })) };
    assert.equal((await call(`/${recall.id}/answer`, { ...recalledCommand(recall), answer: JSON.stringify(recallAnswer) })).status, 409);
    assert.equal(calls, 6, "revocation blocks a subsequent model dispatch");

    const secondPending = await memory(await call(memoryPath, { ...prepare, focus: "metric" }));
    const secondActive = await memory(await call(memoryPath, { action: "approve", reference: secondPending.reference, consent: true }));
    assert.equal((await call("/history/revoke", { workspaceKey: t.workspaceKey, historyId, consent: true })).status, 200);
    const [unavailable] = (await readEdition(await call(`${memoryPath}?${memoryScope}`))).items;
    assert.deepEqual(unavailable.reference, secondActive.reference);
    assert.equal(unavailable.source, undefined);
    assert.equal((await call("", { ...nextInput, idempotencyKey: "recheck-source-revoked", memoryReference: secondActive.reference })).status, 409);
    assert.equal(calls, 6);

    const skillPath = "/memory-skill";
    const skillInput = { ...input, idempotencyKey: "metric-skill-source", workspaceKey: "synthetic-skill-workspace",
      budget: { maxModelCalls: 20, maxToolCalls: 10, maxActiveMs: 300000 },
      resume: { ...input.resume, fields: [{ ...input.resume.fields[0]!, targetRef: {
        kind: "claim_text", experienceId: "skill-project", claimId: "skill-claim", locale: "zh",
      } }, input.resume.fields[1]!] } };
    let skillSource = await task(await call("", skillInput));
    assert.equal((await call(`/${skillSource.id}/start`, command(skillSource))).status, 202);
    skillSource = await poll(skillSource.id);
    assert.equal((await call(`/${skillSource.id}/answer`, { ...command(skillSource), answer: JSON.stringify({
      ...confirmation, planHash: skillSource.writingPlan!.hash,
    }) })).status, 202);
    skillSource = await poll(skillSource.id);
    const skillAnswer = skillSource.evidence.find(e => e.sourceId.startsWith("answer:"))!;
    const skillPending = await memory(await call(memoryPath, { ...prepare, sourceTaskId: skillSource.id,
      expectedRevision: skillSource.revision, evidenceId: skillAnswer.id, focus: "metric" }));
    const skillCorrection = await memory(await call(memoryPath, { action: "approve", reference: skillPending.reference, consent: true }));
    const [candidate] = (await readEdition(await call(skillPath, { action: "prepare", reference: skillCorrection.reference, consent: true }))).items;
    assert.equal(candidate.status, "candidate");
    assert.ok(candidate.tests.every((check: { passed: boolean }) => check.passed));
    const skillRunInput = { ...skillInput, idempotencyKey: "metric-skill-reused", memoryReference: candidate.reference };
    assert.equal((await call("", skillRunInput)).status, 409);
    const [enabled] = (await readEdition(await call(skillPath, { action: "activate", reference: candidate.reference,
      expectedGroupRevision: candidate.groupRevision, consent: true }))).items;
    assert.equal(enabled.status, "active");
    let skillRun = await task(await call("", skillRunInput));
    assert.equal(skillRun.writingMemory?.purpose === "recheck_correction" && skillRun.writingMemory.skillVersion, candidate.reference.id);
    assert.equal((await call(`/${skillRun.id}/start`, command(skillRun))).status, 202);
    skillRun = await poll(skillRun.id);
    assert.match(skillRun.writingPlan!.questions[0]!.question, /环境、统计口径、单位及本人分工/);
    let revised = await task(await call("", { ...skillInput, idempotencyKey: "metric-skill-source-revised" }));
    assert.equal((await call(`/${revised.id}/start`, command(revised))).status, 202);
    revised = await poll(revised.id);
    assert.equal((await call(`/${revised.id}/answer`, { ...command(revised), answer: JSON.stringify({
      ...confirmation, planHash: revised.writingPlan!.hash,
      answers: revised.writingPlan!.questions.map(question => ({ questionId: question.id, text: confirmation.answers[0]!.text })),
    }) })).status, 202);
    revised = await poll(revised.id);
    const revisedAnswer = revised.evidence.find(e => e.sourceId.startsWith("answer:"))!;
    const revisedPending = await memory(await call(memoryPath, { ...prepare, sourceTaskId: revised.id, evidenceId: revisedAnswer.id,
      expectedRevision: revised.revision, focus: "metric" }));
    const revisedCorrection = await memory(await call(memoryPath, { action: "approve", reference: revisedPending.reference, consent: true }));
    const [secondSkill] = (await readEdition(await call(skillPath, { action: "prepare", reference: revisedCorrection.reference, consent: true }))).items;
    assert.equal(secondSkill.group, enabled.group);
    assert.notEqual(secondSkill.reference.id, enabled.reference.id);
    const [secondEnabled] = (await readEdition(await call(skillPath, { action: "activate", reference: secondSkill.reference,
      expectedGroupRevision: enabled.groupRevision, consent: true }))).items;
    assert.equal((await call("", { ...skillRunInput, idempotencyKey: "metric-skill-archived" })).status, 409);
    assert.equal((await call(skillPath, { action: "activate", reference: enabled.reference,
      expectedGroupRevision: enabled.groupRevision, consent: true })).status, 409);
    const [rolledBack] = (await readEdition(await call(skillPath, { action: "activate", reference: enabled.reference,
      expectedGroupRevision: secondEnabled.groupRevision, consent: true }))).items;
    const previousModelCalls = calls;
    assert.equal((await call(`/${skillRun.id}/answer`, { ...command(skillRun), answer: JSON.stringify(confirmation) })).status, 409);
    assert.equal(calls, previousModelCalls);
    const afterRollback = await task(await call("", { ...skillRunInput, idempotencyKey: "metric-skill-after-rollback" }));
    assert.equal(afterRollback.writingMemory?.purpose === "recheck_correction" &&
      afterRollback.writingMemory.skillSelectionRevision, rolledBack.groupRevision);
  }finally{await close();await new Promise<void>(resolve=>provider.close(()=>resolve()));}
});
