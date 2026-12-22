import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { LlmConfig } from "@better-me/core";
import { identityGenerationSnapshot, subscribeIdentityChange } from "../../lib/identity";
import { needsAtlasJdTranslation, translateAtlasJd } from "./jd-translation";
import {
  readCachedJdTranslationAsync,
  readCachedJdTranslationSync,
  updateCachedJdTranslationView,
  writeCachedJdTranslation,
} from "./jd-translation-cache";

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
  const cachedSync = useMemo(() => {
    if (!eligible) return undefined;
    return readCachedJdTranslationSync({ jobId, snapshotId, title, description });
  }, [eligible, jobId, snapshotId, title, description, owner]); // eslint-disable-line react-hooks/exhaustive-deps -- owner generation forces cache re-read across account changes.
  const liveCurrent = eligible && !stale ? reading?.value : undefined;
  const current: Reading | undefined = liveCurrent ?? (cachedSync
    ? { stage: cachedSync.preferredView, copy: { title: cachedSync.title, description: cachedSync.description } }
    : undefined);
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

  // Hydrate older cached translations from IndexedDB or the owner's durable backend store
  // when not present in the synchronous L1 hot cache.
  useEffect(() => {
    if (!eligible || cachedSync || liveCurrent) return;
    const abort = new AbortController();
    const source = { pane, snapshotId, title, description };
    void readCachedJdTranslationAsync({ jobId, snapshotId, title, description }, abort.signal)
      .then((entry) => {
        if (!entry || abort.signal.aborted || request.current || identityGenerationSnapshot() !== owner) return;
        setReading((prev) => {
          if (
            prev
            && prev.source.pane === pane
            && prev.source.snapshotId === snapshotId
            && prev.source.title === title
            && prev.source.description === description
          ) {
            return prev;
          }
          return {
            source,
            value: {
              stage: entry.preferredView,
              copy: { title: entry.title, description: entry.description },
            },
          };
        });
      })
      .catch(() => undefined);
    return () => abort.abort();
  }, [eligible, cachedSync, liveCurrent, pane, jobId, snapshotId, title, description, owner]);

  function toggle() {
    if (!eligible) return;
    const source = { pane, snapshotId, title, description };
    if (current?.stage === "translated" || current?.stage === "original") {
      const nextStage = current.stage === "translated" ? "original" : "translated";
      setReading({ source, value: { ...current, stage: nextStage } });
      updateCachedJdTranslationView({ jobId, snapshotId, title, description }, nextStage);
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
    }).then(copy => {
      if (request.current === controller && !controller.signal.aborted && identityGenerationSnapshot() === owner) {
        writeCachedJdTranslation({ jobId, snapshotId, title, description }, copy, "translated");
        setReading({ source, value: { stage: "translated", copy } });
      }
    }, (error: unknown) => {
      const message = error instanceof Error && /[\u4e00-\u9fff]/u.test(error.message) && error.message.length < 150
        ? error.message : "本机翻译暂不可用，请稍后重试。";
      update({ stage: "error", message });
    }).finally(() => { if (request.current === controller) request.current = undefined; });
  }
  return { eligible, current, toggle, translation: current?.stage === "translated" ? current.copy : undefined };
}
