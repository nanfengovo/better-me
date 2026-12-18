/** Placeholder sentinel for clients expecting a non-empty token string when gateway injects Bearer tokens server-side per session. */
export const SESSION_AUTH_TOKEN = "__better_me_session_auth__";

/** Supplied by this deployment's same-origin gateway, before the application module loads. */
export type RuntimeConnection = { origin: string }
  & ({ mode: "docker"; hostedSourceIds?: readonly string[] } | { mode: "desktop"; hostedSourceIds?: undefined })
  & (
    | { agentToken: string; jobToken: string; sessionAuth?: false }
    | { sessionAuth: true; agentToken?: undefined; jobToken?: undefined }
  );

const TOKEN_RE = /^[A-Za-z0-9_-]{43,128}$/;
const HOSTED_SOURCE_ID_RE = /^reviewed-[a-z0-9-]+-official$/;
const NO_HOSTED_SOURCES: readonly string[] = Object.freeze([]);

export function readRuntimeConnection(): RuntimeConnection | undefined {
  if (typeof window === "undefined") return undefined;
  const value: unknown = (window as Window & { __BETTER_ME_RUNTIME__?: unknown }).__BETTER_ME_RUNTIME__;
  if (!value || typeof value !== "object") return undefined;
  const config = value as Record<string, unknown>;
  try {
    const origin = new URL(String(config.origin));
    if (
      !["docker", "desktop"].includes(String(config.mode))
      || origin.origin !== window.location.origin
      || origin.href !== origin.origin + "/"
      || (origin.protocol !== "https:" && !(origin.protocol === "http:" && (["127.0.0.1", "localhost", "[::1]"].includes(origin.hostname) || origin.hostname.endsWith(".localhost"))))
    ) {
      return undefined;
    }
    if (config.sessionAuth === true) {
      if (config.agentToken !== undefined || config.jobToken !== undefined) return undefined;
    } else {
      if (config.sessionAuth !== undefined && config.sessionAuth !== false) return undefined;
      if (!["agentToken", "jobToken"].every(key => typeof config[key] === "string" && TOKEN_RE.test(config[key] as string))) return undefined;
    }
    const ids = config.hostedSourceIds;
    if (config.mode === "docker" && ids !== undefined &&
      (!Array.isArray(ids) || ids.length > 100 || !ids.every(id => typeof id === "string" && id.length <= 240 && HOSTED_SOURCE_ID_RE.test(id)))) {
      // Ignore an invalid presentation allowlist, never downgrade to an unhosted mode.
      return { ...config, hostedSourceIds: NO_HOSTED_SOURCES } as RuntimeConnection;
    }
    return config as RuntimeConnection;
  } catch { return undefined; }
}
