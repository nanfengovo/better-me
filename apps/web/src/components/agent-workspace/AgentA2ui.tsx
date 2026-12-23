import { useEffect, useRef, useState } from "react";
import { A2uiSubmissionSchema, FreeChatTaskSchema, type A2uiCard, type A2uiSubmission } from "@better-me/agent-contracts";
import { createTaskTransport } from "../../services/agent-task-transport";
import { a2uiSession } from "./a2ui-runtime";
import type { TranslateFn } from "./AgentReplyActionsCard";

interface Props {
  taskId?: string;
  messages: A2uiCard["messages"];
  replyId: string;
  actionIndex: number;
  active: boolean;
  submit?: (value: A2uiSubmission) => Promise<boolean>;
  t: TranslateFn;
}

export interface A2uiSummaryItem {
  label: string;
  value: string;
}

function formatSummaryValue(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "boolean") return value ? "是" : "否";
  if (typeof value === "number" || typeof value === "string") {
    const text = String(value);
    return text.length > 80 ? `${text.slice(0, 79)}…` : text;
  }
  if (Array.isArray(value)) {
    return value.slice(0, 5).map(formatSummaryValue).join("、") + (value.length > 5 ? ` (+${value.length - 5})` : "");
  }
  if (typeof value === "object") {
    const count = Object.keys(value).length;
    return `{${count}}`;
  }
  return String(value);
}

/** Extracts human-readable key/value summaries from a pending A2UI submission. */
export function summarizeA2uiPending(pending: A2uiSubmission, t: TranslateFn): A2uiSummaryItem[] {
  const items: A2uiSummaryItem[] = [];
  for (const msg of pending.messages) {
    if (msg.action && typeof msg.action === "object") {
      const action = msg.action as Record<string, unknown>;
      if (typeof action.name === "string" && action.name) {
        items.push({ label: t("操作", "Action"), value: action.name });
      }
      if (action.context && typeof action.context === "object" && !Array.isArray(action.context)) {
        for (const [k, v] of Object.entries(action.context as Record<string, unknown>).slice(0, 6)) {
          items.push({ label: k, value: formatSummaryValue(v) });
        }
      }
    } else if (msg.callAgentFunction && typeof msg.callAgentFunction === "object") {
      const call = msg.callAgentFunction as Record<string, unknown>;
      const fn = call.callFunction as Record<string, unknown> | undefined;
      if (fn && typeof fn["@call"] === "string") {
        items.push({ label: t("调用只读函数", "Read-only call"), value: fn["@call"] });
      }
    }
  }
  const surfaces = pending.a2uiRendererDataModel?.surfaces;
  if (surfaces && typeof surfaces === "object") {
    for (const model of Object.values(surfaces)) {
      if (!model || typeof model !== "object") continue;
      for (const [k, v] of Object.entries(model as Record<string, unknown>).slice(0, 8)) {
        items.push({ label: k, value: formatSummaryValue(v) });
      }
    }
  }
  return items.slice(0, 10);
}

