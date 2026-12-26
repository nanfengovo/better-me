import { useCallback, useId, useLayoutEffect, useRef, useState } from "react";
import { Mic, Play, Square, Trash2, Volume2, X } from "lucide-react";
import { useUiPreferences } from "../lib/ui-preferences";
import { suspendAutoSpeechForRecording, useAgentSpeech } from "./AgentSpeechControl";
import "./spoken-rehearsal.css";

type Props = { text: string; lang: string; onRecorded?: (seconds: number) => void };
type Clip = { url: string; seconds: number };
type Phase = "idle" | "opening" | "recording" | "finishing";
type Issue = "unavailable" | "permission" | "capture" | "playback" | "interrupted";
const limit = 120;
const activeRehearsals = new WeakMap<Window, () => void>();

function clock(seconds: number) {
  return [Math.floor(seconds / 60), seconds % 60].map(n => String(n).padStart(2, "0")).join(":");
}

/** One explicit, bounded take. Only finish() accepts a result. An old browser permission
 * prompt can resolve after cancellation, in which case its tracks must be closed. */
class Take {
  private readonly resumeAutoSpeech = suspendAutoSpeechForRecording();
  private closed = false;
  private permitPending = false;
  private stream?: MediaStream;
  private recorder?: MediaRecorder;
  private started = 0;
  private seconds?: number;
  private timer?: ReturnType<typeof setTimeout>;
  private tick?: ReturnType<typeof setInterval>;

  constructor(
    private update: (phase: Phase, seconds?: number) => void,
    private fail: (issue: Issue) => void,
    private ready: (clip: Clip) => void,
  ) {}

  private releaseMic() {
    this.stream?.getTracks().forEach(track => { track.onended = null; track.stop(); });
    this.stream = undefined;
    if (this.permitPending) {
      this.permitPending = false;
      window.desktopApi?.disarmInventoryMicrophone?.();
    }
  }

  cancel(issue?: Issue) {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.timer);
    clearInterval(this.tick);
    this.releaseMic();
    this.resumeAutoSpeech();
    if (this.recorder) {
      this.recorder.ondataavailable = this.recorder.onstop = this.recorder.onerror = null;
      if (this.recorder.state !== "inactive") {
        try { this.recorder.stop(); } catch { /* The tracks are already stopped. */ }
      }
    }
    if (issue) this.fail(issue);
  }

  async start() {
    if (!window.isSecureContext || window.top !== window || !navigator.mediaDevices?.getUserMedia ||
        !window.MediaRecorder || !window.URL?.createObjectURL || !window.URL.revokeObjectURL) return this.cancel("unavailable");
    this.update("opening");
    this.timer = setTimeout(() => this.cancel("permission"), 15_000);
    try {
      if (window.__BETTER_ME_DESKTOP__) {
        this.permitPending = true;
        const allowed = await window.desktopApi?.armInventoryMicrophone?.();
        if (this.closed) return;
        if (!allowed) return this.cancel("permission");
      }
      const stream = await navigator.mediaDevices.getUserMedia({ video: false, audio: true });
      if (this.closed) { stream.getTracks().forEach(track => track.stop()); return; }
      this.stream = stream;
      clearTimeout(this.timer);
      const mic = stream.getAudioTracks()[0];
      if (!mic || mic.readyState === "ended" || stream.getVideoTracks().length) return this.cancel("capture");
      mic.onended = () => this.cancel("capture");
      const recorder = this.recorder = new window.MediaRecorder(stream);
      const data: Blob[] = [];
      recorder.onerror = () => this.cancel("capture");
      recorder.ondataavailable = event => { if (event.data.size > 0) data.push(event.data); };
      recorder.onstop = () => {
        if (this.closed) return;
        if (!this.seconds || !data.length) return this.cancel("capture");
        let url: string;
        try { url = window.URL.createObjectURL(new Blob(data, { type: data[0]?.type || recorder.mimeType })); }
        catch { return this.cancel("capture"); }
        this.cancel();
        this.ready({ seconds: this.seconds, url });
      };
      recorder.start();
      this.started = performance.now();
      this.update("recording", 0);
      this.tick = setInterval(() => this.update("recording", Math.min(limit, Math.floor((performance.now() - this.started) / 1000))), 1000);
      this.timer = setTimeout(() => this.finish(), limit * 1000);
    } catch { this.cancel(this.stream ? "capture" : "permission"); }
  }

  finish() {
    if (this.closed || !this.recorder || this.seconds !== undefined) return;
    this.seconds = Math.min(limit, Math.round((performance.now() - this.started) / 1000));
    clearInterval(this.tick);
    clearTimeout(this.timer);
    this.update("finishing");
    this.timer = setTimeout(() => this.cancel("capture"), 5000);
    try { this.recorder.stop(); } catch { this.cancel("capture"); }
    this.releaseMic();
  }
}

