import {useEffect,useRef,useState} from "react";
import {z} from "zod";
import {careerRuntimeBinding,mockInterviewMode,mockInterviewModeIdentity,type MockInterviewTask,type TrainingMockInterviewSource} from "@better-me/agent-contracts";
import type {LlmConfig,PersonalStatement,ProjectedResume} from "@better-me/core";
import {isInterviewSelectionCurrent,type InterviewSelection} from "../lib/mock-interview-launch";
import {captureIdentityLease} from "../lib/identity";
import {interviewReview,resumeReviewChecks} from "../lib/interview-resume-review";
import {useWorkspaceRecovery} from "../lib/use-workspace-recovery";
import {useAgentRouting} from "../lib/agent-routing";
import {useAgentTaskRuntime} from "../lib/agent-task-runtime";
import {defaultMockInterviewTaskClient,type MockInterviewTaskClient,type InterviewTaskParams} from "../services/mock-interview-task-client";
import {taskIssueText} from "../services/agent-task-transport";
import {WorkspaceRecoveryNotice} from "./WorkspaceRecoveryNotice";
import {AgentMarkdownRenderer} from "./AgentMarkdownRenderer";
import {TaskOutputArtifacts} from "./TaskOutputArtifacts";
import {useUiPreferences} from "../lib/ui-preferences";
import {mockInterviewModeLabel} from "./MockInterviewModePicker";
import "./mock-interview.css";

const RecoverySchema=z.object({taskId:z.string().optional(),draft:z.string(),pending:z.object({id:z.string(),content:z.string(),revision:z.number()}).optional()}).strict();
const same=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
export type MockInterviewPanelProps={workspaceKey:string;selection:InterviewSelection;resume:ProjectedResume|null;llmConfig:LlmConfig;
  personalStatements?:readonly PersonalStatement[];onClose:()=>void;onOpenConfig:()=>void;onPracticeFromAnswer?:(source:TrainingMockInterviewSource)=>void;blockingError?:string;client?:MockInterviewTaskClient};

function AnswerComparison({review,ownerId}:{
  review:NonNullable<ReturnType<typeof interviewReview>>;ownerId:string;
}) {
  const {t}=useUiPreferences();
  const [lease]=useState(captureIdentityLease);
  const [manual,setManual]=useState("");
  const [message,setMessage]=useState("");
  const selected=review.choices.find(choice=>choice.id===manual);
  const comparisons=review.cited.length?review.cited:selected?[{...selected,partial:false}]:[];
  async function copyAnswer(){
    try{
      lease.assert();
      if(lease.ownerId!==ownerId)return;
      await navigator.clipboard.writeText(review.answer);
      lease.assert();
      setMessage(t("已复制我的完整原答。","Your full answer was copied."));
    }catch{
      if(!lease.signal.aborted)setMessage(t("未能复制，请手动选择原答。","Copy failed. Select the answer manually."));
    }
  }
  return <>
    {review.question&&<h4>{review.question}</h4>}
    <div className="mock-interview-comparison">
      <div>
        <strong>{t("我的完整原答","My full answer")}</strong>
        <blockquote>{review.answer}</blockquote>
        <div className="mock-interview-actions">
          <button type="button" onClick={()=>void copyAnswer()}>{t("复制我的完整原答","Copy my full answer")}</button>
          {message&&<small role="status">{message}</small>}
        </div>
      </div>
      {!review.cited.length&&<div>
        <small>{t("本题未引用可核对的简历原句。","This answer has no traceable resume citation.")}</small>
        {!!review.choices.length&&<select aria-label={t("选择本次对练的简历原句","Choose a resume bullet from this interview")} value={manual} onChange={event=>setManual(event.target.value)}>
          <option value="">{t("选择原句进行核对","Select a bullet to compare")}</option>
          {review.choices.map(({id,text},i)=><option key={id} value={id}>{i+1}. {text.length>100?text.slice(0,100)+"…":text}</option>)}
        </select>}
      </div>}
      {comparisons.map(({id,text,partial})=>{
        const checks=resumeReviewChecks(text,review.answer);
        return <div key={id} className="mock-interview-claim">
          <strong>{review.cited.length?t("本次对练引用的简历原句","Resume text cited in this interview"):t("手动选择的原句 · 仅供核对","Manually selected for comparison")}</strong>
          {partial&&<small>{t("回执仅引用片段，以下展示完整原句。","The receipt cites a fragment. The full bullet is shown below.")}</small>}
          <blockquote>{text}</blockquote>
          <ul>
            {checks.scope&&<li>{t("核对原句中的职责和交付阶段，区分本人工作与团队成果。","Check ownership and delivery stage. Separate your actions from team outcomes.")}</li>}
            {checks.numbers&&<li>{checks.direction
              ?t("数字的前后顺序或变化方向可能不一致，请核对原值、结果和测量条件。","The order or trend may differ. Check the baseline, result and test conditions.")
              :t("本题原答未说明原句中的全部数字，请核对数据来源和测量条件。","Check the sources and conditions for figures missing from this answer.")}</li>}
            {checks.limits&&<li>{t("原答有限定条件，请保留分工、验证环境和未确认的部分。","Keep the limits in your answer, including team roles, test conditions and uncertainties.")}</li>}
            {!checks.scope&&!checks.numbers&&!checks.limits&&<li>{t("请核对本人完成的步骤和能举证的结果。","Check the steps you performed and the results you can document.")}</li>}
          </ul>
        </div>;
      })}
    </div>
  </>;
}

