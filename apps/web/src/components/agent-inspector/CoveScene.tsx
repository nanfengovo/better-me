import { useEffect, useRef, useState } from "react";
import { publicAssetUrl } from "../../lib/public-assets";
import type { UiTranslator } from "../../lib/ui-preferences";
import type { CoveActor, CoveLink } from "./cove-model";
import "./cove-room.css";

export type CoveSnapshot = {
  type: "cove:snapshot";
  room?: boolean;
  actors: CoveActor[];
  active: number;
  links: CoveLink[];
};
type Props = { snapshot: CoveSnapshot; title: string; t: UiTranslator; active?: boolean; lazy?: boolean };
type Status = "loading" | "ready" | "failed" | "flat";
export const COVE_FIRST_FRAME_TIMEOUT_MS = 7000;

export function CoveScene(props: Props) {
  const language = props.t("zh", "en");
  return <SceneFrame {...props} language={language} key={language}/>;
}

function SceneFrame({ snapshot, title, t, active = true, lazy, language }: Props & { language: string }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const lastVisible = useRef<boolean | undefined>(undefined);
  const [status, setStatus] = useState<Status>("loading");
  const [attempt, setAttempt] = useState(0);
  const enabled = status === "loading" || status === "ready";
  const enabledActors = snapshot.actors.length > 0;
  const current = useRef(snapshot);
  current.current = snapshot;

  useEffect(() => {
    const child = frame.current?.contentWindow;
    const origin = window.location.origin;
    if (!child || origin === "null") return;
    if (lastVisible.current === undefined) {
      lastVisible.current = active && !document.hidden;
      if (!lastVisible.current) child.postMessage({ type: "cove:visibility", visible: false }, origin);
    }
    function visibility() {
      const visible = active && !document.hidden;
      if (visible !== lastVisible.current) child?.postMessage({ type: "cove:visibility", visible }, origin);
      lastVisible.current = visible;
    }
    visibility();
    function receive(event: MessageEvent) {
      if (event.source !== child || event.origin !== origin) return;
      if (event.data?.type === "cove:ready") {
        child?.postMessage(current.current, origin);
        if (!lastVisible.current) child?.postMessage({ type: "cove:visibility", visible: false }, origin);
      } else if (event.data?.type === "cove:presented") {
        setStatus(status => status === "loading" ? "ready" : status);
      } else if (event.data?.type === "cove:error") {
        setStatus("failed");
      }
    }
    window.addEventListener("message", receive);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      window.removeEventListener("message", receive);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [enabled, enabledActors, active, attempt]);

  useEffect(() => {
    const origin = window.location.origin;
    if (origin !== "null") frame.current?.contentWindow?.postMessage(snapshot, origin);
  }, [snapshot, attempt, enabled]);

  useEffect(() => {
    if (!active || !enabledActors || status !== "loading") return;
    let timer: number | undefined;
    function schedule() {
      window.clearTimeout(timer);
      if (!document.hidden) timer = window.setTimeout(() => setStatus(status => status === "loading" ? "failed" : status), COVE_FIRST_FRAME_TIMEOUT_MS);
    }
    schedule();
    document.addEventListener("visibilitychange", schedule);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", schedule);
    };
  }, [status, active, enabledActors, attempt]);

  const retry = () => {
    lastVisible.current = undefined;
    setAttempt(x => x + 1);
    setStatus("loading");
  };
  return <div className="ai-cove-scene" data-cove-scene={status}>
    {enabled && enabledActors && <iframe className="ai-cove-frame" ref={frame} key={attempt}
      loading={lazy ? "lazy" : undefined} referrerPolicy="no-referrer" tabIndex={status === "ready" ? undefined : -1}
      aria-hidden={status === "ready" ? undefined : true}
      src={publicAssetUrl("agent-cove/index.html") + (language === "en" ? "?lang=en" : "")} title={title}/>}
    {status !== "ready" && <div className="ai-cove-flat" aria-label={t("轻量工位", "Lightweight desk")}>
      <div className="ai-cove-flat-head">
        <span role="status">{status === "failed" ? t("3D 未就绪，已切换到轻量工位", "3D unavailable. Showing lightweight desk.")
          : status === "flat" ? t("轻量工位", "Lightweight desk")
          : enabledActors ? t("3D 正在准备，可先查看工位", "Preparing 3D. Seats are available.")
          : t("等待席位就绪", "Waiting for seats")}</span>
        {enabledActors && (status === "loading"
          ? <button type="button" onClick={() => setStatus("flat")}>{t("使用轻量视图", "Use lightweight view")}</button>
          : <button type="button" onClick={retry}>{t("重试 3D", "Retry 3D")}</button>)}
      </div>
      <ul className="ai-cove-flat-seats">
        {snapshot.actors.map((actor, i) => <li key={i} data-active={i === snapshot.active} data-status={actor.status}>
          <strong>{actor.name}</strong>
          <span>{actor.events.at(-1)?.title}</span>
        </li>)}
      </ul>
    </div>}
  </div>;
}
