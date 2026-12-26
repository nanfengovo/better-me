/** @jsxRuntime automatic */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { AudioLines, Check, Loader2, Mic, MicOff, RotateCcw, Send, ShieldCheck, Square, Volume2, VolumeX, X } from "lucide-react";
import { InventoryDictation, type DictationLanguage, type DictationState } from "../lib/inventory-dictation";
import { identityGenerationSnapshot, subscribeIdentityChange } from "../lib/identity";
import { dictationReviewMarks, type ReviewMark } from "../lib/dictation-review";
import { suspendAutoSpeechForRecording, type useAgentSpeech, type useSessionAutoSpeech } from "./AgentSpeechControl";
import "./agent-voice-input.css";

export type VoiceTranslateFn = (zh: string, en: string) => string;

type VoiceOptions = {
  active: boolean;
  disabled: boolean;
  onInsert: (text: string) => void;
  scope?: string;
  speech?: ReturnType<typeof useAgentSpeech>;
  autoSpeech?: ReturnType<typeof useSessionAutoSpeech>;
  busy?: boolean;
  canSend?: boolean;
  onSend?: (text: string) => Promise<boolean>;
};
export type CompanionVoiceController = ReturnType<typeof useCompanionVoiceInput>;

/** The quote editor only receives onInsert. Only the main chat supplies a send
 * action and a scoped, temporary opt-in to reading future replies. */
