import type { AtlasDataset } from "@better-me/opportunities";
import { captureIdentityLease, IdentityBoundaryError } from "../../lib/identity";
import { atlasAuthHeaders, currentAtlasPageOrigin } from "./preview-origin";

type ReadOptions = { signal?: AbortSignal; ownerId?: string };

// Capture before queueing. A worker has a separate JS realm, so the page
// passes its owner explicitly and cancels the operation when the lease ends.
export function atlasReadScope<T extends ReadOptions>(options: T) {
  options.signal?.throwIfAborted();
  const lease = captureIdentityLease();
  lease.assert();
  if (options.ownerId !== undefined && options.ownerId !== lease.ownerId &&
      (lease.ownerId !== undefined || typeof window !== "undefined")) throw new IdentityBoundaryError();
  const signal = options.signal ? AbortSignal.any([lease.signal, options.signal]) : lease.signal;
  return { ...options, ownerId: options.ownerId ?? lease.ownerId, signal };
}

export function atlasReadHeaders(url: URL, token: string, ownerId?: string) {
  const headers = atlasAuthHeaders(url, token);
  if (ownerId) headers["X-BetterMe-Owner"] = ownerId;
  // A same-origin gateway binds authentication to its HttpOnly cookie, which
  // may have changed in a different tab. This precondition grants no access.
  if (url.origin === currentAtlasPageOrigin()) headers["X-BetterMe-Expected-Owner"] = ownerId ?? "anonymous";
  return headers;
}

// Do not put identity metadata on public dataset objects or into their JSON.
// The lifetime belongs to the login generation, independently of the request.
const scopes = new WeakMap<AtlasDataset, { ownerId?: string; lifetime: AbortSignal }>();
export function bindAtlasDataset(data: AtlasDataset, ownerId?: string) {
  const lease = captureIdentityLease();
  lease.assert();
  const owner = ownerId ?? lease.ownerId;
  const previous = scopes.get(data);
  if (previous && (previous.lifetime.aborted || previous.ownerId !== owner)) throw new IdentityBoundaryError();
  scopes.set(data, { ownerId: owner, lifetime: lease.signal });
  return data;
}

export function currentAtlasDataset(data: AtlasDataset, ownerId?: string) {
  const scope = scopes.get(data);
  return Boolean(scope && !scope.lifetime.aborted && scope.ownerId === ownerId);
}

export function atlasDatasetScope(data: AtlasDataset, signal?: AbortSignal) {
  const prior = scopes.get(data);
  if (prior?.lifetime.aborted) throw new IdentityBoundaryError();
  return atlasReadScope({ signal, ownerId: prior?.ownerId });
}
