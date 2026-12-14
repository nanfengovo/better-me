import { useEffect, useMemo, useRef, useState } from "react";
import { captureIdentityLease } from "../../lib/identity";
import { publicAssetUrl } from "../../lib/public-assets";
import type { UiTranslator } from "../../lib/ui-preferences";
import { listCoveModels, runCoveSession, type CoveModel, type CoveTurn } from "./cove-session";
import type { CoveActor, CoveLink } from "./cove-model";
import "./cove-room.css";

type Turn = CoveTurn & { time: string };
type Props = { owner: string; t: UiTranslator; close: () => void };
type State = "setup" | "running" | "stopped" | "failed" | "done";

function phaseLabel(phase: Turn["phase"], t: UiTranslator) {
  return phase === "proposal" ? t("提案", "Proposal") : phase === "review" ? t("评审", "Review") : t("汇总", "Synthesis");
}

// Only role numbers, run phases and local timestamps cross the boundary.
// The topic, model IDs and actual responses stay in the parent.
function roomSnapshot(names: string[], turns: Turn[], state: State, t: UiTranslator) {
  const links: CoveLink[] = [];
  const actors: CoveActor[] = names.map(name => ({
    name, status: "waiting", events: [{ time: "·", title: t("等待发言", "Waiting") }],
  }));
  for (const turn of turns) {
    const { actor, from, phase, time } = turn;
    const seat = actors[actor]!;
    const label = phaseLabel(phase, t);
    seat.status = turn.state === "completed" ? "done" : turn.state === "failed" ? "error" : "working";
    const action = seat.status === "working" ? t("生成中", "Generating") : seat.status === "error" ? t("失败", "Failed") : t("已完成", "Complete");
    seat.events.push({ time, title: label + " · " + action });
    if (turn.state === "completed" && from != null && from !== actor) {
      const kind = phase === "synthesis" ? "reply" : from === 0 ? "handoff" : "message";
      const title = kind === "reply" ? t("反馈交回汇总", "Return for synthesis")
        : kind === "handoff" ? t("提案交接评审", "Submit for review") : t("传递评审意见", "Forward review");
      links.push({ id: "round-" + links.length, from, to: actor, kind, title, time });
    }
  }
  const active = turns.at(-1)?.actor ?? 0;
  if (state !== "running" && actors[active]?.status === "working") {
    actors[active]!.status = state === "failed" ? "error" : "waiting";
    actors[active]!.events.push({ time: "·", title: state === "failed" ? t("失败", "Failed") : t("已停止", "Stopped") });
  }
  return { type: "cove:snapshot", room: true, actors, active, links };
}

