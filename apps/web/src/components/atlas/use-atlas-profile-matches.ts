import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { FactBase, ProjectedResume } from "@better-me/core";
import type { AtlasDataset, CanonicalJob } from "@better-me/opportunities";
import { identityGenerationSnapshot, subscribeIdentityChange } from "../../lib/identity";
import { getDatasetIndex } from "./dataset-index";
import {
  atlasMatchProfile, createAtlasProfileMatcher, sameAtlasPosting, scanAtlasProfile,
  type AtlasMatchIndex, type AtlasMatchProfile, type AtlasProfileMatch, type AtlasProfileResults,
} from "./atlas-profile-matches";

export type { AtlasProfileMatch } from "./atlas-profile-matches";
export type AtlasProfileOptions = {
  active: boolean;
  enabled: boolean;
  data: AtlasDataset | null;
  resume?: ProjectedResume | null;
  factBase?: FactBase | null;
  resumeIdentity?: string;
  index?: AtlasMatchIndex;
};

const noMatches: ReadonlyMap<string, AtlasProfileMatch> = new Map();
const noIds: string[] = [];

export function useAtlasProfileMatches({ active, enabled, data, resume, factBase, resumeIdentity, index }: AtlasProfileOptions) {
  const generation = useSyncExternalStore(subscribeIdentityChange, identityGenerationSnapshot, identityGenerationSnapshot);
  // A resume projection may be recreated when unrelated UI state changes.
  // Key the scan on the small term set, not the full document or a new reference.
  const terms = useMemo(() => JSON.stringify(atlasMatchProfile(resume, factBase)), [resume, factBase]);
  const profile = useMemo(() => JSON.parse(terms) as AtlasMatchProfile, [terms]);
  const available = Boolean(profile.roles.length || profile.skills.length || profile.tags.length);
  const match = useMemo(() => createAtlasProfileMatcher(profile), [profile]);
  const endpoint = index?.endpoint, token = index?.token;
  const request = useMemo(() => enabled && available && data
    ? { data, profile, match, generation, resumeIdentity, index: endpoint && token ? { endpoint, token } : undefined }
    : undefined, [enabled, available, data, profile, match, generation, resumeIdentity, endpoint, token]);
  const [state, setState] = useState<{ request: typeof request; result?: AtlasProfileResults; supplementing?: boolean; error?: string }>();
  // Switching workspaces pauses reads. An unchanged resume and index can retain
  // their completed matches without clearing the selection or issuing another scan.
  const complete = Boolean(request && state?.request === request && state.result && !state.supplementing);
  useEffect(() => {
    if (!request) { setState(undefined); return; }
    if (!active || complete) return;
    const controller = new AbortController();
    const { signal } = controller;
    const publish = (result: AtlasProfileResults, supplementing = false) => { if (!signal.aborted) setState({ request, result, supplementing }); };
    const timer = setTimeout(() => {
      void scanAtlasProfile(request.data, request.profile, { match: request.match, index: request.index, signal, onTitles: result => publish(result, true) })
        .then(publish, () => {
          if (!signal.aborted) setState({ request, error: "简历关联暂不可用，请重新读取岗位。" });
        });
    }, 0);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [active, complete, request]);

  // Synchronously drop the previous snapshot, including between render and effect cleanup.
  const current = request && state?.request === request ? state : undefined;
  const matchDetail = useCallback((job: CanonicalJob) => {
    if (!request || !current?.result) return;
    const row = getDatasetIndex(request.data).getJobs().get(job.id);
    if (!row || !sameAtlasPosting(row, job)) return;
    return job.description.trim() ? request.match(job) : current.result.byId.get(job.id);
  }, [request, current]);
  return useMemo(() => ({
    available, loading: Boolean(request && !current),
    limitedToTitles: current?.result?.limitedToTitles ?? false,
    supplemented: current?.result?.supplemented ?? false, supplementing: current?.supplementing ?? false,
    jobIds: enabled ? current?.result?.jobIds ?? noIds : undefined,
    byId: current?.result?.byId ?? noMatches, matchDetail, error: current?.error,
  }), [available, request, current, enabled, matchDetail]);
}
