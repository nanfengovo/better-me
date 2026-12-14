import { createContext, useCallback, useContext, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { projectMemoryFieldKey, type ResumeProposalTarget } from "@better-me/agent-contracts";

// A slot is valid only for the exact text rendered by this preview. A delayed
// preview, a hidden field or another language must never inherit an approval.
function fieldKey(resumeId: string, target: ResumeProposalTarget, original: string) {
  return JSON.stringify([projectMemoryFieldKey(target, resumeId), original]);
}

function createRegistry() {
  const fields = new Map<string, HTMLSpanElement>();
  const listeners = new Set<() => void>();
  return {
    find: (key: string) => fields.get(key) ?? null,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    mount(key: string, slot: HTMLSpanElement) {
      fields.set(key, slot);
      listeners.forEach(listener => listener());
      return () => {
        if (fields.get(key) !== slot) return;
        fields.delete(key);
        listeners.forEach(listener => listener());
      };
    },
  };
}

const Surface = createContext<{ taskId: string; registry: ReturnType<typeof createRegistry> } | null>(null);
export const ReviewResumeId = createContext<string | undefined>(undefined);

export function CareerReviewSurface({ taskId, children }: { taskId?: string; children: ReactNode }) {
  const [registry] = useState(createRegistry);
  const surface = useMemo(() => taskId ? { taskId, registry } : null, [taskId, registry]);
  return <Surface.Provider value={surface}>{children}</Surface.Provider>;
}

export function CareerReviewField({ target, original, children }: {
  target: ResumeProposalTarget; original: string; children: ReactNode;
}) {
  const registry = useContext(Surface)?.registry;
  const resumeId = useContext(ReviewResumeId);
  const key = registry && resumeId ? fieldKey(resumeId, target, original) : null;
  const attach = useCallback((slot: HTMLSpanElement | null) => {
    if (slot && registry && key) return registry.mount(key, slot);
  }, [registry, key]);
  if (!key) return children;
  return <><span className="career-paper-original">{children}</span><span className="career-paper-slot no-print" ref={attach} /></>;
}

const idle = () => () => {};
const empty = () => null;
export function useCareerReviewSlot(taskId: string, resumeId: string, target: ResumeProposalTarget, original: string) {
  const surface = useContext(Surface);
  const registry = surface?.taskId === taskId ? surface.registry : undefined;
  const key = fieldKey(resumeId, target, original);
  return useSyncExternalStore(registry?.subscribe ?? idle, () => registry?.find(key) ?? null, empty);
}
