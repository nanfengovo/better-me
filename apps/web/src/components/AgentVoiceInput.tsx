/** @jsxRuntime automatic */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, Loader2, Mic, MicOff, RotateCcw, ShieldCheck, X } from "lucide-react";
import { InventoryDictation, type DictationState } from "../lib/inventory-dictation";
import { dictationReviewMarks, type ReviewMark } from "../lib/dictation-review";
import "./agent-voice-input.css";

export type VoiceTranslateFn = (zh: string, en: string) => string;

export interface CompanionVoiceController {
  open: boolean;
  state: DictationState;
  draft: string;
  setDraft: (value: string) => void;
  marks: ReviewMark[];
  holding: boolean;
  ready: boolean;
  toggle: () => void;
  close: () => void;
  prepare: () => void;
  press: () => void;
  release: () => void;
  cancel: () => void;
  applyDraft: () => void;
  discardDraft: () => void;
}

/**
 * Local-only offline Mandarin voice input controller for Agent Companion.
 * Reuses the pinned Vosk WASM + AudioWorklet pipeline; audio never leaves the machine
 * and recognized text always requires explicit user confirmation before entering the draft.
 */
export function useCompanionVoiceInput({
  active,
  disabled,
  onInsert,
}: {
  active: boolean;
  disabled: boolean;
  onInsert: (text: string) => void;
}): CompanionVoiceController {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<DictationState>({ phase: "idle" });
  const [draft, setDraft] = useState("");
  const currentRef = useRef({ active, disabled, onInsert });
  currentRef.current = { active, disabled, onInsert };

  const [engine] = useState(
    () =>
      new InventoryDictation(
        (next) => {
          setState(next);
          if (next.phase === "review") {
            setDraft(next.transcript ?? "");
          } else if (next.phase === "idle" || next.phase === "ready") {
            setDraft("");
          }
        },
        () => {
          if (!currentRef.current.active || currentRef.current.disabled || document.hidden) {
            throw new Error("语音输入已失效");
          }
        },
      ),
  );

  useEffect(() => {
    const cancelAll = () => engine.cancel();
    const onVisibility = () => {
      if (document.hidden) cancelAll();
    };
    window.addEventListener("pagehide", cancelAll);
    window.addEventListener("blur", cancelAll);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pagehide", cancelAll);
      window.removeEventListener("blur", cancelAll);
      document.removeEventListener("visibilitychange", onVisibility);
      engine.cancel(false);
    };
  }, [engine]);

  useEffect(() => {
    if (!active || disabled) {
      engine.cancel();
      if (!active) setOpen(false);
    }
  }, [active, disabled, engine]);

  const marks = useMemo(
    () => dictationReviewMarks(draft, draft === state.transcript ? state.uncertain : []),
    [draft, state.transcript, state.uncertain],
  );

  const close = useCallback(() => {
    engine.cancel();
    setOpen(false);
  }, [engine]);

  const prepare = useCallback(() => {
    if (!currentRef.current.active || currentRef.current.disabled) return;
    void engine.prepare();
  }, [engine]);

  const toggle = useCallback(() => {
    if (open) {
      close();
      return;
    }
    if (!currentRef.current.active || currentRef.current.disabled) return;
    setOpen(true);
    void engine.prepare();
  }, [close, engine, open]);

  const press = useCallback(() => {
    if (!currentRef.current.active || currentRef.current.disabled) return;
    void engine.press();
  }, [engine]);

  const release = useCallback(() => {
    engine.release();
  }, [engine]);

  const cancel = useCallback(() => {
    engine.cancel();
  }, [engine]);

  const applyDraft = useCallback(() => {
    const trimmed = draft.trim();
    if (!trimmed || !currentRef.current.active || currentRef.current.disabled) return;
    currentRef.current.onInsert(trimmed);
    engine.next();
    setOpen(false);
  }, [draft, engine]);

  const discardDraft = useCallback(() => {
    engine.next();
  }, [engine]);

  const holding = state.phase === "opening" || state.phase === "listening";
  const ready = state.phase === "ready" || holding;

  return {
    open,
    state,
    draft,
    setDraft,
    marks,
    holding,
    ready,
    toggle,
    close,
    prepare,
    press,
    release,
    cancel,
    applyDraft,
    discardDraft,
  };
}