export function SpokenRehearsal(props: Props) {
  return <RehearsalSession key={props.lang + "\0" + props.text} {...props} />;
}

function RehearsalSession({ text, lang, onRecorded }: Props) {
  const { t } = useUiPreferences();
  const scope = "rehearsal-" + useId();
  const { state, readText, stop, interruptForAudio } = useAgentSpeech(scope, true);
  const selected = state.key === scope + "\0sample";
  const speaking = selected && state.phase !== "idle";
  const [rate, setRate] = useState(1);
  const [phase, setPhase] = useState<Phase>("idle");
  const [elapsed, setElapsed] = useState(0);
  const [issue, setIssue] = useState<Issue>();
  const [clip, setClip] = useState<Clip>();
  const [playing, setPlaying] = useState(false);
  const take = useRef<Take | null>(null);
  const player = useRef<HTMLAudioElement | null>(null);
  const url = useRef<string | null>(null);
  const releaseClip = useCallback(() => {
    if (url.current) window.URL.revokeObjectURL(url.current);
    url.current = null;
  }, []);
  const interrupt = useCallback(() => {
    if (take.current) {
      take.current.cancel();
      take.current = null;
      setIssue("interrupted");
      setPhase("idle");
    }
    if (player.current) {
      player.current.pause();
      player.current = null;
      setPlaying(false);
    }
    stop();
  }, [stop]);

  useLayoutEffect(() => {
    const hide = () => { if (document.visibilityState === "hidden") interrupt(); };
    const blur = () => { if (phase !== "opening") interrupt(); }; // OS permission sheets can take focus.
    window.addEventListener("pagehide", interrupt);
    window.addEventListener("blur", blur);
    document.addEventListener("visibilitychange", hide);
    return () => {
      window.removeEventListener("pagehide", interrupt);
      window.removeEventListener("blur", blur);
      document.removeEventListener("visibilitychange", hide);
    };
  }, [interrupt, phase]);
  useLayoutEffect(() => () => {
    if (activeRehearsals.get(window) === interrupt) activeRehearsals.delete(window);
    interrupt();
    releaseClip();
  }, [interrupt, releaseClip]);
  useLayoutEffect(() => {
    if (state.phase !== "idle" && !selected) interrupt();
  }, [interrupt, selected, state.phase]);

  function activate() {
    if (document.visibilityState === "hidden") return false;
    activeRehearsals.get(window)?.();
    activeRehearsals.set(window, interrupt);
    interruptForAudio();
    setIssue(undefined);
    return true;
  }
  function record() {
    if (!activate()) return;
    const next = new Take(
      (p, seconds) => { setPhase(p); if (seconds !== undefined) setElapsed(seconds); },
      error => { take.current = null; setPhase("idle"); setIssue(error); },
      result => {
        take.current = null;
        releaseClip();
        url.current = result.url;
        setClip(result);
        setPhase("idle");
        onRecorded?.(result.seconds);
      },
    );
    take.current = next;
    void next.start();
  }
  function replay() {
    if (playing) return interrupt();
    if (!clip || !activate()) return;
    try {
      const audio = player.current = new window.Audio(clip.url);
      const done = (error: boolean) => {
        if (player.current !== audio) return;
        player.current = null;
        setPlaying(false);
        if (error) setIssue("playback");
      };
      audio.onended = () => done(false);
      audio.onerror = () => done(true);
      setPlaying(true);
      void audio.play().catch(() => done(true));
    } catch { interrupt(); setIssue("playback"); }
  }
  const errors: Record<Issue, string> = {
    unavailable: t("这里无法录音。请在桌面端或安全页面练习。", "Recording needs the desktop app or a secure browser tab."),
    permission: t("未能打开麦克风，请检查系统和浏览器权限后重试。", "Check microphone permissions in your system and browser and try again."),
    capture: t("录音过短或中断，请检查麦克风后重试。", "Recording was too short or interrupted. Check the microphone and retry."),
    playback: t("无法回听，请重试或重录。", "Playback failed. Try again or record a new take."),
    interrupted: t("录音已中断，本次未保留。", "Recording interrupted. This take was discarded."),
  };
  const message = issue ? errors[issue] : selected && state.issue
    ? (state.issue === "voice_missing" || state.issue === "voices_loading"
      ? t("本机缺少可用音色，仍可录音回听。", "No local voice available. You can still record and listen back.")
      : t("本机朗读不可用，仍可录音回听。", "Local speech unavailable. You can still record and listen back."))
    : null;
  const busy = phase !== "idle";
  const cancel = () => { interrupt(); setIssue(undefined); };
  return (
    <div className="spoken-rehearsal" role="group" aria-label={t("跟读练习", "Speaking practice")}>
      <div className="spoken-rehearsal-tools">
        <div className="spoken-rehearsal-demo">
          <button type="button" disabled={busy || !text.trim()} onClick={() => {
            if (speaking) stop();
            else if (activate()) readText("sample", text, undefined, { lang, rate });
          }}>
            {speaking ? <Square size={14} /> : <Volume2 size={16} />}
            {speaking ? t("停止示范", "Stop demo") : t("听示范", "Listen")}
          </button>
          <select value={rate} aria-label={t("示范语速", "Demo speed")} onChange={e => setRate(Number(e.target.value))}
            disabled={busy || speaking}>
            {[0.65, 0.8, 1, 1.2].map(speed => <option key={speed} value={speed}>{speed}×</option>)}
          </select>
        </div>
        {phase === "recording" ? <>
          <button type="button" className="is-recording" onClick={() => take.current?.finish()}>
            <Square size={12} fill="currentColor" />{t("结束录音", "Finish")} <span>{clock(elapsed)}</span>
          </button>
          <button type="button" aria-label={t("取消录音", "Cancel recording")} onClick={cancel}><X size={15} /></button>
        </> : busy ? <button type="button" onClick={cancel}><X size={15} />{t("取消", "Cancel")}</button>
          : <button type="button" className="is-primary" onClick={record}>
            <Mic size={15} />{clip ? t("重录", "Retake") : t("开始录音", "Record")}
          </button>}
        {clip && !busy && <div className="spoken-rehearsal-clip">
          <button type="button" onClick={replay}>
            {playing ? <Square size={13} /> : <Play size={14} />}
            {playing ? t("停止回听", "Stop") : t("回听", "Replay")} <span>{clock(clip.seconds)}</span>
          </button>
          <button type="button" aria-label={t("删除录音", "Delete recording")}
            onClick={() => { cancel(); releaseClip(); setClip(undefined); }}><Trash2 size={14} /></button>
        </div>}
      </div>
      <div role="status" className={message ? "has-issue" : ""}>
        {message ?? (phase === "opening" ? t("等待麦克风授权…", "Waiting for microphone access…")
          : phase === "finishing" ? t("正在整理录音…", "Preparing playback…")
          : speaking && state.waitingForVoices ? t("正在加载本机音色…", "Loading local voices…")
          : clip && !busy ? t("仅本机临时回听。对比示范，留意停顿和重音。", "Temporary local replay. Compare pauses and stress with the demo.")
          : t("最长 2 分钟，录音只在本机临时保留。", "Up to 2 minutes. Audio stays temporarily on this device."))}
      </div>
    </div>
  );
}