export function useCompanionVoiceInput(options: VoiceOptions) {
  const { active, disabled, scope, speech, autoSpeech, busy, onSend } = options;
  const generation = useSyncExternalStore(subscribeIdentityChange, identityGenerationSnapshot, identityGenerationSnapshot);
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<DictationState>({ phase: "idle" });
  const [language, setLanguage] = useState<DictationLanguage>("zh-CN");
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const [failed, setFailed] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const pending = useRef<symbol | null>(null);
  const hold = useRef<(() => void) | null>(null);
  const bound = useRef<{ scope?: string; generation: string } | null>(null);
  const current = useRef(options);
  current.current = options;
  const allowed = useCallback(() => {
    const target = bound.current;
    return target && target.scope === current.current.scope && target.generation === identityGenerationSnapshot()
      && current.current.active && !current.current.disabled && !document.hidden && window.top === window;
  }, []);

  const [engine] = useState(() => new InventoryDictation(next => {
    if (!["opening", "listening", "finishing"].includes(next.phase)) {
      hold.current?.();
      hold.current = null;
    }
    setState(next);
    setDraft(next.transcript ?? "");
    setFailed(false);
  }, () => { if (!allowed()) throw new Error("Voice permission expired"); }));

  const close = useCallback(() => {
    bound.current = null;
    pending.current = null;
    engine.cancel();
    current.current.autoSpeech?.endConversation();
    setSending(false);
    setSent(false);
    setOpen(false);
  }, [engine]);

  useLayoutEffect(() => {
    if (bound.current) close();
    const hide = () => { if (document.hidden) close(); };
    // Window focus can change for system permission dialogs. Cancel any
    // in-flight capture, never resume it on focus or visibility restoration.
    const blur = () => { if (hold.current) engine.cancel(); };
    window.addEventListener("pagehide", close);
    window.addEventListener("blur", blur);
    document.addEventListener("visibilitychange", hide);
    return () => {
      window.removeEventListener("pagehide", close);
      window.removeEventListener("blur", blur);
      document.removeEventListener("visibilitychange", hide);
      pending.current = null;
      hold.current?.();
      hold.current = null;
      engine.cancel(false);
    };
  }, [engine, close, generation, scope, active]);

  useLayoutEffect(() => {
    if (disabled && !pending.current && bound.current) close();
  }, [disabled, close]);

  useEffect(() => {
    if (state.phase !== "listening") return;
    const start = performance.now();
    const timer = setInterval(() => setElapsed(Math.min(30, Math.floor((performance.now() - start) / 1000))), 1000);
    return () => clearInterval(timer);
  }, [state.phase]);

  const marks = useMemo(
    () => dictationReviewMarks(draft, draft === state.transcript ? state.uncertain : []),
    [draft, state.transcript, state.uncertain],
  );
  const holding = state.phase === "opening" || state.phase === "listening";
  const ready = state.phase === "ready" || holding;
  const conversation = Boolean(open && autoSpeech?.conversation);
  const available = Boolean(onSend && speech && autoSpeech && scope);
  const selected = speech?.state.key?.startsWith(speech.scope + "\0");
  const toggle = () => {
    if (open) return close();
    if (!active || disabled || document.hidden || generation !== identityGenerationSnapshot()) return;
    bound.current = { scope, generation };
    setOpen(true);
    if (!available) void engine.prepare(language);
  };
  const prepare = () => { if (allowed()) void engine.prepare(language); };
  const changeLanguage = (next: DictationLanguage) => {
    if (!allowed() || pending.current || !["idle", "error", "ready", "loading"].includes(state.phase)) return;
    engine.cancel();
    setLanguage(next);
    if (conversation || state.phase !== "idle") void engine.prepare(next);
  };
  const startConversation = () => {
    if (!allowed() || !available || !autoSpeech || holding || pending.current) return;
    autoSpeech.beginConversation();
    prepare();
  };
  const press = () => {
    if (!allowed() || pending.current || hold.current || state.phase !== "ready") return;
    speech?.interruptForAudio();
    hold.current = suspendAutoSpeechForRecording();
    setElapsed(0);
    void engine.press();
  };
  const applyDraft = () => {
    if (!allowed() || pending.current || state.phase !== "review" || !draft.trim()) return;
    current.current.onInsert(draft.trim());
    close();
  };
  const send = async () => {
    const text = draft.trim();
    const target = current.current;
    if (!allowed() || !target.canSend || !target.onSend || !target.autoSpeech?.conversation ||
        state.phase !== "review" || !text || pending.current || target.busy) return;
    const token = pending.current = Symbol();
    setSending(true);
    setFailed(false);
    let accepted = false;
    try { accepted = await target.onSend(text); }
    catch { /* The reviewed text stays available until the user discards it. */ }
    if (pending.current !== token) return;
    pending.current = null;
    setSending(false);
    if (!accepted) { setFailed(true); return; }
    setSent(true);
    engine.next();
  };
  return {
    open, state, language, changeLanguage, draft, setDraft, marks, holding, ready, elapsed,
    toggle, close, prepare, press, release: () => engine.release(), cancel: () => engine.cancel(),
    applyDraft, discardDraft: () => engine.next(), conversation, available, startConversation,
    send, sending: sending || Boolean(busy), sent, failed, canSend: Boolean(options.canSend),
    reading: selected && speech?.state.phase !== "idle", readIssue: selected && speech?.state.issue,
    stopReading: speech?.stop, autoRead: autoSpeech?.enabled, toggleReading: autoSpeech?.toggle,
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
        "本机语音输入与对话，支持普通话和英语。音频留在本机，转写后先核对。",
        "Local Mandarin and English voice input. Review the text before sending. Audio stays on this device.",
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

  const { state, holding, ready, marks, draft, conversation } = voice;
  const canChoose = !voice.sending && ["idle","ready","error","loading"].includes(state.phase);

  const statusText =
    state.message ?? (voice.sending
      ? t("已提交文字，正在等待回复。麦克风已关闭。", "Text submitted. Waiting for a reply with the microphone off.")
      : voice.failed
        ? t("请查看对话中的提示。转写仍保留在这里，没有自动重发。", "Check the chat notice. Your transcript is still here. Nothing was resent.")
        : voice.reading && conversation
          ? t("正在本机朗读。你可以打断，或直接开始下一轮。", "Reading aloud. You can interrupt or speak again.")
          : voice.readIssue && conversation && ready
            ? t("本机朗读暂不可用，仍可阅读文字或继续说。", "Local playback is unavailable. Read the text or speak again.")
            : undefined) ??
    ({
      idle: voice.available && !conversation
        ? t("语音对话会自动朗读新回复。按下录音后才会打开麦克风，发送前可以修改文字。", "Voice chat reads new replies aloud. The microphone starts only when you press Record. Review the text before sending.")
        : t("先准备本机语音，麦克风暂时关闭。", "Prepare the recognizer first. The microphone stays off."),
      loading: t("正在准备本机离线识别，麦克风未打开。", "Preparing offline recognition. The microphone is off."),
      ready: conversation
        ? t("每次最多说 30 秒。说完点结束，核对后再发送。", "Speak for up to 30 seconds. Stop and review before sending.")
        : t("按住说话或空格键，松开后核对文字。最长 30 秒。", "Hold to speak or press Space, release to review. Up to 30 seconds."),
      opening: t("等待麦克风许可…", "Waiting for microphone permission…"),
      listening: conversation ? t("正在本机收音。", "Listening on this device.") : t("正在本机收音，松开结束。", "Listening locally… release to finish."),
      finishing: t("麦克风已关闭，正在整理转写…", "Microphone closed, finishing transcript…"),
      review: conversation
        ? voice.canSend
          ? t("请核对文字。确认后，文字将按本次对话的模型与资料授权发送。", "Check the text. Confirm to send it using this chat’s model and sharing settings.")
          : t("请先检查已有草稿、资料或任务提示。也可以把转写填入输入框。", "Check your existing draft, sources or task notice first. You can also insert the text into the composer.")
        : marks.length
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
      data-phase={state.phase}
      aria-label={t("本机语音输入", "Local voice input")}
      onKeyDown={event => {
        if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
        event.stopPropagation();
        voice.close();
      }}
    >
      <div className="agent-voice-tray-head">
        <span className="agent-voice-tray-title">
          <Mic size={12} aria-hidden="true" />
          <span>{conversation ? t("语音对话", "Voice chat") : t("本机语音输入", "Local voice input")}</span>
          <span className="agent-voice-privacy-pill">
            <ShieldCheck size={10} aria-hidden="true" />
            <span>{t("离线 · 不上传音频", "Offline · On-device")}</span>
          </span>
        </span>
        <button
          type="button"
          className="agent-voice-tray-close"
          data-testid="voice-exit"
          aria-label={conversation ? t("退出语音对话", "Exit voice chat") : t("关闭语音面板", "Close voice panel")}
          onClick={voice.close}
        >
          <X size={12} aria-hidden="true" />
        </button>
      </div>

      {!voice.sending && (canChoose || conversation) && (
        <div className="agent-voice-tray-actions">
          {canChoose && <select aria-label={t("识别语言", "Recognition language")} data-testid="voice-language"
            className="agent-voice-language" value={voice.language}
            onChange={event => voice.changeLanguage(event.target.value === "en-US" ? "en-US" : "zh-CN")}>
            <option value="zh-CN">{t("普通话", "Mandarin")}</option>
            <option value="en-US">English</option>
          </select>}
          {voice.available && !conversation && canChoose && <button type="button"
            className="agent-voice-action is-primary" data-testid="voice-conversation-start"
            disabled={disabled} onClick={voice.startConversation}>
            <AudioLines size={14} aria-hidden="true"/>{t("开启语音对话", "Start voice chat")}
          </button>}
          {conversation && canChoose && <button type="button" className="agent-voice-action"
            onClick={voice.toggleReading} aria-pressed={voice.autoRead}>
            {voice.autoRead ? <Volume2 size={14} aria-hidden="true"/> : <VolumeX size={14} aria-hidden="true"/>}
            {voice.autoRead ? t("自动朗读已开", "Auto-read on") : t("自动朗读已关", "Auto-read off")}
          </button>}
          {conversation && voice.reading && <button type="button" className="agent-voice-action"
            data-testid="voice-interrupt" onClick={voice.stopReading}>
            <Square size={12} aria-hidden="true"/>{t("打断朗读", "Interrupt")}
          </button>}
        </div>
      )}

      <p className="agent-voice-tray-status" role="status">
        {statusText}
      </p>
      {state.phase === "error" && voice.language === "en-US" && <details className="agent-voice-tray-status">
        <summary>{t("缺少英语模型？", "Missing the English model?")}</summary>
        {t("可改用普通话。源码版可在项目根目录运行以下命令，从 Alpha Cephei 下载并校验英语模型，随后重新构建。",
          "Mandarin is still available. For a source build, run this command from the repository root to download and verify the English model from Alpha Cephei, then rebuild.")}
        <code className="block break-all">python3 apps/web/scripts/pack-english-speech.py --download</code>
      </details>}

      {!voice.sending && (state.phase === "idle" || state.phase === "error") && (
        <div className="agent-voice-tray-actions">
          <button
            type="button"
            className="agent-voice-action"
            disabled={disabled}
            onClick={voice.prepare}
          >
            <RotateCcw size={12} aria-hidden="true" />
            <span>{state.phase === "error" ? t("重新准备本机语音", "Retry local voice") : voice.available && !conversation
              ? t("仅听写到输入框", "Dictate only") : t("准备本机语音", "Prepare local voice")}</span>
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

      {ready && !voice.sending && (
        <div className="agent-voice-tray-actions">
          {conversation ? <button type="button" data-testid="voice-record"
            className={`agent-voice-hold ${holding ? "is-holding" : ""}`}
            disabled={disabled} aria-pressed={holding} onClick={holding ? voice.release : voice.press}>
            {holding ? <Square size={13} aria-hidden="true"/> : <Mic size={13} aria-hidden="true"/>}
            {holding ? t("结束录音", "Stop recording") : voice.sent ? t("继续说", "Speak again") : t("开始录音", "Record")}
            {holding && <span className="agent-voice-time">{voice.elapsed} / 30 s</span>}
          </button> : <button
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
          </button>}
          {holding && (
            <button type="button" className="agent-voice-action" onClick={voice.cancel}>
              {t("取消", "Cancel")}
            </button>
          )}
        </div>
      )}

      {state.phase === "review" && !voice.sending && (
        <div className="agent-voice-review">
          <textarea
            ref={textareaRef}
            className="agent-voice-review-field"
            lang={voice.language}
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
            {conversation && <button type="button" className="agent-voice-action is-primary"
              data-testid="voice-confirm-send" disabled={!draft.trim() || disabled || !voice.canSend}
              onClick={() => void voice.send()}>
              <Send size={12} aria-hidden="true"/>{t("确认发送文字", "Confirm and send text")}
            </button>}
            <button
              type="button"
              className={conversation ? "agent-voice-action" : "agent-voice-action is-primary"}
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
