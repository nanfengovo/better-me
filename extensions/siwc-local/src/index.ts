// Modified from openai/sign-in-with-chatgpt-devkit (2026-11-22):
// Added optional fetch/timeout injection, per-profile targeting, non-secret grant
// fingerprinting, usage reporting, and grant-safe refresh serialization outside
// the filesystem lock so reauthorization never deadlocks or gets poisoned by a
// superseded refresh.
import { createHash, randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { asError, ChatGPTError, requiresReauthentication } from "./errors.js";
import { listModels } from "./models.js";
import { authorize, identityVerificationUnavailable, refreshConnection, revokeConnection } from "./oauth.js";
import { streamResponse } from "./responses.js";
import { ConnectionStore } from "./storage.js";
import type { ChatGPTClient, ChatGPTConfig, LoginProfile, PendingRegistration, SessionState, StoredConnection, StoredProfile, StoredState } from "./types.js";

export { ChatGPTError } from "./errors.js";
export type { ChatGPTClient, ChatGPTConfig, ChatGPTModel, CredentialEncryption, LoginProfile, ResponseInputMessage, ResponseUsage, SessionError, SessionIdentity, SessionState, SignInOptions, StreamResponseOptions } from "./types.js";
export const CHATGPT_USAGE_URL = "https://chatgpt.com/settings/usage";

const SHARING_SCOPE = "chatgpt.tokens.use.direct";
const emptyState = (): StoredState => ({ version: 2, profiles: [], pendingRegistrations: [] });
const selectedProfile = (saved: StoredState, profileId?: string) =>
  saved.profiles.find((profile) => profile.id === (profileId ?? saved.activeProfileId));

function safeSession(saved: StoredState): SessionState {
  const profile = selectedProfile(saved);
  if (!profile) return { status: "disconnected", sharing: false };
  return {
    status: profile.status,
    sharing: profile.status === "connected" && Boolean(profile.credentials) && profile.scopes.includes(SHARING_SCOPE),
    profileId: profile.id,
    profileLabel: profile.label,
    ...(profile.identity ? { identity: { ...profile.identity } } : {}),
    ...(profile.pendingRefresh ? { error: identityVerificationUnavailable().toJSON() } : {}),
  };
}

function safeProfiles(saved: StoredState): LoginProfile[] {
  return [
    ...saved.profiles.map((profile) => ({
      id: profile.id, label: profile.label, status: profile.status,
      sharing: profile.status === "connected" && Boolean(profile.credentials) && profile.scopes.includes(SHARING_SCOPE),
      ...(profile.identity ? { identity: { ...profile.identity } } : {}),
      ...(profile.requiresNewRegistration ? { requiresNewRegistration: true } : {}),
    })),
    ...saved.pendingRegistrations.map((entry) => ({ id: entry.id, label: entry.label, status: "disconnected" as const, sharing: false, pending: true })),
  ];
}

function withoutCredentials(profile: StoredProfile, status: "disconnected" | "reauth_required"): StoredProfile {
  // Keep the verified subject and registration through logout; email is only a label.
  const { credentials: _credentials, profileIdToken: _idToken, pendingRefresh: _pendingRefresh, grantId: _grantId, ...metadata } = profile;
  return { ...metadata, status, scopes: [], savedAt: new Date().toISOString() };
}

function pendingConnection(pending: PendingRegistration): StoredConnection {
  return { version: 1, clientId: pending.clientId, status: "disconnected", scopes: [], savedAt: pending.savedAt };
}

function hasAsciiControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    if (value.charCodeAt(i) < 0x20) return true;
  }
  return false;
}

function connectionLabel(saved: StoredState, requested?: string): string {
  const used = new Set([...saved.profiles, ...saved.pendingRegistrations].map((entry) => entry.label));
  if (requested !== undefined) {
    const label = requested.trim();
    if (!label || label.length > 100 || hasAsciiControlChar(label)) throw new ChatGPTError("invalid_config", "Use a connection label between 1 and 100 characters.");
    if (!used.has(label)) return label;
    for (let number = 2; ; number++) if (!used.has(`${label} (${number})`)) return `${label} (${number})`;
  }
  for (let number = 1; ; number++) if (!used.has(`Connection ${number}`)) return `Connection ${number}`;
}

