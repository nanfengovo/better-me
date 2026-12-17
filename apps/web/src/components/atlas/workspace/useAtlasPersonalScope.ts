import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { FactBase, ProjectedResume } from "@better-me/core";
import { identityGenerationSnapshot, subscribeIdentityChange } from "../../../lib/identity";
import { intersectAtlasScopes } from "../atlas-journey";
import { useAtlasProfileMatches } from "../use-atlas-profile-matches";
import { useAtlasSavedJobs } from "../use-atlas-saved-jobs";
import type { useAtlasIndexConnection } from "./useAtlasIndexConnection";
import type { useAtlasSearchQueryEngine } from "./useAtlasSearchQueryEngine";
import type { useAtlasSelectionAndRadar } from "./useAtlasSelectionAndRadar";
import type { useAtlasFilterState } from "./useAtlasFilterState";

export type AtlasFocusRequest = { opportunityId: string; requestId: string };
type ScopeOptions = {
  active: boolean;
  conn: Pick<ReturnType<typeof useAtlasIndexConnection>, "data" | "dataMode" | "hasBaselinePreview" |
    "connected" | "endpoint" | "token" | "indexError" | "dataLoading">;
  filters: Pick<ReturnType<typeof useAtlasFilterState>, "matchProfile" | "savedOnly">;
  resume?: ProjectedResume | null;
  factBase?: FactBase | null;
  resumeIdentity?: string;
  focus?: AtlasFocusRequest;
};

/** Temporary navigation belongs to one request and one identity. It must never
 * write to the underlying source, running collection or the saved connection. */
export function useAtlasFocusRequest(active: boolean, request?: AtlasFocusRequest, onConsumed?: (id: string) => void) {
  const identity = useSyncExternalStore(subscribeIdentityChange, identityGenerationSnapshot, identityGenerationSnapshot);
  const [current, setCurrent] = useState<AtlasFocusRequest & { identity: string; local?: boolean }>();
  const consumed = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!active || !request || consumed.current === request.requestId) return;
    consumed.current = request.requestId;
    setCurrent({ ...request, identity });
    onConsumed?.(request.requestId);
  }, [active, request, onConsumed, identity]);
  const focus = current?.identity === identity ? current : undefined;
  return {
    focus,
    temporaryLocal: Boolean(focus?.local),
    showPersonalLibrary: () => { if (focus) setCurrent({ ...focus, local: true }); },
    clear: () => setCurrent(undefined),
  };
}

export function useAtlasPersonalScope({ active, conn, filters, resume, factBase, resumeIdentity, focus }: ScopeOptions) {
  const { data, dataMode } = conn;
  // A partial baseline cannot establish a unique URL or safely reuse a personal Agent task.
  const incomplete = conn.hasBaselinePreview && dataMode === "live";
  const saved = useAtlasSavedJobs({ active, data: incomplete ? null : data, dataMode });
  const matches = useAtlasProfileMatches({
    active, enabled: !focus && filters.matchProfile, data, resume, factBase, resumeIdentity,
    index: conn.connected && dataMode === "live" ? { endpoint: conn.endpoint, token: conn.token } : undefined,
  });

  const focusFailed = Boolean(focus && (saved.error || (conn.indexError && (!data || incomplete))));
  const focusPending = Boolean(focus && !focusFailed && (conn.dataLoading || incomplete || (data && !saved.ready)));
  // Going to the advisor pauses the subscription. Keep the last link for this identity
  // while revalidating, so the transient pause does not close an open JD. Opening
  // the first result and all writes still require a fresh, complete snapshot.
  const { linkedJobIds } = saved;
  const linked = useMemo(() => !focus ? undefined :
    focusFailed ? [] : linkedJobIds(focus.opportunityId),
  [focus, linkedJobIds, focusFailed]);
  const jobIds = useMemo(() => linked ?? intersectAtlasScopes(
    filters.savedOnly ? saved.savedJobIds : undefined, matches.jobIds,
  ), [linked, filters.savedOnly, saved.savedJobIds, matches.jobIds]);
  return { saved, matches, jobIds, focus, focusPending, focusFailed, linked };
}

/** One request per deliberate navigation. Never match by title or geocode on the user's behalf. */
export function useAtlasOpportunityFocus(
  scope: ReturnType<typeof useAtlasPersonalScope>,
  query: ReturnType<typeof useAtlasSearchQueryEngine>,
  selection: ReturnType<typeof useAtlasSelectionAndRadar>,
  conn: ReturnType<typeof useAtlasIndexConnection>,
  active: boolean,
) {
  const [prepared, setPrepared] = useState<string>();
  const opened = useRef<string | undefined>(undefined);
  const previousLens = useRef<typeof selection.commuteHousing.lens | undefined>(undefined);
  useEffect(() => {
    const request = scope.focus?.requestId;
    if (!request && previousLens.current) {
      selection.commuteHousing.setLens(previousLens.current);
      previousLens.current = undefined;
      return;
    }
    if (!active || !request || request === opened.current) return;
    if (prepared !== request) {
      setPrepared(request);
      previousLens.current ??= selection.commuteHousing.lens;
      selection.commuteHousing.setLens("jobs");
      query.setPrecisionPick(undefined);
      query.setPageIndex(0);
      selection.closeJob();
      return;
    }
    if (scope.focusPending || scope.linked?.length !== 1 || query.resultData !== conn.data || query.querying ||
        query.listIdentity !== query.listResultIdentity || !query.result) return;
    const item = query.listItems.find(row => row.job.id === scope.linked?.[0]);
    if (!item) return;
    opened.current = request;
    const offices = item.locations.filter(row => row.kind === "office");
    const office = offices[0];
    if (office && offices.length === 1 && office.coordinates && ["manual", "address"].includes(office.precision)) {
      void selection.locateJob(item, office.id);
    } else selection.openJob(item);
  }, [active, scope.focus, scope.focusPending, scope.linked, prepared, selection, query, conn.data]);
}
