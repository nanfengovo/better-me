import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Loader2, Pause, Play, RotateCcw, Square, Volume2, VolumeX, X } from "lucide-react";
import type { ChatMessage } from "../services/agent-client";
import { identityGenerationSnapshot, subscribeIdentityChange } from "../lib/identity";
import { canReadReply, LocalSpeech, type SpeechIssue, type SpeechPlaybackOptions } from "../lib/local-speech";
import { useUiPreferences } from "../lib/ui-preferences";
import "./agent-speech-control.css";

const controllers = new WeakMap<Window, LocalSpeech>();
const recordingHolds = new WeakMap<Window, Set<symbol>>();

/** A manual take owns the microphone from the permission request through finalization. */
export function suspendAutoSpeechForRecording() {
  const holds = recordingHolds.get(window) ?? new Set<symbol>();
  const token = Symbol();
  holds.add(token);
  recordingHolds.set(window, holds);
  return () => { holds.delete(token); };
}

function controller() {
  if (typeof window === "undefined") return new LocalSpeech({
    engine: () => undefined, utterance: () => { throw new Error("No speech engine"); },
  });
  let value = controllers.get(window);
  if (!value) {
    value = new LocalSpeech({ engine: () => window.speechSynthesis,
      utterance: text => new window.SpeechSynthesisUtterance(text) });
    controllers.set(window, value);
  }
  return value;
}

export function useAgentSpeech(scope: string, active: boolean) {
  const speech = useMemo(controller, []);
  const state = useSyncExternalStore(speech.subscribe, speech.snapshot, speech.snapshot);
  useEffect(() => {
    if (!active) { speech.stop(scope); return; }
    speech.warmVoices();
    const stop = () => speech.stop(scope);
    const visibility = () => { if (document.visibilityState === "hidden") stop(); };
    window.addEventListener("pagehide", stop);
    document.addEventListener("visibilitychange", visibility);
    return () => { window.removeEventListener("pagehide", stop); document.removeEventListener("visibilitychange", visibility); stop(); };
  }, [speech, scope, active]);
  const read = useCallback((message: ChatMessage) => {
    if (active && document.visibilityState !== "hidden") speech.read(scope, message);
  }, [active, scope, speech]);
  const stop = useCallback(() => speech.stop(scope), [scope, speech]);
  const interruptForAudio = useCallback(() => { if (active) speech.stop(); }, [active, speech]);
  const togglePause = useCallback(() => speech.togglePause(scope), [scope, speech]);
  const dismissIssue = useCallback(() => speech.dismissIssue(scope), [scope, speech]);
  const readText = useCallback(
    (id: string, text: string, authorize?: () => Promise<boolean>, options?: SpeechPlaybackOptions) => {
      if (active && document.visibilityState !== "hidden") speech.readText(scope, id, text, authorize, options);
    },
    [active, scope, speech],
  );
  return useMemo(
    () => ({ state, read, readText, stop, interruptForAudio, togglePause, dismissIssue, scope }),
    [state, read, readText, stop, interruptForAudio, togglePause, dismissIssue, scope],
  );
}

/** Speak only the visible prompt when a reply consists entirely of tools.
 * Do not read source code, draft examples, answer keys or calculator values. */
function conversationPassages(blocks: NonNullable<ChatMessage["adaptive"]>) {
  const spoken = blocks.filter(block => block.type === "speech");
  if (spoken.length) return spoken;
  const prose = blocks.filter(block => block.type === "text");
  if (prose.length) return prose;
  return blocks.flatMap(block => {
    switch (block.type) {
      case "choice": return [{ text: block.question.slice(0, 240) }];
      case "draft": return [{ text: block.label }];
      case "checklist": return [{ text: [block.title, ...block.items.slice(0, 3)].join(". ").slice(0, 320) }];
      case "goal": return [{ text: [block.title, block.next].join(". ").slice(0, 320) }];
      case "app":
      case "plot":
      case "calculator": return [{ text: block.title }];
      default: return [];
    }
  });
}

