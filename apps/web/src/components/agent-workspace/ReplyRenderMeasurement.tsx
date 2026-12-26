/** @jsxRuntime automatic */
import { Profiler, useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode, type ProfilerOnRenderCallback } from "react";
import { identityGenerationSnapshot, subscribeIdentityChange } from "../../lib/identity";
import type { LiveReplyRender } from "../../lib/reply-render-binding";

function qaRenderDiagnosticsVisible(): boolean {
  if (typeof window === "undefined") return false;
  try {
    if (new URLSearchParams(window.location.search).get("qaRenderDiagnostics") === "1") return true;
    return window.localStorage.getItem("betterme.qa.renderDiagnostics") === "1";
  } catch {
    return false;
  }
}

export function ReplyRenderMeasurement({probe,children}:{probe:LiveReplyRender;children:ReactNode}) {
  const container = useRef<HTMLDivElement>(null);
  const [revision, setRevision] = useState(0);
  const showDiagnostics = qaRenderDiagnosticsVisible();
  useSyncExternalStore(subscribeIdentityChange,identityGenerationSnapshot,identityGenerationSnapshot);
  const onRender = useCallback<ProfilerOnRenderCallback>((_id,phase,actualDuration,baseDuration,_startTime,commitTime)=>{
    if (probe.snapshot().some(record=>record.kind==="profiler-render-commit")) return;
    if (container.current?.isConnected && Array.from(container.current.querySelectorAll("[data-chat-reply]")).some(element=>element.getAttribute("data-chat-reply")===probe.binding.replyId))
      probe.markProfiler(phase,actualDuration,baseDuration,commitTime);
  },[probe]);
  useLayoutEffect(()=>{
    const node=container.current;
    if(!node)return;
    const matches=()=>node.isConnected && Array.from(node.querySelectorAll("[data-chat-reply]")).some(
      element=>element.getAttribute("data-chat-reply")===probe.binding.replyId);
    if(matches())probe.markReplyDomCommit(matches);
    // If conditionally unmounted before paint, the helper rechecks the exact
    // connected element before recording either frame opportunity.
    return ()=>{queueMicrotask(()=>{if(!node.isConnected)probe.dispose();});};
  },[probe]);
  const snapshot = probe.snapshot();
  const dom = snapshot.find(record=>record.kind==="reply-dom-commit");
  const frame = snapshot.find(record=>record.kind==="reply-two-raf-approx");
  const profiler = snapshot.find(record=>record.kind==="profiler-render-commit");
  const format = (n:number|undefined)=>n===undefined?"未知 / 未采样":n.toFixed(2)+" ms";
  return <>
    <Profiler id="verified-reply-render" onRender={onRender}>
      <div ref={container} style={{display:"contents"}}>{children}</div>
    </Profiler>
    {showDiagnostics && <details onToggle={event=>{if(event.currentTarget.open)setRevision(n=>n+1);}} className="agent-reply-render-diagnostics">
      <summary>本轮渲染诊断（仅本机 QA）</summary>
      <dl>
        <dt>已核对回执 → 首次回复 DOM 提交</dt><dd>{format(dom?.receiptToDomMs)}</dd>
        <dt>DOM 提交 → 两次 RAF 调度机会（近似，不是实际绘制）</dt><dd>{format(frame?.domToApproxMs)}</dd>
        <dt>React Profiler 首次采样 render 用时（不是 DOM 提交成本）</dt><dd>{format(profiler?.actualDurationMs)}</dd>
      </dl>
      {dom?.visibilityInterrupted===1&&<p>页面隐藏或可见性中断；绘制近似未知。</p>}
      <p>不含模型执行时间；生产构建可能不提供 Profiler 数据。恢复或历史记录不参与首次测量。</p>
      <button type="button" onClick={()=>setRevision(n=>n+1)}>刷新诊断</button>
      <label>数值回执 JSON（可复制）<textarea key={revision} readOnly value={JSON.stringify(snapshot,null,2)} rows={5}/></label>
    </details>}
  </>;
}