export function CoveRoundtable({ t, owner, close }: Props) {
  const [models, setModels] = useState<CoveModel[]>();
  const [selection, setSelection] = useState<string[]>([]);
  const [topic, setTopic] = useState("");
  const [turns, setTurns] = useState<Turn[]>([]);
  const [state, setState] = useState<State>("setup");
  const [retry, setRetry] = useState(0);
  const [offline, setOffline] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const language = t("zh", "en") as "zh" | "en";
  const names = useMemo(() => selection.map((_, i) => "Agent " + (i + 1)), [selection]);
  const snapshot = useMemo(() => roomSnapshot(names, turns, state, t), [names, turns, state, t]);

  const log = useRef<HTMLDivElement>(null);
  useEffect(() => { if (log.current) log.current.scrollTop = 0; }, [turns]);
  const exit = useRef(close);
  exit.current = close;
  useEffect(() => {
    const lease = captureIdentityLease();
    const load = new AbortController();
    const dispose = () => { controller.current?.abort(); load.abort(); };
    const reset = () => { dispose(); exit.current(); };
    if (lease.ownerId !== owner || lease.signal.aborted) { reset(); return; }
    lease.signal.addEventListener("abort", reset, { once: true });
    void listCoveModels(load.signal).then(list => {
      if (load.signal.aborted) return;
      setModels(list);
      const first = list.find(m => !m.name.includes("eval")) ?? list[0];
      if (first) setSelection([first.name, first.name, first.name]);
    }).catch(() => { if (!load.signal.aborted) setModels([]); });
    return () => { dispose(); lease.signal.removeEventListener("abort", reset); };
  }, [owner, retry]);

  useEffect(() => {
    const origin = location.origin;
    const child = frame.current?.contentWindow;
    if (!child || origin === "null") return;
    const send = () => child.postMessage(snapshot, origin);
    function receive(e: MessageEvent) {
      if (e.source !== child || e.origin !== origin) return;
      if (e.data?.type === "cove:ready") send();
      if (e.data?.type === "cove:error") setOffline(true);
    }
    window.addEventListener("message", receive);
    send();
    return () => window.removeEventListener("message", receive);
  }, [snapshot, language]);

  function start() {
    const seats = selection.map(name => models?.find(m => m.name === name)).filter((m): m is CoveModel => !!m);
    if (!topic.trim() || seats.length !== selection.length || seats.length < 2 || controller.current || captureIdentityLease().ownerId !== owner) return;
    const run = new AbortController();
    controller.current = run;
    setTurns([]);
    setState("running");
    void runCoveSession({ topic: topic.trim(), models: seats, language, signal: run.signal, onEvent: event => {
      const time = new Date().toLocaleTimeString(language, { hour12: false });
      if (!run.signal.aborted) setTurns(old => [...old, { ...event, time }]);
    } }).then(() => {
      if (!run.signal.aborted) setState("done");
    }).catch(() => {
      if (!run.signal.aborted) setState("failed");
    }).finally(() => { if (controller.current === run) controller.current = null; });
  }
  const setup = state === "setup";
  const current = turns.at(-1);
  return <>
    <div className="ai-cove-group">
      <button type="button" onClick={close}>{t("‹ 返回任务", "‹ Back to task")}</button>
      <b>{t("本地圆桌", "Local roundtable")}</b>
      <span role="status">{state === "failed" ? t("本轮失败，请检查本地模型", "Turn failed. Check the model.")
        : state === "stopped" ? t("已停止", "Stopped") : state === "done" ? t("讨论完成", "Complete")
        : current ? names[current.actor] + " · " + phaseLabel(current.phase, t) : t("仅本次会话 · 离开即清除", "Temporary · cleared on exit")}</span>
      {state === "running" ? <button type="button" onClick={() => {
        controller.current?.abort(); controller.current = null; setState("stopped");
      }}>{t("停止", "Stop")}</button> : !setup && <button type="button" onClick={() => {
        setTurns([]); setState("setup");
      }}>{t("新一轮", "New round")}</button>}
    </div>
    {selection.length > 0 && !offline && <iframe className="ai-cove-frame" ref={frame} referrerPolicy="no-referrer"
      src={publicAssetUrl("agent-cove/index.html") + (language === "en" ? "?lang=en" : "")} title={t("圆桌讨论", "Roundtable")}/>}
    <div className="ai-room" ref={log}>
      {offline && <p>{t("3D 不可用，仍可查看发言。", "3D unavailable. Messages remain available.")}</p>}
      {!models ? t("正在读取本机模型…", "Checking local models…") : !models.length ?
        <p>{t("没有可用的本地模型，请检查 Ollama。", "No local model. Check Ollama.")}
          <button type="button" onClick={() => { setModels(undefined); setRetry(n => n + 1); }}>{t("重试", "Retry")}</button></p>
        : setup ? <>
          <div className="ai-room-seats">
            {selection.map((name, i) => <label key={i}>{names[i]}
              <select value={name} onChange={e => setSelection(selection.map((n, j) => i === j ? e.target.value : n))}>
                {models.map(m => <option key={m.name} value={m.name}>{m.name}</option>)}
              </select>
            </label>)}
            <button type="button" disabled={selection.length <= 2} aria-label={t("减少席位", "Remove seat")} onClick={() => setSelection(selection.slice(0,-1))}>−</button>
            <button type="button" disabled={selection.length >= 6} aria-label={t("增加席位", "Add seat")} onClick={() => setSelection([...selection, selection[0]!])}>＋</button>
          </div>
          <div className="ai-room-start">
            <textarea value={topic} maxLength={600} rows={2} aria-label={t("讨论主题", "Topic")} placeholder={t("输入独立议题，不会自动带入当前任务", "Enter a topic. Task data is excluded.")}
              onChange={e => setTopic(e.target.value)}/>
            <button type="button" className="ai-primary" disabled={!topic.trim()} onClick={start}>{t("开始讨论", "Start")}</button>
          </div>
          <small>{t("首席提案 → 逐席评审 → 首席汇总。可共用本地模型，仅发送议题和本轮发言。","Proposal → reviews → synthesis. Seats may share a local model. Only the topic and this round’s messages are sent.")}</small>
        </> : <>
          <b>{topic}</b>
          {turns.filter(e => e.state === "completed").reverse().map((event, i) =>
            <article key={event.time + i}><b>{names[event.actor]} · {phaseLabel(event.phase,t)}</b>{" · "}{selection[event.actor]} · {event.time}
              <p>{event.text?.split(/(\*\*[^*]+\*\*)/g).map((part, j) => j % 2 ? <strong key={j}>{part.slice(2,-2)}</strong> : part)}</p></article>)}
        </>}
    </div>
  </>;
}
