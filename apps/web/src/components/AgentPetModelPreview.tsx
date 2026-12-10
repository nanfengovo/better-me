/** @jsxRuntime automatic */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { ArrowLeft, ArrowRight, RotateCcw, Sparkles } from "lucide-react";
import { useReducedMotion, useUiPreferences } from "../lib/ui-preferences";
import type { PetModelClipNames, PetModelController, PetModelFailure, PetModelPhase } from "../lib/pet-model-renderer";
import "./agent-pet-model-preview.css";

export interface AgentPetModelPreviewProps {
  src: string;
  label: string;
  phase?: PetModelPhase;
  active?: boolean;
  interactive?: boolean;
  fallback?: ReactNode;
  className?: string;
  clipNames?: PetModelClipNames;
}

type PreviewEntry = Readonly<{ active: boolean; src: string }>;
type PreviewResult = { entry: PreviewEntry; hasPose: boolean; failure?: PetModelFailure };

const TURN_STEP = Math.PI / 10;

export function AgentPetModelPreview({
  src, label, phase = "idle", active = true, interactive = false, fallback, className = "", clipNames,
}: AgentPetModelPreviewProps) {
  const { t } = useUiPreferences();
  const reduced = useReducedMotion();
  const entry = useMemo(() => ({ active, src }), [active, src]);
  const [result, setResult] = useState<PreviewResult>();
  const [poseEntry, setPoseEntry] = useState<PreviewEntry>();
  const posing = poseEntry === entry;
  const screen = useRef<HTMLSpanElement>(null);
  const canvasHost = useRef<HTMLSpanElement>(null);
  const controller = useRef<PetModelController>(null);
  const playback = useRef({ phase, pose: false, reduced, clipNames });
  const pointer = useRef<{ id: number; x: number; y: number } | undefined>(undefined);

  useEffect(() => {
    playback.current = { phase, pose: posing, reduced, clipNames };
    controller.current?.setPlayback(playback.current);
  }, [phase, posing, reduced, clipNames]);

  useEffect(() => {
    const surface = screen.current;
    const host = canvasHost.current;
    if (!entry.active || !entry.src || !surface || !host) return;
    const abort = new AbortController();
    let intersects = typeof IntersectionObserver !== "function";
    let started = false;
    let player: PetModelController | undefined;
    const isVisible = () => intersects && document.visibilityState !== "hidden";

    const fail = (failure: PetModelFailure) => {
      if (abort.signal.aborted) return;
      setResult({ entry, failure, hasPose: false });
      player?.dispose();
      if (controller.current === player) controller.current = null;
      player = undefined;
    };

    const load = async () => {
      const { mountPetModel, PetModelRenderError } = await import("../lib/pet-model-renderer");
      if (abort.signal.aborted) return;
      try {
        const mounted = await mountPetModel({ host, src: entry.src, signal: abort.signal, onFailure: fail });
        if (abort.signal.aborted) { mounted.dispose(); return; }
        player = mounted;
        controller.current = mounted;
        mounted.setPlayback(playback.current);
        mounted.setVisible(isVisible());
        setResult({ entry, hasPose: mounted.hasPose(playback.current.clipNames) });
      } catch (error) {
        fail(error instanceof PetModelRenderError ? error.code : "format");
      }
    };

    const updateVisibility = () => {
      const visible = isVisible();
      if (player) player.setVisible(visible);
      else if (visible && !started) {
        started = true;
        void load().catch(() => fail("graphics"));
      }
    };
    const observer = typeof IntersectionObserver === "function" ? new IntersectionObserver(([observation]) => {
      intersects = Boolean(observation?.isIntersecting);
      updateVisibility();
    }) : undefined;
    observer?.observe(surface);
    document.addEventListener("visibilitychange", updateVisibility);
    updateVisibility();
    return () => {
      abort.abort();
      observer?.disconnect();
      document.removeEventListener("visibilitychange", updateVisibility);
      player?.dispose();
      if (controller.current === player) controller.current = null;
      pointer.current = undefined;
    };
  }, [entry]);

  const current = entry.active && result?.entry === entry ? result : undefined;
  const ready = Boolean(current && !current.failure);
  const previewStatus = !entry.active ? "paused" : current?.failure ?? (ready ? "ready" : "loading");
  const hasPose = Boolean(current?.hasPose);

  function rotateOnPointerDown(event: PointerEvent<HTMLSpanElement>) {
    if (pointer.current || event.button !== 0 || !event.isPrimary) return;
    event.stopPropagation();
    event.currentTarget.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    pointer.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
  }

  function rotateOnPointerMove(event: PointerEvent<HTMLSpanElement>) {
    const drag = pointer.current;
    if (!drag || drag.id !== event.pointerId) return;
    event.stopPropagation();
    controller.current?.turn((event.clientX - drag.x) * 0.013, (event.clientY - drag.y) * 0.011);
    drag.x = event.clientX;
    drag.y = event.clientY;
  }

  function finishPointerTurn(event: PointerEvent<HTMLSpanElement>) {
    if (pointer.current?.id !== event.pointerId) return;
    pointer.current = undefined;
    event.stopPropagation();
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  }

  function reset() {
    controller.current?.reset();
    setPoseEntry(undefined);
  }

  function handleKey(event: KeyboardEvent<HTMLSpanElement>) {
    switch (event.key) {
      case "ArrowLeft": controller.current?.turn(-TURN_STEP); break;
      case "ArrowRight": controller.current?.turn(TURN_STEP); break;
      case "ArrowUp": controller.current?.turn(0, -0.13); break;
      case "ArrowDown": controller.current?.turn(0, 0.13); break;
      case "Home": reset(); break;
      default: return;
    }
    event.preventDefault();
    event.stopPropagation();
  }

  const previewInstructions = t("拖动或按方向键旋转，Home 重置视角", "Drag or use arrow keys to rotate. Home resets the view.");
  const failureText = current?.failure === "compression"
    ? t("暂不支持此模型的压缩格式", "This model uses unsupported compression")
    : current?.failure === "graphics"
      ? t("当前设备无法显示 3D 预览", "3D preview is unavailable on this device")
      : t("无法读取此 3D 模型", "Could not load this 3D model");
  return (
    <span
      className={`agent-pet-model ${className}`}
      data-pet-model-status={previewStatus}
      data-pet-model-phase={posing ? "pose" : phase}
      data-interactive={interactive || undefined}
      aria-hidden={interactive ? undefined : true}
    >
      <span
        ref={screen}
        className="agent-pet-model-surface"
        data-turnable={(interactive && ready) || undefined}
        role={interactive && ready ? "group" : undefined}
        aria-label={interactive && ready ? `${label} · ${previewInstructions}` : undefined}
        tabIndex={interactive && ready ? 0 : undefined}
        onPointerDown={interactive && ready ? rotateOnPointerDown : undefined}
        onPointerMove={interactive && ready ? rotateOnPointerMove : undefined}
        onPointerUp={interactive && ready ? finishPointerTurn : undefined}
        onPointerCancel={interactive && ready ? finishPointerTurn : undefined}
        onLostPointerCapture={interactive && ready ? finishPointerTurn : undefined}
        onKeyDown={interactive && ready ? handleKey : undefined}
      >
        <span ref={canvasHost} className="agent-pet-model-canvas" />
        {!ready && fallback && <span className="agent-pet-model-fallback">{fallback}</span>}
      </span>
      {interactive && ready && (
        <span className="agent-pet-3d-controls" role="group" aria-label={t("3D 角色操作", "3D character controls")}>
          <button type="button" aria-label={t("向左转", "Rotate left")} title={t("向左转", "Rotate left")} onClick={() => controller.current?.turn(-TURN_STEP)}><ArrowLeft size={15} aria-hidden="true" /></button>
          <button type="button" aria-label={t("向右转", "Rotate right")} title={t("向右转", "Rotate right")} onClick={() => controller.current?.turn(TURN_STEP)}><ArrowRight size={15} aria-hidden="true" /></button>
          <button type="button" aria-label={t("重置视角", "Reset view")} title={t("重置视角", "Reset view")} onClick={reset}><RotateCcw size={15} aria-hidden="true" /></button>
          {hasPose && <button type="button" aria-pressed={posing} onClick={() => setPoseEntry(posing ? undefined : entry)}><Sparkles size={15} aria-hidden="true" />{t("摆姿势", "Pose")}</button>}
        </span>
      )}
      {interactive && entry.active && !ready && (
        <span className="agent-pet-3d-message" role="status">{current?.failure ? failureText : t("正在加载 3D 角色…", "Loading 3D character…")}</span>
      )}
    </span>
  );
}
