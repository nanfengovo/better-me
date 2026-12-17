import { useEffect, useMemo, useState } from "react";
import type { AtlasDataset, AtlasJobEvidence } from "@better-me/opportunities";
import { singleJobEvidence } from "./atlas-journey";
import { isAtlasBrowseDataset, readAtlasJobEvidence } from "./client";

/** One selected job only. Leaving/changing the captured view cancels its read;
 * late history cannot enable actions for a different job or connection. */
export function useAtlasJobEvidence(data: AtlasDataset | null, jobId?: string) {
  const [state, setState] = useState<{ data: AtlasDataset; jobId: string; evidence?: AtlasJobEvidence; error?: string }>();
  const needsRead = isAtlasBrowseDataset(data) && Boolean(jobId);
  useEffect(() => {
    if (!data || !jobId || !isAtlasBrowseDataset(data)) return;
    const controller = new AbortController();
    void readAtlasJobEvidence(data, jobId, controller.signal).then(evidence => {
      if (!controller.signal.aborted) setState({ data, jobId, evidence });
    }, error => { if (!controller.signal.aborted) setState({ data, jobId, error: error instanceof Error ? error.message : "岗位完整来源暂未读取，请重新打开。" }); });
    return () => controller.abort();
  }, [data, jobId]);
  const current = state?.data === data && state.jobId === jobId ? state : undefined;
  const detailData = useMemo<AtlasDataset | null>(() => {
    if (!data || !current?.evidence) return data;
    return singleJobEvidence(data, current.evidence);
  }, [data, current]);
  // A detail fetch should not copy every company, job and observation in the market.
  return { data, detailData, loading: needsRead && !current, error: current?.error };
}
