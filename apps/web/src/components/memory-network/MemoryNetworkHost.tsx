import { lazy, Suspense, useState, useSyncExternalStore } from "react";
import { identityGenerationSnapshot, subscribeIdentityChange } from "../../lib/identity";
import { useShellEvent } from "../../lib/shell-bus";

const MemoryNetworkPage = lazy(() => import("./MemoryNetworkPage").then(module => ({ default: module.MemoryNetworkPage })));

/** Opens the memory network as its own full page, from anywhere, by shell event. */
export function MemoryNetworkHost({ workspaceKey }: { workspaceKey: string }) {
  const identity = useSyncExternalStore(subscribeIdentityChange, identityGenerationSnapshot, identityGenerationSnapshot);
  return <ScopedMemoryNetwork key={JSON.stringify([identity, workspaceKey])} workspaceKey={workspaceKey} />;
}

function ScopedMemoryNetwork({ workspaceKey }: { workspaceKey: string }) {
  const [open, setOpen] = useState(false);
  useShellEvent("betterme:open-memory-network", () => setOpen(true));
  if (!open) return null;
  return <Suspense fallback={null}><MemoryNetworkPage workspaceKey={workspaceKey} onClose={() => setOpen(false)}/></Suspense>;
}