/** Opt-in per-session auto-read toggle; never persisted and never replays restored history. */
export function useSessionAutoSpeech(
  messages: readonly ChatMessage[],
  speech: ReturnType<typeof useAgentSpeech>,
  active: boolean,
  sessionKey = "",
) {
  const generation = useSyncExternalStore(subscribeIdentityChange, identityGenerationSnapshot, identityGenerationSnapshot);
  const key = JSON.stringify([generation, sessionKey, speech.scope]);
  const [optedInSession, setOptedInSession] = useState<string | null>(null);
  const [voice, setVoice] = useState<{ key: string; muted: boolean } | null>(null);
  const conversation = active && voice?.key === key;
  // Check both on render. An effect resetting consent runs too late for a restored thread.
  const enabled = active && (conversation ? !voice.muted : optedInSession === key);
  const seenIdsRef = useRef<Set<string>>(new Set());
  const { read, readText, stop } = speech;

  useEffect(() => {
    setOptedInSession(null);
    setVoice(null);
    if (!active) return;
    const revoke = () => { setOptedInSession(null); setVoice(null); stop(); };
    const visibility = () => { if (document.visibilityState === "hidden") revoke(); };
    window.addEventListener("pagehide", revoke);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      window.removeEventListener("pagehide", revoke);
      document.removeEventListener("visibilitychange", visibility);
      stop();
    };
  }, [active, key, stop]);

  // Session-only permission. Leaving voice mode restores the user's ordinary
  // auto-read choice without replaying messages which arrived while muted.
  const beginConversation = useCallback(() => {
    if (!active || document.hidden || identityGenerationSnapshot() !== generation) return;
    stop();
    seenIdsRef.current = new Set(messages.map(message => message.id));
    setVoice({ key, muted: false });
  }, [active, generation, key, messages, stop]);
  const endConversation = useCallback(() => {
    if (!conversation) return;
    stop();
    seenIdsRef.current = new Set(messages.map(message => message.id));
    setVoice(null);
  }, [conversation, messages, stop]);

  const toggle = useCallback(() => {
    if (conversation) {
      if (enabled) stop();
      seenIdsRef.current = new Set(messages.map(message => message.id));
      setVoice({ key, muted: enabled });
      return;
    }
    if (enabled) {
      setOptedInSession(null);
      stop();
    } else if (active && document.visibilityState !== "hidden") {
      seenIdsRef.current = new Set(messages.map((message) => message.id));
      setOptedInSession(key);
    }
  }, [active, conversation, enabled, key, messages, stop]);

  useEffect(() => {
    if (!enabled || document.visibilityState === "hidden" || identityGenerationSnapshot() !== generation) return;
    let newestPlayable: ChatMessage | undefined;
    for (const message of messages) {
      if (seenIdsRef.current.has(message.id)) continue;
      if (message.role !== "assistant" || message.meta?.status === "error" || message.content.startsWith("⚠️")) {
        seenIdsRef.current.add(message.id);
        continue;
      }
      const hasConfirmedView = conversation && message.adaptive?.length && message.meta?.source === "agent-host" &&
        message.meta.status === "ready" && message.meta.completeness !== "empty" && message.meta.completeness !== "truncated";
      if (hasConfirmedView || canReadReply(message)) {
        seenIdsRef.current.add(message.id);
        newestPlayable = message;
      }
    }
    // Consume arrivals silently during a take, so releasing the mic cannot replay them.
    if (!newestPlayable || recordingHolds.get(window)?.size) return;
    if (conversation && newestPlayable.adaptive?.length) {
      const passages = conversationPassages(newestPlayable.adaptive);
      if (passages.length) readText(newestPlayable.id, "", undefined, { passages });
      return;
    }
    read(newestPlayable);
  }, [conversation, enabled, generation, messages, read, readText]);

  return { enabled, toggle, conversation, beginConversation, endConversation };
}

export function AgentAutoSpeechToggle({ enabled, onToggle, className = "", compact = false }: {
  enabled: boolean;
  onToggle: () => void;
  className?: string;
  compact?: boolean;
}) {
  const { t } = useUiPreferences();
  const label = enabled
    ? t("自动朗读新回复已开", "Auto-read new replies on")
    : t("自动朗读新回复", "Auto-read new replies");
  return (
    <button
      type="button"
      data-testid="agent-auto-speech-toggle"
      className={`agent-auto-speech-toggle ${enabled ? "is-enabled" : ""} ${compact ? "is-compact" : ""} ${className}`.trim()}
      aria-label={label}
      aria-pressed={enabled}
      title={t(
        "使用本机音色朗读新到达的完整回复。关闭会话或切到后台后，需重新开启。",
        "Read new, complete replies using a local voice. Turn this on again after closing the conversation or switching away.",
      )}
      onClick={onToggle}
    >
      {enabled ? <Volume2 size={compact ? 13 : 11} aria-hidden="true" /> : <VolumeX size={compact ? 13 : 11} aria-hidden="true" />}
      {!compact && <span>{enabled ? t("自动朗读: 开", "Auto-read: On") : t("自动朗读", "Auto-read")}</span>}
    </button>
  );
}

