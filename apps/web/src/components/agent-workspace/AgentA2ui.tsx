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

  return <section className="min-w-0 space-y-3 rounded-xl border border-current/15 p-3" aria-label={t("交互界面", "Interactive content")}>
    <div ref={root} inert={!enabled || Boolean(pending)} className="max-h-[32rem] space-y-2 overflow-auto" />
    {failed && <p role="alert">{t("交互数据未能通过校验或发送，请重新生成。", "Could not validate or send this interaction. Generate it again.")}</p>}
    {closed && !pending && !failed && <p role="status">{t("交互已结束", "Interaction closed")}</p>}
    {pending && active && submit && <div className="space-y-2 border-t border-current/15 pt-2">
      <p>{t("请核对将发送给当前 Agent 的数据", "Review what will be sent to this Agent")}</p>
      <pre dir="ltr" className="max-h-48 overflow-auto whitespace-pre-wrap break-all text-xs">{JSON.stringify({
        messages: pending.messages, a2uiRendererDataModel: pending.a2uiRendererDataModel,
      }, null, 2)}</pre>
      <button type="button" className="rounded-lg bg-blue-600 px-3 py-2 text-white" disabled={!enabled} onClick={confirm}>{t("确认发送", "Confirm and send")}</button>
      <button type="button" className="px-3 py-2" disabled={busy} onClick={cancel}>{t("取消", "Cancel")}</button>
    </div>}
  </section>;
}
