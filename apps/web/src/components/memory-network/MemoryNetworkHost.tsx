import { lazy, Suspense, useCallback, useEffect, useRef, useState, useSyncExternalStore, type RefObject } from "react";
import { createPortal } from "react-dom";
import { identityGenerationSnapshot, subscribeIdentityChange } from "../../lib/identity";
import { useShellEvent } from "../../lib/shell-bus";
import { useUiPreferences } from "../../lib/ui-preferences";

const MemoryNetworkPage = lazy(() => import("./MemoryNetworkPage").then(module => ({ default: module.MemoryNetworkPage })));

interface HostProps {
  workspaceKey: string;
  workspaceRef?: RefObject<HTMLElement | null>;
}

/** One identity-bound listener outlives the desktop window and its visibility. */
export function MemoryNetworkHost(props: HostProps) {
  const identity = useSyncExternalStore(subscribeIdentityChange, identityGenerationSnapshot, identityGenerationSnapshot);
  return <ScopedMemoryNetwork key={JSON.stringify([identity, props.workspaceKey])} {...props} />;
}

function ScopedMemoryNetwork({ workspaceKey, workspaceRef }: HostProps) {
  const { t } = useUiPreferences();
  const [target, setTarget] = useState<HTMLElement | null>(null);
  const opener = useRef<Element | null>(null);
  const close = useCallback(() => setTarget(null), []);
  useShellEvent("betterme:open-memory-network", () => {
    // Keep the normal split layout, but never render into a minimized window or
    // an inert app underneath the phone sidebar. Re-evaluate on every launch.
    if (!target) opener.current = document.activeElement;
    const stage = workspaceRef?.current;
    setTarget(stage?.isConnected && !stage.closest("[hidden], [inert], [data-hidden='true']") ? stage : document.body);
  });
  useEffect(() => {
    if (!target) return;
    const trigger = opener.current;
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented && !event.isComposing) close();
    };
    window.addEventListener("keydown", escape);
    return () => {
      window.removeEventListener("keydown", escape);
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true });
    };
  }, [target, close]);
  if (!target) return null;
  return createPortal(
    <Suspense fallback={<div className="bm-runs-wait" role="status">{t("正在加载记忆星云…", "Loading Memory Nebula…")}</div>}>
      <MemoryNetworkPage workspaceKey={workspaceKey} onClose={close} standalone={target === document.body} />
    </Suspense>,
    target,
  );
}