const issues: Record<SpeechIssue, [string, string]> = {
  unavailable: ["当前环境不支持本机朗读，文字仍可阅读。", "Local speech is unavailable; the text is still here."],
  voice_missing: ["本机缺少所需语言的音色。", "A local voice for the required language is missing."],
  voices_loading: ["本机音色尚未就绪，请稍后重试。", "Local voices are not ready yet. Try again shortly."],
  failed: ["本机朗读未能完成，请重试；未改用云端。", "Local speech could not finish. Try again; no cloud fallback was used."],
  empty: ["这条回复没有可朗读的正文。", "This reply has no readable prose."],
  access_revoked: ["资料权限已撤回或无法核对，朗读已停止。", "Material access was revoked or could not be checked; reading stopped."],
};
export function AgentSpeechControl({ message, speech }: { message: ChatMessage; speech: ReturnType<typeof useAgentSpeech> }) {
  const { t } = useUiPreferences();
  if (!canReadReply(message)) return null;
  const selected = speech.state.key === `${speech.scope}\0${message.id}`;
  const starting = selected && speech.state.phase === "starting";
  const playing = selected && speech.state.phase !== "idle";
  const paused = playing && speech.state.phase === "paused";
  const missing = selected ? speech.state.missingLanguages ?? [] : [];
  const missingLabel = missing.map(lang => lang === "zh-CN" ? t("中文", "Chinese") : t("英文", "English")).join(t("、", ", "));
  const label = playing
    ? paused ? t("继续朗读", "Resume reading") : t("暂停朗读", "Pause reading")
    : t("本机朗读", "Read aloud locally");
  const stopLabel = t("停止朗读", "Stop reading");
  const status = speech.state.waitingForVoices ? t("正在加载音色", "Loading voices")
    : starting ? t("准备朗读", "Preparing playback")
    : paused ? t("已暂停", "Paused") : t("朗读中", "Reading");
  const issue = selected && speech.state.issue;
  return (
    <>
      <span className={playing ? "agent-speech-control is-playing" : "agent-speech-control"}>
        {playing && (
          <span className="agent-speech-progress" role="status">
            {starting ? <Loader2 size={12} className="agent-speech-spin" aria-hidden="true" /> : null}
            <span title={missingLabel ? t("缺少本机音色：" + missingLabel, "No local voice: " + missingLabel) : undefined}>
              {status}{speech.state.segment && speech.state.total ? " · " + speech.state.segment + "/" + speech.state.total : ""}
            </span>
          </span>
        )}
        <button
          type="button"
          className="agent-speech-button"
          aria-label={label}
          title={label}
          onClick={() => playing ? speech.togglePause() : speech.read(message)}
          disabled={starting}
        >
          {playing ? paused ? <Play size={13} aria-hidden="true" /> : <Pause size={13} aria-hidden="true" />
            : <Volume2 size={14} aria-hidden="true" />}
        </button>
        {playing && (
          <button type="button" className="agent-speech-button" aria-label={stopLabel} title={stopLabel} onClick={speech.stop}>
            <Square size={11} aria-hidden="true" />
          </button>
        )}
      </span>
      {issue && (
        <div className="agent-speech-issue" role="status">
          <span className="agent-speech-issue-text">{issue === "voice_missing" && missingLabel ? t("缺少本机音色：" + missingLabel + "。未使用云端音色。", "Missing local voice: " + missingLabel + ". No cloud voice was used.") : t(...issues[issue])}</span>
          <span className="agent-speech-issue-actions">
            {(issue === "voice_missing" || issue === "voices_loading" || issue === "failed") && (
              <button
                type="button"
                className="agent-speech-issue-btn"
                onClick={() => speech.read(message)}
              >
                <RotateCcw size={10} aria-hidden="true" />
                <span>{t("重试", "Retry")}</span>
              </button>
            )}
            <button
              type="button"
              className="agent-speech-issue-dismiss"
              aria-label={t("关闭朗读提示", "Dismiss speech notice")}
              onClick={() => speech.dismissIssue()}
            >
              <X size={11} aria-hidden="true" />
            </button>
          </span>
        </div>
      )}
    </>
  );
}
