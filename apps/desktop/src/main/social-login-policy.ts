export type LoginResult = "login" | "link" | "manage" | "cancelled" | "failed";
type Login = { url: URL; callback: URL; workspace: string; state: string };
export const callbackPath = "/api/v1/agent/identity/oidc/callback";
const loopback = (url: URL) => ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) || url.hostname.endsWith(".localhost");
const safeUrl = (url: URL) => !url.username && !url.password && (url.protocol === "https:" || url.protocol === "http:" && loopback(url));
const single = (params: URLSearchParams, name: string) => params.getAll(name).length === 1 ? params.get(name) : null;

/** The broker origin is read independently from the local Host, never supplied by IPC. */
export function parseLogin(input: unknown, issuer: unknown, workspace: string): Login | undefined {
  if (typeof input !== "string" || input.length > 8192) return;
  try {
    const url = new URL(input), params = url.searchParams, state = single(params, "state");
    const callback = new URL(single(params, "redirect_uri") ?? "");
    if (!safeUrl(url) || url.origin !== issuer || url.origin === workspace || url.hash ||
        !["/login/oauth/authorize", "/authorize"].includes(url.pathname) ||
        !state || !single(params, "client_id") || !single(params, "nonce") ||
        single(params, "response_type") !== "code" || !single(params, "code_challenge") || single(params, "code_challenge_method") !== "S256" ||
        !safeUrl(callback) || callback.pathname !== callbackPath || callback.search || callback.hash) return;
    return { url, callback, workspace, state };
  } catch { return; }
}

export function loginRequest(flow: Login, destination: string, mainFrame: boolean): "allow" | "block" | "complete" {
  try {
    const url = new URL(destination);
    if (!safeUrl(url)) return "block";
    if (url.origin === flow.callback.origin && url.pathname === callbackPath) {
      const params = url.searchParams;
      const outcome = params.has("error") ? !params.has("code") && single(params, "error") : single(params, "code");
      return mainFrame && !url.hash && url.href.length <= 8192 && single(params, "state") === flow.state && outcome ? "complete" : "block";
    }
    if (url.origin === flow.workspace || url.origin === flow.callback.origin && url.origin !== flow.url.origin) return "block";
    return url.origin === flow.url.origin || url.protocol === "https:" && !loopback(url) ? "allow" : "block";
  } catch { return "block"; }
}

export function loginResult(flow: Login, status: number, destination: string): LoginResult {
  if (status !== 303) return "failed";
  if (destination === flow.callback.origin + "/") return "login";
  if (destination === flow.callback.origin + "/?identity=linked") return "link";
  if (destination === flow.url.origin + "/account") return "manage";
  return "failed";
}
