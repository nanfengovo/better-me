import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { LlmConfig } from "@better-me/core";
import { identityGenerationSnapshot, subscribeIdentityChange } from "../../lib/identity";
import { needsAtlasJdTranslation, translateAtlasJd } from "./jd-translation";

type Copy = { title: string; description: string };
type Source = Copy & { jobId: string; snapshotId?: string; active: boolean; enabled: boolean };
type Reading =
  | { stage: "working"; done: number; total: number }
  | { stage: "translated" | "original"; copy: Copy }
  | { stage: "error"; message: string };

/** A translation belongs only to this owner, source text and reading pane. */
export function useJdReading({ jobId, snapshotId, title, description, active, enabled }: Source, config?: LlmConfig) {
  const owner = useSyncExternalStore(subscribeIdentityChange, identityGenerationSnapshot, identityGenerationSnapshot);
  // Background enrichment can advance the whole index without changing this JD.
  // A partial row during revalidation is never a source for showing a translation.
  const pane = useMemo(() => ({ jobId, owner, active }), [jobId, owner, active]);
  const eligible = useMemo(() => active && enabled && needsAtlasJdTranslation(title, description), [active, enabled, title, description]);
  const request = useRef<AbortController | undefined>(undefined);
  const [reading, setReading] = useState<{ source: Copy & { pane: typeof pane; snapshotId?: string }; value: Reading }>();
  const previous = reading?.source;
  const sameText = previous?.snapshotId === snapshotId && previous?.title === title && previous?.description === description;
  const stale = previous !== undefined && (previous.pane !== pane || (enabled && !sameText));
  const current = eligible && !stale ? reading?.value : undefined;
  useEffect(() => () => {
    request.current?.abort();
    request.current = undefined;
  }, [pane]);
  useEffect(() => {
    if (!stale) return;
    request.current?.abort();
    request.current = undefined;
    setReading(undefined);
  }, [stale]);

  function toggle() {
    if (!eligible) return;
    const source = { pane, snapshotId, title, description };
    if (current?.stage === "translated" || current?.stage === "original") {
      setReading({ source, value: { ...current, stage: current.stage === "translated" ? "original" : "translated" } });
      return;
    }
    if (request.current) {
      request.current.abort();
      request.current = undefined;
      setReading(undefined);
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    const update = (value: Reading) => {
      if (request.current === controller && !controller.signal.aborted && identityGenerationSnapshot() === owner) {
        setReading({ source, value });
      }
    };
    update({ stage: "working", done: 0, total: 0 });
    void translateAtlasJd({ title, description, config, signal: controller.signal,
      onProgress: (done, total) => update({ stage: "working", done, total }),
    }).then(copy => update({ stage: "translated", copy }), (error: unknown) => {
      const message = error instanceof Error && /[\u4e00-\u9fff]/u.test(error.message) && error.message.length < 150
        ? error.message : "本机翻译暂不可用，请稍后重试。";
      update({ stage: "error", message });
    }).finally(() => { if (request.current === controller) request.current = undefined; });
  }
  return { eligible, current, toggle, translation: current?.stage === "translated" ? current.copy : undefined };
}
