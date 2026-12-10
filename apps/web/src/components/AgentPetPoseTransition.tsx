import { useEffect, useRef, useState } from "react";
import { agentArtUrl } from "../lib/agent-pet-characters";
import { useReducedMotion } from "../lib/ui-preferences";

type Frames = { visible: string; leaving?: string };

// Keep the full idle painting visible until both registered layers can be painted.
function IdleLayers({ pack }: { pack: string }) {
  const [decoded, setDecoded] = useState(0);
  const [failed, setFailed] = useState(false);
  if (failed) return null;
  return (
    <span className="agent-pet-idle-layers" data-ready={decoded === 3 || undefined}>
      {(["idle-back", "idle-front"] as const).map((layer, i) => <img key={layer}
        alt="" draggable={false} src={agentArtUrl(pack, layer)} decoding="async" data-layer={layer}
        onError={() => setFailed(true)}
        onLoad={async event => {
          const image = event.currentTarget;
          try { await image.decode?.(); } catch { if (image.isConnected) setFailed(true); return; }
          if (image.isConnected) setDecoded(mask => mask | (1 << i));
        }} />)}
    </span>
  );
}

export function AgentPetPoseTransition({ pack, src, idle, motion, onError }: {
  pack: string;
  src: string;
  idle: boolean;
  motion: boolean;
  onError: () => void;
}) {
  const reducedBySystem = useReducedMotion();
  const reduced = !motion || reducedBySystem;
  const [frames, setFrames] = useState<Frames>({ visible: src });
  const [hasBase, setHasBase] = useState(false);
  const requested = useRef<HTMLImageElement>(null);
  useEffect(() => {
    const image = requested.current;
    if (!image || typeof image.decode !== "function") return;
    let active = true;
    void image.decode().then(() => {
      if (!active) return;
      setHasBase(true);
      setFrames(last => last.visible === src ? last : { visible: src, leaving: reduced ? undefined : last.visible });
    }, () => { if (active) onError(); });
    return () => { active = false; };
  }, [src, reduced, onError]);
  useEffect(() => {
    if (!frames.leaving) return;
    const timer = window.setTimeout(() => setFrames({ visible: frames.visible }), 180);
    return () => window.clearTimeout(timer);
  }, [frames]);
  // The actual DOM images perform the decode. The outgoing pose remains mounted
  // through the next pose's decode and fade, including when a task changes twice.
  const urls = new Set([frames.visible, src]);
  if (frames.leaving) urls.add(frames.leaving);
  return (
    <span className="agent-pet-pose-stack">
      {Array.from(urls, url => <img key={url} className="agent-pet-character-image agent-pet-pose-frame" src={url}
        ref={url === src ? requested : undefined} data-visible={frames.visible === url}
        alt="" draggable={false} decoding="async"
        onLoad={event => {
          if (url === src && typeof event.currentTarget.decode !== "function") {
            setHasBase(true);
            setFrames({ visible: src });
          }
        }}
        onError={() => { if (url === src) onError(); }}
      />)}
      {hasBase && idle && frames.visible === src && !reduced && <IdleLayers pack={pack} />}
    </span>
  );
}
