import type { ChatMessage } from "../services/agent-client";

export type SpeechPhase = "idle" | "starting" | "speaking" | "paused";
type SpeechLanguage = "zh-CN" | "en-US";
export type SpeechPlaybackOptions = { lang?: string; rate?: number; passages?: readonly { text: string; lang?: string }[] };
export type SpeechIssue = "unavailable" | "voice_missing" | "voices_loading" | "failed" | "empty" | "access_revoked";
export type SpeechSnapshot = {
  phase: SpeechPhase; key?: string; issue?: SpeechIssue;
  waitingForVoices?: boolean; segment?: number; total?: number;
  missingLanguages?: readonly string[];
};
export type SpeechEnvironment = {
  engine(): SpeechSynthesis | undefined;
  utterance(text: string): SpeechSynthesisUtterance;
};

/** Only successful final visible replies are eligible; role alone also includes errors. */
export function canReadReply(message: ChatMessage): boolean {
  return message.role === "assistant" && message.meta?.status === "ready" &&
    message.meta.completeness !== "empty" && message.meta.completeness !== "truncated" && !!speechText(message.content);
}

/** Keep visible prose, not fenced code, link destinations, markup or reasoning. */
function cleanSpeechText(content: string, multiline = false): string {
  const text = content.replace(/<(think|thinking|analysis)\b[^>]*>[\s\S]*?(?:<\/\1>|$)/gi, "")
    .replace(/(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:\1[^\n]*(?:\n|$)|$)/g, "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]+>/g, "")
    .replace(/^\s{0,3}(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)/gm, "")
    .replace(/[*_`~|]/g, "").replace(multiline ? /[^\S\n]+/g : /\s+/g, " ").trim();
  try { if (typeof JSON.parse(text) === "object") return ""; } catch { /* Prose is expected. */ }
  return text;
}

export function speechText(content: string): string {
  return cleanSpeechText(content);
}

export function speechChunks(content: string): Array<{ text: string; lang: SpeechLanguage }> {
  // Periods inside .NET, decimals, dotted identifiers, and common abbreviations
  // are not sentence boundaries. Keep nearby technical terms in their sentence's voice.
  const sentences = cleanSpeechText(content, true)
    .split(/\n{2,}|(?<=[。！？!?])\s*|(?<!\be\.g|\bi\.e|\betc|\bvs|\bMr|\bDr)(?<=\.)\s+/iu);
  return sentences.flatMap(sentence => {
    const text = sentence.replace(/\s+/g, " ").trim();
    if (!/[\p{L}\p{N}]/u.test(text)) return [];
    const lang: SpeechLanguage = /\p{Script=Han}/u.test(text) ? "zh-CN" : "en-US";
    const points = Array.from(text);
    const chunks: Array<{ text: string; lang: SpeechLanguage }> = [];
    while (points.length) {
      let length = Math.min(180, points.length);
      if (points.length > length) {
        let boundary = length;
        while (boundary > 80 && !/[\s，、；;,:：]/u.test(points[boundary - 1]!)) boundary--;
        if (boundary > 80) length = boundary;
      }
      const chunk = points.splice(0, length).join("").trim();
      if (chunk) chunks.push({ text: chunk, lang });
    }
    return chunks;
  });
}

const NOVELTY_VOICE_NAMES = /^(?:albert|bad news|bahh|bells|boing|bubbles|cellos|fred|good news|grandma|grandpa|jester|junior|kathy|organ|ralph|reed|rocko|sandy|shelley|superstar|trinoids|whisper|wobble|zarvox)\b/i;
const PREFERRED_ZH_VOICES = /(?:tingting|ting-ting|meijia|sinji|yating|lili|shanshan|xiaoxiao|yunxi|siri|enhanced|premium)/i;
const PREFERRED_EN_VOICES = /(?:samantha|daniel|karen|moira|tessa|alex|ava|allison|nicky|siri|enhanced|premium)/i;

function normalizeLang(lang: string): string {
  return lang.trim().replace(/_/g, "-").toLowerCase();
}

function pickLocalVoice(voices: readonly SpeechSynthesisVoice[], targetLang: string): SpeechSynthesisVoice | undefined {
  const wanted = normalizeLang(targetLang);
  const base = wanted.split("-")[0];
  const exact = voices.filter(voice => normalizeLang(voice.lang) === wanted);
  const family = exact.length ? exact : voices.filter(voice => normalizeLang(voice.lang).split("-")[0] === base);
  if (!family.length) return undefined;
  const preferredPattern = base === "zh" ? PREFERRED_ZH_VOICES : base === "en" ? PREFERRED_EN_VOICES : undefined;
  const rank = (voice: SpeechSynthesisVoice): number => {
    const name = voice.name ?? "";
    let score = 0;
    if (normalizeLang(voice.lang) === wanted) score += 20;
    if (voice.default) score += 12;
    if (preferredPattern?.test(name)) score += 16;
    if (NOVELTY_VOICE_NAMES.test(name)) score -= 30;
    return score;
  };
  return [...family].sort((a, b) => rank(b) - rank(a))[0];
}

/** Memory-only, single queue per window. Restoring chat never restores permission to speak. */
export class LocalSpeech {
  private state: SpeechSnapshot = { phase: "idle" };
  private listeners = new Set<() => void>();
  private generation = 0;
  private current?: SpeechSynthesisUtterance;
  private startupTimer?: ReturnType<typeof setTimeout>;
  private voiceWaitCleanup?: () => void;
  private advanceAfterResume?: () => void;
  constructor(private readonly environment: SpeechEnvironment) {}
  snapshot = (): SpeechSnapshot => this.state;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private publish(state: SpeechSnapshot) { this.state = state; for (const listener of this.listeners) listener(); }
  private clearVoiceWait() {
    const cleanup = this.voiceWaitCleanup;
    this.voiceWaitCleanup = undefined;
    cleanup?.();
  }
  /** Passive read-only query to nudge Chromium/WebKit to populate OS voices before click. */
  warmVoices = (): void => {
    try { this.environment.engine()?.getVoices(); } catch { /* Read-only warm-up best effort. */ }
  };
  dismissIssue = (scope?: string): void => {
    if (this.state.phase !== "idle" || !this.state.issue) return;
    if (scope && !this.state.key?.startsWith(`${scope}\0`)) return;
    this.publish({ phase: "idle" });
  };
  stop = (scope?: string): void => {
    if (scope && !this.state.key?.startsWith(`${scope}\0`)) return;
    this.generation++;
    clearTimeout(this.startupTimer);
    this.clearVoiceWait();
    this.current = undefined;
    this.advanceAfterResume = undefined;
    if (this.state.phase !== "idle" && !this.state.waitingForVoices) {
      const engine = this.environment.engine();
      engine?.cancel();
      // Some implementations keep the global paused flag even after cancel.
      if (engine?.paused) engine.resume();
    }
    this.publish({ phase: "idle" });
  };
  togglePause = (scope: string): void => {
    const state = this.state;
    if (!state.key?.startsWith(`${scope}\0`) || (state.phase !== "speaking" && state.phase !== "paused")) return;
    const engine = this.environment.engine();
    if (!engine || typeof engine.pause !== "function" || typeof engine.resume !== "function") return;
    try {
      if (state.phase === "speaking") {
        this.publish({ ...state, phase: "paused" });
        engine.pause();
      } else {
        const advance = this.advanceAfterResume;
        this.advanceAfterResume = undefined;
        this.publish({ ...state, phase: "speaking" });
        engine.resume();
        advance?.();
      }
    } catch {
      this.stop();
      this.publish({ phase: "idle", key: state.key, issue: "failed" });
    }
  };
  read = (scope: string, message: ChatMessage): void => {
    if (!canReadReply(message)) return;
    this.readText(scope, message.id, message.content);
  };
  /** Explicit prose reading is also used by selected learning passages/questions.
   * A material grant is checked afresh before each chunk, never persisted. */
  readText = (scope: string, id: string, content: string, authorize?: () => Promise<boolean>, options?: SpeechPlaybackOptions): void => {
    const key = `${scope}\0${id}`;
    if (this.state.key === key && this.state.phase !== "idle") { this.stop(); return; }
    this.stop();
    const engine = this.environment.engine();
    if (!engine) { this.publish({ phase: "idle", key, issue: "unavailable" }); return; }
    const chunks = (options?.passages ?? [{ text: content, lang: options?.lang }]).flatMap(part =>
      speechChunks(part.text).map(chunk => ({ ...chunk, lang: part.lang?.trim() || chunk.lang })));
    const rate = options?.rate && Number.isFinite(options.rate) ? Math.max(0.5, Math.min(2, options.rate)) : 1;
    if (!chunks.length) { this.publish({ phase: "idle", key, issue: "empty" }); return; }
    const generation = this.generation;
    const readVoices = (): SpeechSynthesisVoice[] | null => {
      try { return engine.getVoices(); } catch { return null; }
    };
    const plan = (voices: SpeechSynthesisVoice[]) => {
      const local = voices.filter(voice => voice.localService === true);
      return chunks.map(chunk => ({ ...chunk, voice: pickLocalVoice(local, chunk.lang) }));
    };
    const startWithVoices = (voices: SpeechSynthesisVoice[]) => {
      if (generation !== this.generation) return;
      const candidates = plan(voices);
      const missingLanguages = [...new Set(candidates.filter(chunk => !chunk.voice).map(chunk => chunk.lang))];
      const planned = candidates.filter(chunk => chunk.voice);
      if (!planned.length) {
        this.publish({ phase: "idle", key, issue: voices.length ? "voice_missing" : "voices_loading", missingLanguages });
        return;
      }
      const progress = { key, total: planned.length, missingLanguages };
      const failed = () => {
        if (generation !== this.generation) return;
        this.stop(); this.publish({ phase: "idle", key, issue: "failed" });
      };
      const next = (index: number, authorized = false) => {
        if (generation !== this.generation) return;
        clearTimeout(this.startupTimer);
        const chunk = planned[index];
        if (!chunk) {
          this.current = undefined;
          this.publish(missingLanguages.length ? { phase: "idle", key, issue: "voice_missing", missingLanguages } : { phase: "idle" });
          return;
        }
        const segment = { ...progress, segment: index + 1 };
        if (authorize && !authorized) {
          this.publish({ phase: "starting", ...segment });
          this.startupTimer = setTimeout(failed, 10_000);
          void authorize().then(allowed => {
            if (generation !== this.generation) return;
            if (allowed) next(index, true);
            else { this.stop(); this.publish({ phase: "idle", key, issue: "access_revoked" }); }
          }, () => { if (generation === this.generation) { this.stop(); this.publish({ phase: "idle", key, issue: "access_revoked" }); } });
          return;
        }
        try {
          const utterance = this.environment.utterance(chunk.text);
          utterance.voice = chunk.voice!; utterance.lang = chunk.voice!.lang; utterance.rate = rate;
          utterance.onstart = () => {
            if (generation !== this.generation || this.current !== utterance) return;
            clearTimeout(this.startupTimer);
            if (this.state.phase !== "paused") this.publish({ phase: "speaking", ...segment });
          };
          utterance.onend = () => {
            if (generation !== this.generation || this.current !== utterance) return;
            this.current = undefined;
            if (this.state.phase === "paused") this.advanceAfterResume = () => next(index + 1);
            else next(index + 1);
          };
          utterance.onerror = () => { if (this.current === utterance) failed(); };
          this.current = utterance; this.publish({ phase: "starting", ...segment });
          this.startupTimer = setTimeout(failed, 10_000);
          engine.speak(utterance);
        } catch { failed(); }
      };
      next(0);
    };

    const initial = readVoices();
    if (initial === null) { this.publish({ phase: "idle", key, issue: "unavailable" }); return; }
    // Some browsers deliver an empty or incomplete first voiceschanged event.
    // Keep listening and poll within one bounded explicit play attempt.
    if (plan(initial).every(chunk => chunk.voice) || typeof engine.addEventListener !== "function") {
      startWithVoices(initial);
      return;
    }
    this.publish({ phase: "starting", key, waitingForVoices: true });
    let poll: ReturnType<typeof setTimeout> | undefined;
    const check = (deadline = false) => {
      if (generation !== this.generation) return;
      const voices = readVoices();
      if (voices !== null && !deadline && !plan(voices).every(chunk => chunk.voice)) return;
      this.clearVoiceWait();
      if (voices === null) this.publish({ phase: "idle", key, issue: "unavailable" });
      else startWithVoices(voices);
    };
    const onVoicesChanged = () => check();
    const schedule = () => {
      poll = setTimeout(() => {
        check();
        if (this.state.waitingForVoices && generation === this.generation) schedule();
      }, 200);
    };
    const deadline = setTimeout(() => check(true), 3000);
    this.voiceWaitCleanup = () => {
      clearTimeout(deadline);
      clearTimeout(poll);
      engine.removeEventListener?.("voiceschanged", onVoicesChanged);
    };
    engine.addEventListener("voiceschanged", onVoicesChanged);
    schedule();
  };
}