export default function AgentA2ui({ taskId, messages, replyId, actionIndex, active, submit, t }: Props) {
  const serialized = JSON.stringify(messages);
  const root = useRef<HTMLDivElement>(null);
  const lock = useRef(false);
  const current = useRef<{ session: ReturnType<typeof a2uiSession>; controller: AbortController } | null>(null);
  const [pending, setPending] = useState<A2uiSubmission>();
  const [failed, setFailed] = useState(false);
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [closed, setClosed] = useState(false);
  const enabled = Boolean(active && submit && !sent && !busy);

  useEffect(() => {
    const el = root.current!;
    let unmount: (() => void) | undefined;
    let frame: number | undefined;
    const queue: A2uiSubmission["messages"] = [];
    setPending(undefined);
    setFailed(false);
    setSent(false);
    const session = a2uiSession(message => {
      if (queue.length >= 128) { setFailed(true); return; }
      queue.push(message);
      // Coalesce synchronous RPC results. The snapshot displayed for consent
      // is exactly the payload submitted, even if a binding changes afterward.
      if (frame !== undefined) return;
      frame = requestAnimationFrame(() => {
        frame = undefined;
        try {
          const received = session.submission(replyId, actionIndex, queue.splice(0));
          setPending(previous => {
            if (!previous) return received;
            const combined = A2uiSubmissionSchema.safeParse({ ...received, messages: [...previous.messages, ...received.messages] });
            return combined.success ? combined.data : previous;
          });
        } catch { setFailed(true); }
      });
    });
    const controller = new AbortController();
    current.current = { session, controller };
    try {
      const errors = session.receive(JSON.parse(serialized));
      if (errors.length) setFailed(true);
      else unmount = session.mount(el);
      setClosed(!errors.length && !el.childElementCount);
    } catch { setFailed(true); }
    return () => {
      current.current = null;
      controller.abort();
      if (frame !== undefined) cancelAnimationFrame(frame);
      unmount?.();
      session.dispose();
    };
  }, [serialized, replyId, actionIndex, taskId]);

  function cancel() {
    const cancelled = pending?.messages.flatMap(m => {
      if (!m.callAgentFunction) return [];
      const { functionCallId } = m.callAgentFunction as Record<string, unknown>;
      return [{ version: "1.0", agentFunctionResponse: { functionCallId, error: { code: "CANCELLED", message: "User cancelled" } } }];
    });
    setPending(undefined);
    if (cancelled?.length) {
      try { current.current?.session.receive(cancelled); } catch { setFailed(true); }
    }
  }

  async function confirm() {
    const live = current.current;
    if (!enabled || !pending || !submit || !live || lock.current) return;
    lock.current = true;
    setBusy(true);
    setFailed(false);
    try {
      const calls = pending.messages.filter(m => m.callAgentFunction);
      if (calls.length) {
        if (!taskId) throw new Error("Missing active task");
        const { request } = createTaskTransport(FreeChatTaskSchema);
        const { raw } = await request("/" + encodeURIComponent(taskId) + "/a2ui",
          { ...pending, messages: calls }, live.controller.signal);
        if (current.current !== live) return;
        const callId = (m: A2uiSubmission["messages"][number]) => (m.callAgentFunction as Record<string, unknown>).functionCallId;
        const completed = new Set(calls.map(callId));
        const expected = new Set(completed);
        if (!Array.isArray(raw) || raw.length !== calls.length ||
          !raw.every(m => expected.delete(m?.agentFunctionResponse?.functionCallId)) || live.session.receive(raw).length) {
          throw new Error("Invalid function response");
        }
        // A mixed batch can finish its RPCs before the turn fails. Keep
        // unacknowledged events, including any queued while awaiting the Host.
        // Schema validation clones envelopes, so compare protocol IDs.
        setPending(previous => {
          const rest = previous?.messages.filter(m => !m.callAgentFunction || !completed.has(callId(m))) ?? [];
          return previous && rest.length ? { ...previous, messages: rest } : undefined;
        });
      }
      const messages = pending.messages.filter(m => !m.callAgentFunction);
      if (!messages.length) return;
      const accepted = await submit({ ...pending, messages });
      if (current.current !== live) return;
      if (accepted) {
        setSent(true);
        setPending(undefined);
      } else setFailed(true);
    } catch { if (current.current === live) setFailed(true); }
    finally { lock.current = false; setBusy(false); }
  }

  const summaryItems = pending ? summarizeA2uiPending(pending, t) : [];

  return (
    <section className="bm-a2ui-card" aria-label={t("交互界面", "Interactive content")}>
      <div ref={root} inert={!enabled || Boolean(pending)} className="bm-a2ui-surface" />
      {failed && (
        <p role="alert" className="bm-a2ui-error">
          {t("交互数据未能通过校验或发送，请重新生成。", "Could not validate or send this interaction. Generate it again.")}
        </p>
      )}
      {closed && !pending && !failed && (
        <p role="status" className="bm-a2ui-status">{t("交互已结束", "Interaction closed")}</p>
      )}
      {sent && !pending && !failed && (
        <p role="status" className="bm-a2ui-status">{t("✓ 已提交给当前 Agent", "✓ Submitted to this Agent")}</p>
      )}
      {pending && active && submit && (
        <div className="bm-a2ui-confirm" data-testid="a2ui-confirm-panel">
          <div className="bm-a2ui-confirm-head">
            <p className="bm-a2ui-confirm-title">{t("核对并发送给当前 Agent", "Review and send to this Agent")}</p>
            <span className="bm-a2ui-tier-badge">{t("三级授权确认", "Authorized submit")}</span>
          </div>
          {summaryItems.length > 0 && (
            <ul className="bm-a2ui-summary-list" aria-label={t("提交摘要", "Submission summary")}>
              {summaryItems.map((item, idx) => (
                <li key={`${item.label}-${idx}`} className="bm-a2ui-summary-chip">
                  <strong>{item.label}</strong>
                  <span>{item.value}</span>
                </li>
              ))}
            </ul>
          )}
          <details className="bm-a2ui-raw-details">
            <summary>{t("查看原始请求数据", "View raw request payload")}</summary>
            <pre dir="ltr">{JSON.stringify({
              messages: pending.messages, a2uiRendererDataModel: pending.a2uiRendererDataModel,
            }, null, 2)}</pre>
          </details>
          <div className="bm-a2ui-actions">
            <button type="button" className="bm-a2ui-btn-primary" disabled={!enabled} onClick={confirm}>
              {t("确认发送", "Confirm and send")}
            </button>
            <button type="button" className="bm-a2ui-btn-ghost" disabled={busy} onClick={cancel}>
              {t("取消", "Cancel")}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
