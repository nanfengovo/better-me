/** @jsxRuntime automatic */
import { useCallback, useId, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { ChevronDown, MessageSquarePlus, PenLine, Send } from "lucide-react";
import { useUiPreferences } from "../lib/ui-preferences";
import {
  feedbackLabel, feedbackMessage, feedbackSnapshot,
  type FeedbackActivity, type FeedbackBlock, type FeedbackSnapshot,
} from "../services/adaptive-feedback";
import type { InteractiveUiFenceBlockProps } from "./agent-workspace/InteractiveUiCatalogRenderer";
import "./adaptive-feedback.css";

export function useFeedbackActivity(custom: boolean) {
  const [activity, setActivity] = useState<FeedbackActivity>({ changes: 0, pending: 0, privateEntry: false, rejected: false });
  const onInteraction = useCallback<NonNullable<InteractiveUiFenceBlockProps["onInteraction"]>>((receipt, action) => {
    // Count accepted actions only. Keystrokes in a custom app don't even
    // contribute to the count, which could otherwise expose password length.
    const privateEntry = custom && action === "entry";
    setActivity(prev => ({
      ...prev, pending: prev.pending + 1,
      privateEntry: prev.privateEntry || privateEntry,
      button: privateEntry ? undefined : prev.button,
    }));
    void receipt.then(result => {
      setActivity(prev => {
        const accepted = result === "accepted";
        const label = !prev.privateEntry && accepted && action && action !== "entry" ? feedbackLabel(action.button) : undefined;
        return {
          ...prev, pending: prev.pending - 1, rejected: !accepted,
          changes: accepted && !privateEntry ? Math.min(99999, prev.changes + 1) : prev.changes,
          button: label ?? prev.button,
        };
      });
    });
  }, [custom]);
  const onPlotChange = useCallback((valid: boolean) => {
    setActivity(prev => ({ ...prev, rejected: !valid, changes: valid ? Math.min(99999, prev.changes + 1) : prev.changes }));
  }, []);
  return { activity, onInteraction, onPlotChange };
}

type FeedbackProps = {
  block: FeedbackBlock;
  root: RefObject<HTMLElement | null>;
  activity: FeedbackActivity;
  onStage: (text: string) => boolean;
  onSend?: (text: string) => Promise<boolean>;
};

export function AdaptiveFeedback({ block, root, activity, onStage, onSend }: FeedbackProps) {
  const { t } = useUiPreferences();
  const panel = useId();
  const [open, setOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const lock = useRef(false);
  const [intent, setIntent] = useState("");
  const [preview, setPreview] = useState<FeedbackSnapshot>();
  const [notice, setNotice] = useState("");
  const waiting = Boolean(activity.pending || activity.rejected);
  const fallback = t("请根据本轮操作主动改进这个界面，沿用当前数值和仍有用的功能。",
    "Improve this interface based on my actions, keeping the current values and useful features.");

  useLayoutEffect(() => {
    if (!open || waiting) return;
    setPreview(feedbackSnapshot(root.current, block, activity));
    setNotice("");
  }, [activity, block, open, root, waiting]);

  function request() {
    if (!preview || waiting || lock.current) return;
    const latest = feedbackSnapshot(root.current, block, activity);
    // Expanding or hiding content does not always require a worker action.
    if (JSON.stringify(preview) !== JSON.stringify(latest)) {
      setPreview(latest);
      setNotice(t("操作数据已更新，请核对后再起草。", "The preview changed. Check the latest values before drafting."));
      return;
    }
    return feedbackMessage(intent.trim() || fallback, preview);
  }
  async function send() {
    if (!onSend) return;
    const text = request();
    if (!text) return;
    lock.current = true;
    setSending(true);
    let sent = false;
    try { sent = await onSend(text); } catch { /* The user can still stage the reviewed request. */ }
    finally { lock.current = false; setSending(false); }
    setNotice(sent ? t("已发送，正在生成下一版。", "Sent. Generating the next version.")
      : t("未发送。可重试或先放入对话草稿。", "Not sent. Try again or add the request to your draft."));
  }
  function stage() {
    const text = request();
    if (!text) return;
    const result = onStage(text);
    setNotice(result ? t("已放入对话草稿，确认后再发送。", "Added to your draft. Review it before sending.")
      : t("未写入，调整要求已保留。请检查输入框和本轮资料。", "Your request is kept here. Check the composer and shared sources."));
  }

  return <div className="bm-adaptive-feedback">
    <button type="button" className="bm-feedback-trigger" data-adaptive-feedback="" data-adjusted={activity.changes > 0}
      aria-expanded={open} aria-controls={panel} disabled={sending} onClick={() => setOpen(v => !v)}>
      <MessageSquarePlus size={15} aria-hidden="true"/>{t("让 Agent 调整", "Ask the Agent to adjust")}
      {activity.changes > 0 && <span>{activity.changes} {t("次操作", "actions")}</span>}
      <ChevronDown size={14} aria-hidden="true"/>
    </button>
    {open && <div className="bm-feedback-panel" id={panel}>
      <label>
        <span>{t("调整要求", "Adjustment request")}</span>
        <textarea rows={3} maxLength={1000} disabled={sending} value={intent} aria-label={t("调整要求", "Adjustment request")}
          placeholder={fallback} onChange={e => { setIntent(e.target.value); setNotice(""); }}/>
      </label>
      {waiting ? <span role="status">{activity.rejected
        ? t("上次操作未生效，请重试后核对。", "That action was not accepted. Retry before drafting.")
        : t("正在更新操作数据…", "Updating the preview…")}</span> : preview && <>
        <div className="bm-feedback-facts">
          <strong>{preview.title}</strong>
          {preview.button && <span>{t("最近点击", "Last button")} · {preview.button}</span>}
          {preview.controls?.map(({ label, value }, i) => <span key={i}>{label} · {typeof value === "boolean"
            ? value ? t("已选", "On") : t("未选", "Off") : value}</span>)}
          {preview.metrics?.map(({ label, value, unit }, i) => <span key={i}>{label} · {value} {unit}</span>)}
        </div>
        <details>
          <summary>{t("查看将分享的操作数据", "Review the data to share")}</summary>
          <pre aria-label={t("将分享的操作数据", "Data to share")}>{JSON.stringify(preview)}</pre>
        </details>
      </>}
      <small>{onSend
        ? t("留空使用上方建议。发送后会把操作数据和要求交给 Agent。", "Leave blank to use the suggestion. Sending shares the request and the data shown above.")
        : t("留空使用上方建议。只起草，不自动发送。", "Leave blank to use the suggestion. Nothing is sent automatically.")}</small>
      <div className="bm-feedback-actions">
        {onSend && preview && <button type="button" className="bm-feedback-stage" data-send-feedback=""
          onClick={send} disabled={waiting || sending}>
          <Send size={14} aria-hidden="true"/>{sending ? t("发送中…", "Sending…") : t("发送并生成下一版", "Send and generate next version")}
        </button>}
        <button type="button" className={onSend ? "" : "bm-feedback-stage"} onClick={stage} disabled={!preview || waiting || sending}>
          <PenLine size={14} aria-hidden="true"/>{t("放入对话草稿", "Add to chat draft")}
        </button>
      </div>
      {notice && <span role="status">{notice}</span>}
    </div>}
  </div>;
}