/** One focused child session inside AgentWorkspace; its draft has a separate
 * owner/workspace/selection journal, and restoring it never restores consent. */
export function MockInterviewPanel({workspaceKey,selection,resume,personalStatements,llmConfig,onClose,onOpenConfig,onPracticeFromAnswer,blockingError,client=defaultMockInterviewTaskClient}:MockInterviewPanelProps){
  const {theme,locale,t}=useUiPreferences();
  const recovery=useWorkspaceRecovery(`interview:${workspaceKey}:${selection.id}`,RecoverySchema,()=>({draft:""}));
  const routing=useAgentRouting(),controller=useRef<AbortController|null>(null),mounted=useRef(true);
  const [task,setTask]=useState<MockInterviewTask>(),[busy,setBusy]=useState(false),[reading,setReading]=useState(true),[error,setError]=useState(""),[consent,setConsent]=useState(false);
  const sourceCurrent=isInterviewSelectionCurrent(selection,resume,personalStatements);
  const taskRuntime=useAgentTaskRuntime(llmConfig);
  const {runtime,preferredRuntimeId}=taskRuntime;
  const runtimeCurrent=!task||same(task.runtimeBinding,careerRuntimeBinding(runtime,preferredRuntimeId));
  const valid=!taskRuntime.error&&sourceCurrent&&runtimeCurrent&&!recovery.error&&!blockingError;
  const bindingKey=JSON.stringify(careerRuntimeBinding(runtime,preferredRuntimeId));
  useEffect(()=>setConsent(false),[bindingKey,sourceCurrent]);
  const modeIdentity=mockInterviewModeIdentity(selection),mode=mockInterviewMode(selection),contentLang=mode.interviewLanguage==="en"?"en":undefined;
  const params:InterviewTaskParams={workspaceKey,rootScopeKey:workspaceKey,matching:selection.matching,focus:selection.focus,mode:modeIdentity,runtime,preferredRuntimeId};
  const accept=(next:MockInterviewTask)=>{
    if(!mounted.current)return;
    if(!same(next.matching,selection.matching)||!same(next.interview.focus,selection.focus)||!same(mockInterviewModeIdentity(next.interview),modeIdentity)||next.rootScopeKey!==workspaceKey)throw new Error("对练回执不属于当前资料或工作区，未采用。");
    setTask(next);
    recovery.set(previous=>{
      const answered=previous.pending&&next.conversation.messages.some(message=>message.id===previous.pending!.id&&message.role==="user"&&message.content===previous.pending!.content);
      return {...previous,taskId:next.id,...(answered?{draft:previous.draft===previous.pending!.content?"":previous.draft,pending:undefined}:{})};
    });
  };
  const readSession=async(signal:AbortSignal)=>{
    const existing=recovery.value.taskId?await client.get(recovery.value.taskId,signal):await client.find({...params,signal});
    if(existing){accept(existing);setReading(false);if(existing.status==="running")await client.observe(existing.id,{signal,onTask:accept});}
  };
  useEffect(()=>{
    mounted.current=true;const observer=new AbortController();controller.current=observer;
    void readSession(observer.signal).catch(failure=>{if(!observer.signal.aborted)setError(failure instanceof Error?failure.message:"无法读取对练记录。");}).finally(()=>{if(!observer.signal.aborted)setReading(false);});
    return ()=>{mounted.current=false;observer.abort();controller.current?.abort();};
    // This mounted session captures its frozen selection. Config/source changes
    // invalidate the explicit controls, never start another effect/request.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[client,selection.id,workspaceKey]);
  const run=async(action:"start"|"answer"|"finish"|"resume"|"read"|"pause")=>{
    if((busy&&action!=="pause")||reading)return;
    if(action!=="read"&&action!=="pause"&&(!valid||!consent))return;
    controller.current?.abort();const request=new AbortController();controller.current=request;setBusy(true);setError("");
    try{
      if(action==="read"){await readSession(request.signal);return;}
      if(action==="pause"){if(task)accept(await client.pause(task.id));return;}
      taskRuntime.assertSelected();
      const input={...params,signal:request.signal,onTask:accept};let result:MockInterviewTask;
      if(action==="start")result=await client.start({...input,consent:true});
      else{
        if(!task)throw new Error("请先读取原会话。");
        if(action==="answer"){
          const pending=recovery.value.pending;
          if(pending&&(pending.revision!==task.revision||pending.content!==recovery.value.draft))throw new Error("上一条回答的结果尚待核对。请先读取现有会话；草稿没有重发到新的问题。");
          const answer=pending??{id:crypto.randomUUID(),content:recovery.value.draft,revision:task.revision};
          recovery.set(previous=>({...previous,pending:answer}));
          result=await client.answer(task,input,answer.content,answer.id);
        }else if(action==="finish")result=await client.finish(task,input);
        else result=await client.resume(task,input);
      }
      if(!request.signal.aborted){taskRuntime.assertSelected();accept(result);}
    }catch(failure){if(!request.signal.aborted)setError(failure instanceof Error?failure.message:"操作未完成；原会话与草稿保留。");}
    finally{if(!request.signal.aborted&&mounted.current)setBusy(false);}
  };
  const unavailable=busy||reading||!valid||!consent;
  const pendingNeedsReview=Boolean(recovery.value.pending&&task&&(recovery.value.pending.revision!==task.revision||recovery.value.pending.content!==recovery.value.draft));
  const download=()=>{const url=URL.createObjectURL(new Blob([JSON.stringify({selection,task,draft:recovery.value.draft,pending:recovery.value.pending},null,2)],{type:"application/json"}));const a=document.createElement("a");a.href=url;a.download="BetterMe-面试攻防评估记录.json";a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);};
  return <section className="mock-interview" aria-label="面试对练子会话">
    <header><div><h2>{mode.interviewTrack==="behavioral"?"行为面试对练":mode.interviewTrack==="mixed"?"综合面试对练":"技术面试对练"}{Object.keys(modeIdentity).length>0&&<span className="mock-interview-mode-tag" data-testid="mock-interview-mode-tag">{mockInterviewModeLabel(selection,locale)}</span>}</h2><p>{selection.focus.gapItem}</p></div><button type="button" onClick={onClose}>返回顾问</button></header>
    <WorkspaceRecoveryNotice {...recovery}/>
    <div className="mock-interview-scroll">
      <blockquote>{selection.focus.question}</blockquote>
      {!!task?.memoryMount?.practiceIds?.length && task.status !== "completed" &&
        <p className="ct-muted">已参考 {task.memoryMount.practiceIds.length} 条同主题复盘。可在「知识库 → 记忆」中暂缓或标记解决。</p>}
      <details><summary>本次资料与提问背景</summary><h3>岗位原文</h3><pre>{selection.matching.rawJd}</pre><h3>简历自述</h3>{Object.entries(selection.matching.sessionClaims).map(([id,text])=><div key={id}><small>{id}</small><pre>{text}</pre></div>)}<h3>提问要点（不是本人事实）</h3>{selection.focus.corePoints.map((point,index)=><p key={index}>{point}</p>)}</details>
      {!sourceCurrent&&<p role="alert">当前简历资料已变化。原会话和草稿保留，未发送旧资料；请返回攻防点重新核对。</p>}
      {!runtimeCurrent&&<p role="alert">原根任务固定了另一底座，未换模型或重置预算。请在模型设置中核对。</p>}
      {routing?.blocked&&<p role="alert">底座状态尚未确认，未使用旧配置补发。</p>}
      {!routing?.blocked&&taskRuntime.error&&<p role="alert">{taskRuntime.error}</p>}
      {blockingError&&<p role="alert">{blockingError}</p>}
      {error&&<p role="alert">{error}</p>}
      {task?.error&&<p role="alert">{taskIssueText[task.error]??`任务已停止（${task.error}）；原记录保留，没有自动重试或切换模型。`}</p>}
      <p role="status">{reading?"正在只读恢复会话…":busy?"任务处理中，完整记录由本机宿主保留。":task?`会话状态：${task.status} · 根累计 ${task.rootLedger?.usage.modelCalls??task.usage.modelCalls} 次模型调用`:"尚未开始。授权后创建 JD 父任务和对练子会话，不额外运行岗位分析。"}</p>
      {task&&<><details><summary>任务关系与完整证据</summary><p>任务 {task.id}</p><p>JD父任务 {task.parentTaskId}</p><p>共享根 {task.rootTaskId??task.id}</p>{task.evidence.map(item=><pre key={item.id}>{JSON.stringify(item,null,2)}</pre>)}</details>
        {task.interview.receipt&&task.interview.receipt.answers.length>0&&<section className="mock-interview-diagnoses" aria-label="逐题原答诊断与靶向练习" data-interview-language={mode.interviewLanguage}>
          <div className="mock-interview-diagnoses-head">
            <h3>{t("用面试原答核对简历","Check your resume against your answers")}</h3>
            <small>{t("按对练时的简历逐题核对。反馈仅供练习，原简历保持不变。","Compare each answer with the resume used in this session. Feedback is for practice. Your resume stays unchanged.")}</small>
          </div>
          <div className="mock-interview-diagnoses-list">
            {task.interview.receipt.answers.map(item=>{
              const review=interviewReview(task,item);
              if(!review)return <p key={item.answerId}>{t("本题引用与原答无法核对，请查看完整对练记录。","This citation could not be traced to the original answer. Check the transcript.")}</p>;
              const actionable=item.assessment==="partial"||item.assessment==="unsupported";
              return <article key={item.answerId} className="mock-interview-diagnosis-card" data-assessment={item.assessment}>
                <div className="mock-interview-diagnosis-meta">
                  <small>{t("第 "+review.number+" 题","Question "+review.number)}</small>
                  <span className="mock-interview-badge" data-assessment={item.assessment}>{item.assessment==="clear"?t("表述清晰","Clear answer"):item.assessment==="partial"?t("尚需补充","Needs detail"):t("缺少依据","Needs evidence")}</span>
                </div>
                <AnswerComparison key={task.id} review={review} ownerId={task.ownerId}/>
                <p><strong>{t("面试反馈","Interview feedback")}</strong> <span lang={contentLang}>{item.gap}</span></p>
                <p><strong>{t("模型重述建议 · 待核对","Suggested wording · verify first")}</strong> <span lang={contentLang}>{item.improvedExpression}</span></p>
                {actionable&&onPracticeFromAnswer&&<div className="mock-interview-diagnosis-actions">
                  <button type="button" className="mock-interview-practice-btn" onClick={()=>onPracticeFromAnswer({
                    taskId:task.id,
                    answerId:item.answerId,
                    quote:item.quote.trim().slice(0,1600),
                    assessment:item.assessment as "partial"|"unsupported",
                    gap:item.gap.trim().slice(0,600),
                    focusQuestion:task.interview.focus.question.trim().slice(0,600),
                    gapItem:task.interview.focus.gapItem.trim().slice(0,400),
                    ...mockInterviewModeIdentity(task.interview),
                  })}>{t("用这条原答练一次","Practice this answer")}</button>
                </div>}
              </article>;
            })}
          </div>
        </section>}
        <div className="mock-interview-thread" aria-label="完整对练记录" lang={contentLang}>{task.conversation.messages.map((message,index)=>message.role==="assistant"&&index===task.conversation.messages.length-1&&task.interview.receipt?<section key={message.id} aria-label="面试攻防评估回执"><AgentMarkdownRenderer content={message.content} isDark={theme==="dark"}/></section>:<article key={message.id} data-role={message.role}><strong>{message.role==="user"?"我的回答":"面试官"}</strong><AgentMarkdownRenderer content={message.content} isDark={theme==="dark"}/></article>)}</div>
        {task.partialOutput&&<details><summary>未完成的模型原始输出</summary><pre>{task.partialOutput.text}</pre></details>}
        <TaskOutputArtifacts task={task}/>
      </>}
    </div>
    <footer>
      <div className="mock-interview-actions"><button type="button" onClick={()=>void run("read")} disabled={busy||reading}>读取现有会话</button><button type="button" onClick={download}>下载完整记录</button><button type="button" onClick={onOpenConfig}>模型设置</button>{task?.status==="running"&&<button type="button" onClick={()=>void run("pause")} disabled={reading}>暂停任务</button>}</div>
      {pendingNeedsReview&&<div role="alert"><p>上一条回答与当前问题或草稿不再一致；未自动重发。请先读取会话，核对后再将草稿用于当前问题。</p><button type="button" disabled={busy||reading||!sourceCurrent} onClick={()=>{recovery.field("pending",undefined);setConsent(false);}}>已核对当前问题，重新编辑草稿</button></div>}
      {task?.status!=="completed"&&<><label className="mock-interview-consent"><input type="checkbox" checked={consent} onChange={event=>setConsent(event.target.checked)} disabled={busy||reading}/>授权本次 JD、简历自述{personalStatements?.length ? "、已确认的本人陈述" : ""}与作答，使用当前底座；沿用工作区根额度，不自动写入简历或事实库。</label>
        {(!task||task.status==="ready")&&<button type="button" disabled={unavailable} onClick={()=>void run("start")}>授权并开始对练</button>}
        {task?.status==="awaiting_answer"&&<><label htmlFor={`interview-answer-${selection.id}`}>我的回答</label><textarea id={`interview-answer-${selection.id}`} value={recovery.value.draft} onChange={event=>recovery.field("draft",event.target.value)} disabled={busy} placeholder={contentLang?"Describe only what you actually did; say so plainly if you are unsure or have not done it.":"只描述真实经历；不确定或没有做过的内容可以直接说明。"} lang={contentLang}/><div className="mock-interview-actions"><button type="button" disabled={unavailable||pendingNeedsReview||!recovery.value.draft.trim()} onClick={()=>void run("answer")}>提交回答并追问</button><button type="button" disabled={unavailable||Boolean(recovery.value.draft)||Boolean(recovery.value.pending)} onClick={()=>void run("finish")}>结束演练并生成回执</button></div>{recovery.value.draft&&<small>结束前请先提交或自行清空草稿；不会丢弃回答。</small>}</>}
        {task&&["paused","interrupted"].includes(task.status)&&<button type="button" disabled={unavailable} onClick={()=>void run("resume")}>核对后手动继续</button>}
      </>}
    </footer>
  </section>;
}