function computeGrantFingerprint(profile: StoredProfile): string {
  return createHash("sha256")
    .update(JSON.stringify([profile.id, profile.clientId, profile.subject, profile.grantId, [...profile.scopes].sort()]))
    .digest("hex");
}

/** Create one instance in your local runtime; expose only safe methods over your app's IPC. */
export function createChatGPT(config: ChatGPTConfig): ChatGPTClient {
  if (!config.appName.trim() || config.appName.length > 120 || hasAsciiControlChar(config.appName)) throw new ChatGPTError("invalid_config", "Provide a short, human-readable app name.");
  if (!/^[a-z0-9][a-z0-9._-]{0,99}$/.test(config.appId)) throw new ChatGPTError("invalid_config", "Use a stable app ID containing lowercase letters, digits, dots, underscores, or hyphens.");
  if (!Number.isInteger(config.redirectPort) || config.redirectPort < 0 || config.redirectPort > 65535) throw new ChatGPTError("invalid_config", "Provide a valid loopback redirect port, or 0 to select an available port.");
  if (config.storageDir && !isAbsolute(config.storageDir)) throw new ChatGPTError("invalid_config", "ChatGPT storageDir must be an absolute path.");
  if (config.sendHostId !== undefined && typeof config.sendHostId !== "boolean") throw new ChatGPTError("invalid_config", "sendHostId must be a boolean enabled only for a compatible authorization deployment.");
  const fetchImpl = config.fetch ?? fetch;
  const authTimeoutMs = config.authorizationTimeoutMs ?? 10 * 60_000;
  const store = new ConnectionStore(config.storageDir ?? join(homedir(), ".config", config.appId), config.credentialEncryption);
  const subscribers = new Set<(state: SessionState) => void>();
  const requests = new Map<AbortController, string | undefined>();
  const activeRefreshes = new Map<string, { grantId?: string; promise: Promise<{ accessToken: string; session: SessionState }> }>();
  let state: SessionState = { status: "disconnected", sharing: false };
  let pendingSignIn: AbortController | undefined;
  let changingProfile = false;
  let epoch = 0;
  const snapshot = () => structuredClone(state);
  const publish = (value: SessionState) => {
    state = value;
    for (const listener of subscribers) {
      try { listener(snapshot()); } catch { /* Subscribers cannot interrupt credential persistence. */ }
    }
    return snapshot();
  };
  const read = () => store.withLock(async () => (await store.read()) ?? emptyState());
  const cancelRequests = () => { epoch++; for (const request of requests.keys()) request.abort(); };
  const assertIdle = () => {
    if (pendingSignIn || changingProfile) throw new ChatGPTError("connection_busy", "Finish the connection change before continuing.");
  };

  const refreshProfileCredentials = async (initialProfile: StoredProfile): Promise<{ accessToken: string; session: SessionState }> => {
    const startedGrantId = initialProfile.grantId;
    const key = initialProfile.id;
    const existing = activeRefreshes.get(key);
    if (existing && existing.grantId === startedGrantId) {
      return existing.promise;
    }
    const promise = store.withRefreshLock(key, async () => {
      // A second Host may already have rotated and saved these credentials.
      const latest = await readRequestCredentials(undefined, key, initialProfile);
      if (latest.kind === "ready") return latest;
      try {
        // Finish and persist rotation even if the calling request is cancelled.
        // The network call holds only the profile refresh lock, so sign-in and removal can proceed.
        const refreshed = await refreshConnection(latest.profile, AbortSignal.timeout(60_000), async (rotation) => {
          await store.withLock(async () => {
            const latest = (await store.read()) ?? emptyState();
            const current = latest.profiles.find((entry) => entry.id === initialProfile.id);
            if (!current || current.grantId !== startedGrantId) {
              throw new ChatGPTError("authorization_changed", "The selected ChatGPT authorization was replaced.");
            }
            const nextProfile: StoredProfile = { ...current, pendingRefresh: rotation, savedAt: new Date().toISOString() };
            latest.profiles = latest.profiles.map((entry) => entry.id === nextProfile.id ? nextProfile : entry);
            await store.write(latest);
          });
        }, fetchImpl);

        return await store.withLock(async () => {
          const latest = (await store.read()) ?? emptyState();
          const current = latest.profiles.find((entry) => entry.id === initialProfile.id);
          if (!current || current.grantId !== startedGrantId) {
            throw new ChatGPTError("authorization_changed", "The selected ChatGPT authorization was replaced.");
          }
          const updated: StoredProfile = {
            ...refreshed,
            id: current.id,
            label: current.label,
            grantId: current.grantId,
            ...(current.requiresNewRegistration ? { requiresNewRegistration: true } : {}),
          };
          latest.profiles = latest.profiles.map((entry) => entry.id === updated.id ? updated : entry);
          await store.write(latest);
          if (updated.credentials && updated.credentials.expiresAt <= Date.now()) {
            throw new ChatGPTError("refresh_not_ready", "Your ChatGPT connection was recovered. Try the request again to renew it.", true);
          }
          if (!updated.scopes.includes(SHARING_SCOPE)) {
            throw new ChatGPTError("sharing_not_enabled", "You are signed in, but token sharing is disabled. Enable token sharing in your account settings to continue.");
          }
          if (!updated.credentials) {
            throw new ChatGPTError("sign_in_required", "Your ChatGPT connection has no usable credentials. Sign in again.");
          }
          return { accessToken: updated.credentials.accessToken, session: safeSession(latest) };
        });
      } catch (error) {
        const typed = asError(error);
        if (typed.code !== "authorization_changed") {
          const superseded = await store.withLock(async () => {
            const latest = (await store.read()) ?? emptyState();
            const current = latest.profiles.find((entry) => entry.id === initialProfile.id);
            if (!current || current.grantId !== startedGrantId) return true;
            if (requiresReauthentication(typed) || ["invalid_id_token", "invalid_token_response", "account_mismatch"].includes(typed.code)) {
              const invalid = withoutCredentials(current, "reauth_required");
              latest.profiles = latest.profiles.map((entry) => entry.id === invalid.id ? invalid : entry);
              await store.write(latest);
            }
            return false;
          }).catch(() => false);
          if (superseded) {
            throw new ChatGPTError("authorization_changed", "The selected ChatGPT authorization was replaced.");
          }
        }
        throw typed;
      }
    });

    const entry = { grantId: startedGrantId, promise };
    activeRefreshes.set(key, entry);
    const cleanup = () => {
      if (activeRefreshes.get(key) === entry) activeRefreshes.delete(key);
    };
    promise.then(cleanup, cleanup);
    return promise;
  };

  const readRequestCredentials = (signal?: AbortSignal, profileId?: string, previous?: StoredProfile) =>
    store.withLock(async () => {
      const saved = (await store.read()) ?? emptyState();
      const profile = selectedProfile(saved, profileId);
      if (previous && (!profile || profile.grantId !== previous.grantId)) {
        throw new ChatGPTError("authorization_changed", "The selected ChatGPT authorization was replaced.");
      }
      if (!profile || profile.status !== "connected") throw new ChatGPTError("sign_in_required", "Sign in with ChatGPT to continue.");
      if (!profile.scopes.includes(SHARING_SCOPE)) throw new ChatGPTError("sharing_not_enabled", "You are signed in, but token sharing is disabled. Enable token sharing in your account settings to continue.");
      if (!profile.credentials) throw new ChatGPTError("sign_in_required", "Your ChatGPT connection has no usable credentials. Sign in again.");
      const refreshed = previous?.credentials && (
        profile.credentials.refreshToken !== previous.credentials.refreshToken ||
        profile.credentials.accessToken !== previous.credentials.accessToken ||
        profile.credentials.expiresAt !== previous.credentials.expiresAt
      );
      const now = Date.now();
      const needsRefresh = Boolean(profile.pendingRefresh) || profile.credentials.expiresAt <= now + (refreshed ? 0 : 60_000);
      if (!needsRefresh) {
        return { kind: "ready" as const, accessToken: profile.credentials.accessToken, session: safeSession(saved) };
      }
      const earliest = profile.credentials.earliestRefreshAt;
      const earliestMs = typeof earliest === "number"
        ? (earliest > 1e11 ? earliest : earliest * 1000)
        : typeof earliest === "string"
          ? Date.parse(earliest)
          : 0;
      if (profile.pendingRefresh || earliestMs <= now || !Number.isFinite(earliestMs)) {
        return { kind: "refresh" as const, profile: structuredClone(profile) };
      }
      if (profile.credentials.expiresAt <= now) {
        throw new ChatGPTError("refresh_not_ready", "Your ChatGPT connection cannot refresh yet. Try again shortly.", true);
      }
      return { kind: "ready" as const, accessToken: profile.credentials.accessToken, session: safeSession(saved) };
    }, signal);

  const credentialsForRequest = async (signal: AbortSignal, profileId?: string) => {
    const initial = await readRequestCredentials(signal, profileId);
    if (initial.kind === "ready") {
      return { accessToken: initial.accessToken, session: initial.session };
    }
    signal.throwIfAborted();
    return refreshProfileCredentials(initial.profile);
  };

  async function authenticated<T>(
    operation: (accessToken: string, signal: AbortSignal) => Promise<T>,
    callerSignal?: AbortSignal,
    profileId?: string,
  ): Promise<T> {
    assertIdle();
    const controller = new AbortController();
    requests.set(controller, profileId);
    const signal = callerSignal ? AbortSignal.any([callerSignal, controller.signal]) : controller.signal;
    const currentEpoch = epoch;
    try {
      const connection = await credentialsForRequest(signal, profileId);
      signal.throwIfAborted();
      if (currentEpoch !== epoch) throw new ChatGPTError("cancelled", "The request was cancelled.");
      publish(connection.session);
      const result = await operation(connection.accessToken, signal);
      signal.throwIfAborted();
      return result;
    } catch (error) {
      const typed = asError(error);
      if (typed.code !== "cancelled" && currentEpoch === epoch) {
        // HTTP authorization failures alone do not establish that OAuth was revoked.
        const saved = await read().catch(() => undefined);
        const activeId = saved?.activeProfileId ?? state.profileId;
        const targetsActiveProfile = profileId === undefined || profileId === activeId;
        if (targetsActiveProfile) {
          publish({ ...(saved ? safeSession(saved) : state), error: typed.toJSON() });
        } else if (saved) {
          publish(safeSession(saved));
        }
      }
      throw typed;
    } finally {
      requests.delete(controller);
    }
  }

  async function endSession(id: string | undefined, forget: boolean): Promise<"revoked" | "unconfirmed" | "no-local-session"> {
    if (changingProfile || (forget && pendingSignIn)) throw new ChatGPTError("connection_busy", "A connection change is already in progress.");
    changingProfile = true;
    try {
      if (forget) {
        for (const [controller, target] of requests) {
          if ((target ?? state.profileId) === id) controller.abort();
        }
      } else {
        cancelRequests();
        pendingSignIn?.abort();
      }
      const target = id ?? state.profileId;
      if (target) await activeRefreshes.get(target)?.promise.catch(() => undefined);
      let revocation: "revoked" | "unconfirmed" | "no-local-session" = "no-local-session";
      const saved = await store.withLock(async () => {
        const latest = (await store.read()) ?? emptyState();
        const profile = selectedProfile(latest, id);
        if (profile?.credentials || profile?.pendingRefresh) {
          try { await revokeConnection(profile, fetchImpl); revocation = "revoked"; }
          catch { revocation = "unconfirmed"; }
        }
        if (forget) {
          if (!profile && !latest.pendingRegistrations.some(entry => entry.id === id)) return latest;
          latest.profiles = latest.profiles.filter(entry => entry.id !== id);
          latest.pendingRegistrations = latest.pendingRegistrations.filter(entry => entry.id !== id);
          if (latest.activeProfileId === id) delete latest.activeProfileId;
        } else if (profile) {
          latest.profiles = latest.profiles.map(entry => entry.id === profile.id ? withoutCredentials(profile, "disconnected") : entry);
        } else return latest;
        await store.write(latest);
        return latest;
      });
      publish(safeSession(saved));
      return revocation;
    } finally { changingProfile = false; }
  }

  return {
    async signIn(options = {}) {
      assertIdle();
      if (options.newProfile && options.profileId) throw new ChatGPTError("invalid_config", "Choose either a new profile or a saved profile.");
      const controller = new AbortController();
      pendingSignIn = controller;
      cancelRequests();
      const operation = epoch;
      const signals = [controller.signal, AbortSignal.timeout(authTimeoutMs)];
      if (options.signal) signals.push(options.signal);
      const signal = AbortSignal.any(signals);
      const assertCurrent = () => {
        signal.throwIfAborted();
        if (operation !== epoch) throw new ChatGPTError("cancelled", "Sign-in was cancelled.");
      };
      publish({ ...state, status: "connecting", error: undefined });
      try {
        const prepared = await store.withLock(async () => {
          // An unreadable file may contain recoverable credentials. Never reset it
          // merely because a key is unavailable or decryption/parsing failed.
          const saved = (await store.read()) ?? emptyState();
          const id = (!options.newProfile ? options.profileId ?? saved.activeProfileId : undefined) ?? randomUUID();
          const profile = saved.profiles.find((entry) => entry.id === id);
          const pending = saved.pendingRegistrations.find((entry) => entry.id === id);
          if (options.profileId && !profile && !pending) throw new ChatGPTError("profile_not_found", "The saved ChatGPT profile could not be found.");
          if (profile?.requiresNewRegistration) throw new ChatGPTError("registration_upgrade_required", "This connection was registered with the older localhost callback. Add an account to register the new 127.0.0.1 callback. Your existing connection is preserved.");
          const label = profile?.label ?? pending?.label ?? connectionLabel(saved, options.label);
          // Persist the runtime identity before any browser authorization, including cancelled attempts.
          const hostId = await store.getHostId();
          return { id, label, profile, previous: profile ?? (pending ? pendingConnection(pending) : undefined), hostId, activeProfileId: saved.activeProfileId };
        }, signal);
        let previous = prepared.previous;
        let issuedClientId = previous?.clientId;
        let registrationSaved = Boolean(previous);
        let record: StoredConnection | undefined;
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            record = await authorize(config, previous, prepared.hostId, signal, {
              reconsent: options.reconsent,
              onExchanging: options.onExchanging,
              onRegistration: async (clientId) => {
                issuedClientId = clientId;
                await store.withLock(async () => {
                  assertCurrent();
                  const saved = (await store.read()) ?? emptyState();
                  const existing = saved.profiles.find((entry) => entry.id === prepared.id);
                  if (existing) {
                    if (!prepared.profile || existing.clientId !== clientId || existing.savedAt !== prepared.profile.savedAt ||
                        existing.credentials?.accessToken !== prepared.profile.credentials?.accessToken) {
                      throw new ChatGPTError("connection_changed", "The selected ChatGPT connection changed during sign-in. Try again.");
                    }
                    return;
                  }
                  if (prepared.profile) throw new ChatGPTError("connection_changed", "The selected ChatGPT connection changed during sign-in. Try again.");
                  const pending = saved.pendingRegistrations.find((entry) => entry.id === prepared.id);
                  if (pending && pending.clientId !== clientId) throw new ChatGPTError("connection_changed", "The pending registration changed. Select the profile and try again.");
                  if (!pending) {
                    if (registrationSaved) throw new ChatGPTError("connection_changed", "The pending ChatGPT registration was removed.");
                    saved.pendingRegistrations.push({ id: prepared.id, label: connectionLabel(saved, prepared.label), clientId, savedAt: new Date().toISOString() });
                    await store.write(saved);
                  }
                  registrationSaved = true;
                }, signal);
              },
            });
            break;
          } catch (error) {
            const typed = asError(error);
            if (typed.code !== "invalid_grant" || attempt !== 0 || !issuedClientId) throw typed;
            // A used/expired code starts a fresh OAuth attempt, never a new registration.
            previous ??= pendingConnection({ id: prepared.id, label: prepared.label, clientId: issuedClientId, savedAt: new Date().toISOString() });
          }
        }
        if (!record) throw new ChatGPTError("sign_in_failed", "ChatGPT sign-in could not be completed.");
        const result = record;
        const saved = await store.withLock(async () => {
          assertCurrent();
          const latest = (await store.read()) ?? emptyState();
          const current = latest.profiles.find((entry) => entry.id === prepared.id);
          if (latest.activeProfileId !== prepared.activeProfileId ||
              (prepared.profile && (!current || current.savedAt !== prepared.profile.savedAt || current.credentials?.accessToken !== prepared.profile.credentials?.accessToken))) {
            throw new ChatGPTError("connection_changed", "The selected ChatGPT connection changed during sign-in. Try again.");
          }
          const pending = latest.pendingRegistrations.find((entry) => entry.id === prepared.id);
          if (!current && pending?.clientId !== result.clientId) throw new ChatGPTError("connection_changed", "The pending ChatGPT registration changed. Try again.");
          const profile: StoredProfile = { ...result, id: prepared.id, label: current?.label ?? pending?.label ?? prepared.label };
          latest.profiles = [...latest.profiles.filter((entry) => entry.id !== profile.id), profile];
          latest.pendingRegistrations = latest.pendingRegistrations.filter((entry) => entry.id !== profile.id);
          latest.activeProfileId = profile.id;
          await store.write(latest);
          return latest;
        }, signal).catch(async (error: unknown) => {
          // Another host can forget the registration while this callback is exchanging its code.
          if (error instanceof ChatGPTError && error.code === "connection_changed") {
            await revokeConnection(result, fetchImpl).catch(() => undefined);
          }
          throw error;
        });
        return publish(safeSession(saved));
      } catch (error) {
        const typed = asError(error);
        if (operation === epoch) {
          const saved = await read().catch(() => emptyState());
          publish({ ...safeSession(saved), ...(typed.code !== "cancelled" ? { error: typed.toJSON() } : {}) });
        }
        throw typed;
      } finally {
        if (pendingSignIn === controller) pendingSignIn = undefined;
      }
    },

    cancelSignIn() { pendingSignIn?.abort(); },

    async getSession() {
      if (pendingSignIn || changingProfile) return snapshot();
      try {
        const next = safeSession(await read());
        return publish({ ...next, ...(state.profileId === next.profileId && state.error ? { error: state.error } : {}) });
      } catch (error) {
        return publish({ status: "reauth_required", sharing: false, error: asError(error).toJSON() });
      }
    },

    async listProfiles() { return safeProfiles(await read()); },
    async getAccounts() {
      const saved = await read();
      return { profiles: safeProfiles(saved), activeProfileId: saved.activeProfileId };
    },

    async selectProfile(id) {
      assertIdle();
      changingProfile = true;
      cancelRequests();
      try {
        const saved = await store.withLock(async () => {
          const latest = (await store.read()) ?? emptyState();
          if (!latest.profiles.some((entry) => entry.id === id)) throw new ChatGPTError("profile_not_found", "The saved ChatGPT profile could not be found.");
          latest.activeProfileId = id;
          await store.write(latest);
          return latest;
        });
        return publish(safeSession(saved));
      } finally { changingProfile = false; }
    },

    subscribe(listener) {
      subscribers.add(listener);
      listener(snapshot());
      return () => { subscribers.delete(listener); };
    },

    async disconnect(profileId?: string) {
      if (await endSession(profileId, false) === "unconfirmed") {
        const error = new ChatGPTError("revocation_failed", "Local credentials were removed, but remote disconnection could not be confirmed. Disconnect the app in ChatGPT Settings.", true);
        publish({ ...state, error: error.toJSON() });
        throw error;
      }
    },
    removeProfile(id) {
      if (!id) throw new ChatGPTError("invalid_config", "Select a ChatGPT registration to remove.");
      return endSession(id, true);
    },

    async getGrantFingerprint(profileId?: string) {
      return store.withLock(async () => {
        const saved = (await store.read()) ?? emptyState();
        const profile = selectedProfile(saved, profileId);
        if (!profile) throw new ChatGPTError("profile_not_found", "The saved ChatGPT profile could not be found.");
        if (profile.status !== "connected" || !profile.credentials) {
          throw new ChatGPTError("sign_in_required", "Sign in with ChatGPT to continue.");
        }
        if (!profile.scopes.includes(SHARING_SCOPE)) {
          throw new ChatGPTError("sharing_not_enabled", "You are signed in, but token sharing is disabled. Enable token sharing in your account settings to continue.");
        }
        if (!profile.grantId) {
          const updated: StoredProfile = { ...profile, grantId: randomUUID() };
          saved.profiles = saved.profiles.map((entry) => entry.id === updated.id ? updated : entry);
          await store.write(saved);
          return computeGrantFingerprint(updated);
        }
        return computeGrantFingerprint(profile);
      });
    },

    async listModels(options = {}) {
      return authenticated((accessToken, signal) => listModels(accessToken, signal, fetchImpl), options.signal, options.profileId);
    },

    async streamResponse(options) {
      if (!options.model.trim()) throw new ChatGPTError("invalid_request", "Choose a model before starting a request.");
      return authenticated((accessToken, signal) => streamResponse(accessToken, options, signal, fetchImpl), options.signal, options.profileId);
    },
  };
}
