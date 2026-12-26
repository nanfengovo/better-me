/** @jsxRuntime automatic */
import { useRef, useState } from "react";
import { MAX_TEXT_REVIEW_LENGTH, applyTextReviewDecision, projectTextReview, buildTextReviewDraftPrompt, type TextReviewBlock, type TextReviewDecision } from "@better-me/agent-contracts";
import { useUiPreferences } from "../../lib/ui-preferences";
import { compositionEditorCurrent, type CompositionEditorBinding } from "../../lib/composition-editor-drafts";
import { readTextReviewDraft, saveTextReviewDraft, type TextReviewLocalState } from "../../lib/text-review-drafts";

type Choice=TextReviewDecision|"undecided";
interface Props { block:TextReviewBlock; binding:CompositionEditorBinding; active:boolean; onStageDraft?:(text:string)=>boolean }

/** Review suggestions are decisions about a NEW local exercise draft, not
 * instructions to edit the older composer, resume, files, or Host task. */
export function TextReviewView({block,binding,active,onStageDraft}:Props){
  const {t}=useUiPreferences();
  const [state,setState]=useState<TextReviewLocalState>(()=>readTextReviewDraft(binding,block)??{decisions:{}});
  const live=useRef(state);
  const [saveFailure,setSaveFailure]=useState<"write"|"clear"|undefined>();
  const [stageStatus,setStageStatus]=useState<"prepared"|"blocked"|undefined>();
  const [confirmClear,setConfirmClear]=useState(false);
  const [decisionError,setDecisionError]=useState(false);
  const ownerCurrent=compositionEditorCurrent(binding),editable=active&&ownerCurrent;
  const projection=projectTextReview(block,state.decisions);
  const currentText=state.manualText??projection;
  const stale=projection===null||currentText!==projection;
  const accepted=Object.values(state.decisions).filter(value=>value==="accepted").length;
  const rejected=Object.values(state.decisions).filter(value=>value==="rejected").length;
  const change=(next:TextReviewLocalState,clear=false)=>{
    if(!editable||!compositionEditorCurrent(binding))return;
    live.current=next;setState(next);
    setSaveFailure(saveTextReviewDraft(binding,block,next)?undefined:clear?"clear":"write");
    setConfirmClear(false);setStageStatus(undefined);setDecisionError(false);
  };
  function decide(id:string,choice:Choice){
    if(!editable||!compositionEditorCurrent(binding))return;
    const previous=live.current,base=projectTextReview(block,previous.decisions),text=previous.manualText??base;
    if(text===null){setDecisionError(true);return;}
    const next=applyTextReviewDecision(block,previous.decisions,text,id,choice);
    if(!next){setDecisionError(true);return;}
    change({decisions:next.decisions});
  }
  if(!ownerCurrent||projection===null||currentText===null)return <div className="bm-rui-degraded" role="status">{t("无法核验此文本建议的本地状态。","Unable to verify this local review state.")}</div>;
  const category=(key:TextReviewBlock["suggestions"][number]["category"])=>({grammar:t("语法","Grammar"),clarity:t("清晰度","Clarity"),fact:t("事实","Facts"),wording:t("措辞","Wording"),other:t("其他","Other")})[key??"other"];
  const prompt=buildTextReviewDraftPrompt(block,currentText);
  return <section className="bm-text-review" data-text-review="" data-review-stale={stale?"true":"false"}>
    <div className="bm-text-review-summary" aria-label={t("建议审阅进度","Review progress")}>
      <span>{t("原始提交已绑定 · 仅修改本地新稿","Bound to submitted text · edits stay in this new local draft")}</span>
      <div className="bm-text-review-counts" aria-live="polite"><span>{t("已采纳","Accepted")} <strong data-review-count="accepted">{accepted}</strong></span><span>{t("已拒绝","Rejected")} <strong data-review-count="rejected">{rejected}</strong></span><span>{t("待审","Pending")} <strong data-review-count="pending">{block.suggestions.length-accepted-rejected}</strong></span></div>
    </div>
    <details className="bm-text-review-original"><summary>{t("查看原始提交全文","View original submitted text")}</summary><pre>{block.source.text}</pre></details>
    {stale&&<p className="bm-text-review-warning" role="status">{t("新稿已手动修改。旧建议不再适用，已停止采纳、拒绝和撤销；可提交当前新稿重新评阅。","You edited the new draft. The previous suggestions are stale; apply, reject and undo are paused. You can submit the current draft for a new review.")}</p>}
    {decisionError&&<p className="bm-text-review-warning" role="status">{t("未能核对该建议与当前稿件，原稿未改动。","This suggestion no longer matches the current draft. No text was changed.")}</p>}
    <div className="bm-text-review-list">
      {block.suggestions.map((suggestion,index)=>{
        const chosen=state.decisions[suggestion.id],locked=!editable||stale;
        return <article className="bm-text-review-item" key={suggestion.id} data-review-suggestion={suggestion.id} data-decision={chosen??"undecided"}>
          <header><span>{String(index+1).padStart(2,"0")} · {category(suggestion.category)}</span><span className="bm-text-review-decision">{chosen==="accepted"?t("已采纳","Accepted"):chosen==="rejected"?t("已拒绝","Rejected"):t("待审","Pending")}</span></header>
          <div className="bm-text-review-diff">
            <section><h5>{t("原文","Before")}</h5><del>{suggestion.expectedBefore}</del></section>
            <section><h5>{t("建议","After")}</h5>{suggestion.replacement?<ins>{suggestion.replacement}</ins>:<em>{t("删除此处文字","Remove this text")}</em>}</section>
          </div>
          <p className="bm-text-review-reason">{suggestion.reason}</p>
          <div className="bm-text-review-actions">
            {chosen?<button type="button" className="bm-rui-chip-btn" disabled={locked} data-review-action="undo" aria-label={t(`撤销建议 ${index+1}`,`Undo suggestion ${index+1}`)} onClick={()=>decide(suggestion.id,"undecided")}>{t("撤销","Undo")}</button>:<>
              <button type="button" className="bm-rui-chip-btn" disabled={locked} data-review-action="reject" aria-label={t(`拒绝建议 ${index+1}`,`Reject suggestion ${index+1}`)} onClick={()=>decide(suggestion.id,"rejected")}>{t("拒绝","Reject")}</button>
              <button type="button" className="bm-rui-chip-btn bm-text-review-primary" disabled={locked} data-review-action="accept" aria-label={t(`采纳建议 ${index+1}`,`Accept suggestion ${index+1}`)} onClick={()=>decide(suggestion.id,"accepted")}>{t("采纳","Accept")}</button>
            </>}
          </div>
        </article>;
      })}
    </div>
    <div className="bm-text-review-draft">
      <label>{t("本地新稿","New local draft")}<textarea aria-label={t("本地新稿","New local draft")} data-review-draft rows={6} maxLength={MAX_TEXT_REVIEW_LENGTH} value={currentText} readOnly={!editable} onChange={event=>{
        if(!editable)return;const next=event.currentTarget.value,previous=live.current;if(next.length>MAX_TEXT_REVIEW_LENGTH)return;
        const expected=projectTextReview(block,previous.decisions);change({decisions:previous.decisions,...(next===expected?{}:{manualText:next})});
      }}/></label>
      <div className="bm-text-review-local-note"><span>{saveFailure==="clear"?t("本机清除未确认，刷新后旧稿可能出现。","Local clear not saved; the previous draft may return on reload."):saveFailure==="write"?t("草稿未保存，刷新可能丢失。","Draft not saved; reloading may lose it."):editable?t("本机明文草稿 · 不跨设备 · 勿填敏感信息","Local plaintext draft · no sync · avoid sensitive data"):t("此审阅当前只读，不能修改或发送。","This review is currently read-only and cannot send.")}</span>
        {editable&&<button type="button" className="bm-text-review-clear" disabled={!Object.keys(state.decisions).length&&state.manualText===undefined&&!saveFailure} onClick={()=>setConfirmClear(true)}>{t("清除本机草稿","Clear local draft")}</button>}
      </div>
      {confirmClear&&<div className="bm-text-review-warning" role="group" aria-label={t("确认清除新稿","Confirm local draft clear")}><p>{t("将撤销此审阅中新稿的本地选择和手改，恢复原始提交，不影响其他稿件。","Clear local choices and edits in this review only; restore the original submission.")}</p><div className="bm-text-review-actions"><button type="button" className="bm-rui-chip-btn" onClick={()=>setConfirmClear(false)}>{t("取消","Cancel")}</button><button type="button" className="bm-rui-chip-btn" disabled={!editable} onClick={()=>change({decisions:{}},true)}>{t("确认清除","Confirm clear")}</button></div></div>}
      <button type="button" className="bm-rui-chip-btn bm-text-review-primary" disabled={!editable||!onStageDraft||prompt===null} data-review-stage onClick={()=>{if(editable&&onStageDraft&&prompt!==null&&compositionEditorCurrent(binding))setStageStatus(onStageDraft(prompt)?"prepared":"blocked");}}>{t("将新稿放入输入框","Prepare new draft in composer")}</button>
      <p className="bm-text-review-stage-status" role="status">{stageStatus==="prepared"?t("已放入输入框；请检查、编辑并手动发送。","Placed in composer; review, edit and send it yourself."):stageStatus==="blocked"?t("请先处理现有输入或共享资料，没有覆盖草稿。","Resolve existing input or shared data first. Nothing was overwritten."):!onStageDraft?t("可修改本地新稿；当前不能放入对话或发送。","You can edit the local draft; sending or staging is unavailable."):t("不会自动发送，不会修改历史稿件或真实简历。","No automatic sending and no changes to earlier drafts or your résumé.")}</p>
    </div>
  </section>;
}
