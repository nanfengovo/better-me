import type { ChatMessage } from "../services/agent-client";

export type SpeechPhase = "idle" | "starting" | "speaking";
export type SpeechIssue = "unavailable" | "voice_missing" | "failed" | "empty" | "access_revoked";
export type SpeechSnapshot = { phase: SpeechPhase; key?: string; issue?: SpeechIssue };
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
export function speechText(content: string): string {
  const text = content.replace(/<(think|thinking|analysis)\b[^>]*>[\s\S]*?(?:<\/\1>|$)/gi, "")
    .replace(/(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:\1[^\n]*(?:\n|$)|$)/g, "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]+>/g, "")
    .replace(/^\s{0,3}(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)/gm, "")
    .replace(/[*_`~|]/g, "").replace(/\s+/g, " ").trim();
  try { if (typeof JSON.parse(text) === "object") return ""; } catch { /* Prose is expected. */ }
  return text;
}

export function speechChunks(content: string): Array<{ text: string; lang: "zh-CN" | "en-US" }> {
  const sentences = speechText(content).match(/[^。！？.!?\n]+[。！？.!?]?/gu) ?? [];
  return sentences.flatMap(sentence => {
    const points = Array.from(sentence.trim()), chunks = [];
    while (points.length) {
      const text = points.splice(0, 180).join("").trim();
      if (text) chunks.push({ text, lang: /\p{Script=Han}/u.test(text) ? "zh-CN" as const : "en-US" as const });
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

function pickLocalVoice(voices: readonly SpeechSynthesisVoice[], targetLang: "zh-CN" | "en-US"): SpeechSynthesisVoice | undefined {
  const wanted = normalizeLang(targetLang);
  const base = wanted.slice(0, 2);
  const exact = voices.filter(voice => normalizeLang(voice.lang) === wanted);
  const family = exact.length ? exact : voices.filter(voice => normalizeLang(voice.lang).split("-")[0] === base);
  if (!family.length) return undefined;
  const preferredPattern = base === "zh" ? PREFERRED_ZH_VOICES : PREFERRED_EN_VOICES;
  const rank = (voice: SpeechSynthesisVoice): number => {
    const name = voice.name ?? "";
    let score = 0;
    if (normalizeLang(voice.lang) === wanted) score += 20;
    if (voice.default) score += 12;
    if (preferredPattern.test(name)) score += 16;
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
    if (this.state.phase !== "idle") this.environment.engine()?.cancel();
    this.publish({ phase: "idle" });
  };
  read = (scope: string, message: ChatMessage): void => {
    if (!canReadReply(message)) return;
    this.readText(scope, message.id, message.content);
  };
  /** Explicit prose reading is also used by selected learning passages/questions.
   * A material grant is checked afresh before each chunk, never persisted. */
  readText = (scope: string, id: string, content: string, authorize?: () => Promise<boolean>): void => {
    const key = `${scope}\0${id}`;
    if (this.state.key === key && this.state.phase !== "idle") { this.stop(); return; }
    this.stop();
    const engine = this.environment.engine();
    if (!engine) { this.publish({ phase: "idle", key, issue: "unavailable" }); return; }
    const chunks = speechChunks(content);
    if (!chunks.length) { this.publish({ phase: "idle", key, issue: "empty" }); return; }
    const generation = this.generation;
    const readLocalVoices = (): SpeechSynthesisVoice[] | null => {
      try { return engine.getVoices().filter(voice => voice.localService === true); }
      catch { return null; }
    };
    const startWithVoices = (voices: SpeechSynthesisVoice[]) => {
      if (generation !== this.generation) return;
      const planned = chunks.map(chunk => ({ ...chunk, voice: pickLocalVoice(voices, chunk.lang) }));
      if (planned.some(chunk => !chunk.voice)) {
        this.publish({ phase: "idle", key, issue: "voice_missing" }); return;
      }
      const failed = () => {
        if (generation !== this.generation) return;
        this.stop(); this.publish({ phase: "idle", key, issue: "failed" });
      };
      const next = (index: number, authorized = false) => {
        if (generation !== this.generation) return;
        clearTimeout(this.startupTimer);
        const chunk = planned[index];
        if (!chunk) { this.current = undefined; this.publish({ phase: "idle" }); return; }
        if (authorize && !authorized) {
          this.publish({ phase: "starting", key });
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
          utterance.voice = chunk.voice!; utterance.lang = chunk.voice!.lang; utterance.rate = 1;
          utterance.onstart = () => {
            if (generation !== this.generation) return;
            clearTimeout(this.startupTimer); this.publish({ phase: "speaking", key });
          };
          utterance.onend = () => { if (this.current === utterance) next(index + 1); };
          utterance.onerror = failed;
          this.current = utterance; this.publish({ phase: "starting", key });
          this.startupTimer = setTimeout(failed, 10_000);
          engine.speak(utterance);
        } catch { failed(); }
      };
      next(0);
    };

    const initialVoices = readLocalVoices();
    if (initialVoices === null) { this.publish({ phase: "idle", key, issue: "unavailable" }); return; }
    let allVoicesCount: number;
    try { allVoicesCount = engine.getVoices().length; } catch { allVoicesCount = initialVoices.length; }
    // Real Chromium/WebKit engines populate getVoices() asynchronously after the first call.
    // Wait briefly for voiceschanged only when the browser returned zero voices total and supports events.
    if (allVoicesCount === 0 && typeof engine.addEventListener === "function") {
      this.publish({ phase: "starting", key });
      const onVoicesChanged = () => {
        if (generation !== this.generation) return;
        this.clearVoiceWait();
        const loaded = readLocalVoices();
        if (loaded === null) { this.publish({ phase: "idle", key, issue: "unavailable" }); return; }
        startWithVoices(loaded);
      };
      const waitTimer = setTimeout(onVoicesChanged, 750);
      engine.addEventListener("voiceschanged", onVoicesChanged, { once: true });
      this.voiceWaitCleanup = () => {
        clearTimeout(waitTimer);
        engine.removeEventListener?.("voiceschanged", onVoicesChanged);
      };
      return;
    }
    startWithVoices(initialVoices);
  };
}