export function AgentVoiceTriggerButton({
  voice,
  disabled,
  t,
}: {
  voice: CompanionVoiceController;
  disabled: boolean;
  t: VoiceTranslateFn;
}) {
  const active = voice.open;
  const listening = voice.state.phase === "listening";
  const label = active
    ? t("关闭本机语音输入", "Close local voice input")
    : t("本机语音输入", "Local voice input");
  return (
    <button
      type="button"
      className={`agent-voice-btn ${active ? "is-open" : ""} ${listening ? "is-listening" : ""}`.trim()}
      data-testid="agent-companion-voice-trigger"
      aria-label={label}
      aria-expanded={active}
      aria-pressed={active}
      title={t(
        "本机普通话语音输入（离线识别，音频不上传云端；转写后可核对再填入）",
        "Local offline Mandarin dictation (audio stays on this device; review before inserting)",
      )}
      disabled={disabled}
      onClick={voice.toggle}
    >
      {voice.state.phase === "loading" ? (
        <Loader2 size={14} className="agent-voice-spin" aria-hidden="true" />
      ) : active ? (
        <MicOff size={14} aria-hidden="true" />
      ) : (
        <Mic size={14} aria-hidden="true" />
      )}
    </button>
  );
}

export function AgentVoiceTray({
  voice,
  disabled,
  t,
}: {
  voice: CompanionVoiceController;
  disabled: boolean;
  t: VoiceTranslateFn;
}) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  if (!voice.open) return null;

  const { state, holding, ready, marks, draft } = voice;

  const statusText =
    state.message ??
    ({
      idle: t("点击下方按钮准备本机普通话模型，不会自动打开麦克风。", "Prepare local Mandarin engine; microphone stays off until you hold to speak."),
      loading: t("正在准备本机普通话模型（离线识别，不上传音频）…", "Loading local Mandarin model (offline, audio never leaves device)…"),
      ready: t("按住「按住说话」或空格键说出问题，松开后先核对再填入（最长 30 秒）。", "Hold to speak (or press Space), release to review before inserting (up to 30s)."),
      opening: t("等待麦克风许可…", "Waiting for microphone permission…"),
      listening: t("正在本机收音，松开结束。", "Listening locally… release to finish."),
      finishing: t("麦克风已关闭，正在整理转写…", "Microphone closed, finishing transcript…"),
      review: marks.length
        ? t("可点下方标记快速核对否定词、数字和术语，确认后填入输入框。", "Tap cues below to review negations, numbers, or terms before inserting.")
        : t("请核对转写文字（尤其否定词、数字与术语），确认后填入输入框。", "Review the transcript before inserting into the composer."),
      error: t("本机语音暂不可用，可重试或直接打字。", "Local voice unavailable; retry or continue typing."),
    })[state.phase];

  const jumpToMark = (mark: ReviewMark) => {
    const field = textareaRef.current;
    if (!field || field.value.slice(mark.start, mark.end) !== mark.text) return;
    field.focus();
    field.setSelectionRange(mark.start, mark.end);
  };

  return (
    <section
      className={`agent-voice-tray is-${state.phase}`}
      data-testid="agent-companion-voice-tray"
      aria-label={t("本机普通话语音输入", "Local Mandarin voice input")}
    >
      <div className="agent-voice-tray-head">
        <span className="agent-voice-tray-title">
          <Mic size={12} aria-hidden="true" />
          <span>{t("本机语音输入", "Local voice input")}</span>
          <span className="agent-voice-privacy-pill">
            <ShieldCheck size={10} aria-hidden="true" />
            <span>{t("离线 · 不上传音频", "Offline · On-device")}</span>
          </span>
        </span>
        <button
          type="button"
          className="agent-voice-tray-close"
          aria-label={t("关闭语音面板", "Close voice panel")}
          onClick={voice.close}
        >
          <X size={12} aria-hidden="true" />
        </button>
      </div>

      <p className="agent-voice-tray-status" role="status">
        {statusText}
      </p>

      {(state.phase === "idle" || state.phase === "error") && (
        <div className="agent-voice-tray-actions">
          <button
            type="button"
            className="agent-voice-action is-primary"
            disabled={disabled}
            onClick={voice.prepare}
          >
            <RotateCcw size={12} aria-hidden="true" />
            <span>{state.phase === "error" ? t("重新准备本机语音", "Retry local voice") : t("准备本机普通话模型", "Prepare local voice")}</span>
          </button>
        </div>
      )}

      {(state.phase === "loading" || state.phase === "finishing") && (
        <div className="agent-voice-tray-actions">
          <span className="agent-voice-busy-chip">
            <Loader2 size={12} className="agent-voice-spin" aria-hidden="true" />
            <span>{state.phase === "loading" ? t("模型准备中…", "Preparing model…") : t("整理转写中…", "Finalizing…")}</span>
          </span>
          <button type="button" className="agent-voice-action" onClick={voice.cancel}>
            {t("取消", "Cancel")}
          </button>
        </div>
      )}

      {ready && (
        <div className="agent-voice-tray-actions">
          <button
            type="button"
            className={`agent-voice-hold ${holding ? "is-holding" : ""}`.trim()}
            aria-label={t("按住说话", "Hold to speak")}
            aria-pressed={holding}
            disabled={disabled}
            onPointerDown={(event) => {
              if (disabled || event.button !== 0 || !event.isPrimary) return;
              event.currentTarget.setPointerCapture(event.pointerId);
              voice.press();
            }}
            onPointerUp={voice.release}
            onPointerCancel={voice.cancel}
            onLostPointerCapture={voice.release}
            onContextMenu={(event) => event.preventDefault()}
            onKeyDown={(event) => {
              if (event.key === " " || event.key === "Enter") {
                event.preventDefault();
                if (!event.repeat) voice.press();
              }
            }}
            onKeyUp={(event) => {
              if (event.key === " " || event.key === "Enter") {
                event.preventDefault();
                voice.release();
              }
            }}
            onBlur={voice.release}
          >
            {holding && <span className="agent-voice-wave" aria-hidden="true"><i /><i /><i /></span>}
            <Mic size={13} aria-hidden="true" />
            <span>{holding ? t("松开结束收音", "Release to stop") : t("按住说话", "Hold to speak")}</span>
          </button>
          {holding && (
            <button type="button" className="agent-voice-action" onClick={voice.cancel}>
              {t("取消", "Cancel")}
            </button>
          )}
        </div>
      )}

      {state.phase === "review" && (
        <div className="agent-voice-review">
          <textarea
            ref={textareaRef}
            className="agent-voice-review-field"
            rows={2}
            maxLength={7000}
            aria-label={t("核对本次转写", "Review dictated text")}
            value={draft}
            onChange={(event) => voice.setDraft(event.target.value)}
          />
          {marks.length > 0 && (
            <div className="agent-voice-marks" role="group" aria-label={t("定位需要核对的原词", "Jump to words to verify")}>
              {marks.slice(0, 5).map((mark) => (
                <button
                  type="button"
                  key={`${mark.start}-${mark.end}`}
                  className="agent-voice-mark-chip"
                  aria-label={`定位${mark.kind}：${mark.text}`}
                  onClick={() => jumpToMark(mark)}
                >
                  <span>{mark.kind}</span>
                  <strong>{mark.text}</strong>
                </button>
              ))}
            </div>
          )}
          <div className="agent-voice-tray-actions">
            <button
              type="button"
              className="agent-voice-action is-primary"
              disabled={!draft.trim() || disabled}
              onClick={voice.applyDraft}
            >
              <Check size={12} aria-hidden="true" />
              <span>{t("填入输入框", "Insert into draft")}</span>
            </button>
            <button type="button" className="agent-voice-action" onClick={voice.discardDraft}>
              {t("重说 / 丢弃", "Retake")}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
