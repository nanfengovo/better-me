import { useEffect, useMemo, useState } from "react";
import type { AtlasDataset } from "@better-me/opportunities";
import type { AtlasJobEvidence } from "../../../../job-service/src/browse-contract";
import { isAtlasBrowseDataset, readAtlasJobEvidence } from "./client";

function mergeById<T extends { id: string }>(rows: readonly T[], incoming: readonly T[]): T[] {
  if (incoming.length === 0) return rows as T[];
  const updated = new Map<string, T>();
  for (let i = 0; i < incoming.length; i++) {
    const row = incoming[i]!;
    updated.set(row.id, row);
  }
  const next: T[] = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    if (!updated.has(row.id)) next.push(row);
  }
  for (let i = 0; i < incoming.length; i++) {
    next.push(incoming[i]!);
  }
  return next;
}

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
    const detail = current.evidence;
    return {
      ...data,
      jobs: [detail.job],
      companies: [detail.company],
      locations: detail.locations,
      compensations: detail.compensations,
      listings: detail.listings,
      observations: detail.observations,
      snapshots: detail.snapshots,
    };
  }, [data, current]);
  const merged = useMemo(() => {
    if (!data || !current?.evidence) return data;
    const detail = current.evidence;
    return {
      ...data,
      jobs: mergeById(data.jobs, [detail.job]),
      companies: mergeById(data.companies, [detail.company]),
      locations: mergeById(data.locations, detail.locations),
      compensations: mergeById(data.compensations, detail.compensations),
      listings: mergeById(data.listings, detail.listings),
      observations: mergeById(data.observations, detail.observations),
      snapshots: detail.snapshots,
    };
  }, [data, current]);
  return { data: merged, detailData, loading: needsRead && !current, error: current?.error };
}
