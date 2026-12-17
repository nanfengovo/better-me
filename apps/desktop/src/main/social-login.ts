import { randomUUID } from "node:crypto";
import { BrowserWindow, net, session } from "electron";
import { callbackPath, loginRequest, loginResult, parseLogin, type LoginResult } from "./social-login-policy.js";

type Login = NonNullable<ReturnType<typeof parseLogin>>;

/** Only the owning session has the Host's HttpOnly browser cookie. The registered
 * redirect may point at the Web installation, which has a different cookie jar.
 * Relay only the query to the local Host. Never follow its redirect in the shell. */
function complete(owner: Electron.Session, flow: Login, query: string, signal: AbortSignal): Promise<LoginResult> {
  return new Promise(resolve => {
    const request = net.request({
      session: owner, useSessionCookies: true, redirect: "manual",
      url: flow.workspace + callbackPath + query,
    });
    let settled = false;
    const stop = (result: LoginResult) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", abort);
      resolve(result);
      request.abort();
    };
    const abort = () => stop("failed");
    signal.addEventListener("abort", abort, { once: true });
    request.once("redirect", (status, _method, destination) => stop(loginResult(flow, status, destination)));
    request.once("response", abort);
    request.once("error", abort);
    request.end();
  });
}

function openLogin(win: BrowserWindow, flow: Login): Promise<LoginResult> {
  const parent = win.webContents, owner = parent.session;
  const isolated = session.fromPartition("betterme-login-" + randomUUID(), { cache: false });
  isolated.setPermissionCheckHandler(() => false);
  isolated.setPermissionRequestHandler((_contents, _permission, reply) => reply(false));
  isolated.on("will-download", event => event.preventDefault());
  const popup = new BrowserWindow({
    parent: win, modal: true, width: 800, height: 780, autoHideMenuBar: true,
    title: "BetterMe · 账号授权",
    webPreferences: { session: isolated, sandbox: true, contextIsolation: true, webSecurity: true,
      nodeIntegration: false, webviewTag: false, devTools: false, spellcheck: false },
  });
  const contents = popup.webContents;
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  contents.on("will-attach-webview", event => event.preventDefault());

  return new Promise(resolve => {
    const controller = new AbortController();
    let phase: "login" | "checking" | "manage" | "done" = "login";
    let timer = setTimeout(() => finish("failed"), 5 * 60_000);
    const cancel = () => finish(phase === "manage" ? "manage" : "cancelled");
    function finish(result: LoginResult) {
      if (phase === "done") return;
      const abandoned = phase === "login";
      phase = "done";
      clearTimeout(timer);
      controller.abort();
      win.off("closed", cancel);
      parent.off("did-start-navigation", onParentNavigation);
      try {
        isolated.webRequest.onBeforeRequest(null);
        if (!popup.isDestroyed()) popup.destroy();
      } finally {
        // Closing the window is a denial too. Consume only this state, never cancel a later sign-in.
        if (abandoned) {
          const query = "?" + new URLSearchParams({ state: flow.state, error: "access_denied" });
          void complete(owner, flow, query, AbortSignal.timeout(3000)).then(() => resolve(result), () => resolve(result));
        } else resolve(result);
        void isolated.clearStorageData().catch(() => undefined);
      }
    }
    function onParentNavigation(event: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>) {
      if (event.isMainFrame && !event.isSameDocument) cancel();
    }
    win.once("closed", cancel);
    parent.on("did-start-navigation", onParentNavigation);
    popup.once("closed", cancel);
    popup.on("close", event => { if (phase === "checking") event.preventDefault(); });
    contents.once("render-process-gone", () => finish("failed"));
    contents.on("did-fail-load", (_event, code, _reason, _url, main) => {
      if (main && code !== -3 && phase !== "checking") finish("failed");
    });
    async function verify(url: URL) {
      phase = "checking";
      clearTimeout(timer);
      timer = setTimeout(() => finish("failed"), 25_000);
      const result = await complete(owner, flow, url.search, controller.signal);
      if (controller.signal.aborted) return;
      if (result === "manage") {
        phase = "manage";
        clearTimeout(timer);
        await popup.loadURL(flow.url.origin + "/account");
      } else {
        finish(result === "failed" && url.searchParams.get("error") === "access_denied" ? "cancelled" : result);
      }
    }
    // Cover redirects, client-side navigation and subrequests. No callback is
    // ever sent to the Web listener, including on invalid state or cancellation.
    function intercept(url: string, main: boolean) {
      const action = loginRequest(flow, url, main);
      if (action === "allow") return false;
      if (phase === "login" && main) {
        if (action === "complete") void verify(new URL(url)).catch(() => finish("failed"));
        else queueMicrotask(() => finish("failed"));
      }
      return true;
    }
    contents.on("will-frame-navigate", event => { if (intercept(event.url, event.isMainFrame)) event.preventDefault(); });
    contents.on("will-redirect", event => { if (intercept(event.url, event.isMainFrame)) event.preventDefault(); });
    isolated.webRequest.onBeforeRequest((request, reply) => reply({ cancel: intercept(request.url, request.resourceType === "mainFrame") }));
    void popup.loadURL(flow.url.href).catch(() => { if (phase === "login") finish("failed"); });
  });
}

export function installSocialLogin(win: BrowserWindow, workspaceUrl: string, development = false) {
  const workspace = new URL(workspaceUrl), wc = win.webContents;
  let busy = false;
  wc.ipc.handle("desktop:authorize-identity", async (event, input: unknown): Promise<LoginResult> => {
    const frame = event.senderFrame;
    if (busy || win.isDestroyed() || event.sender !== wc || !frame || frame !== wc.mainFrame || frame.origin !== workspace.origin ||
        workspace.protocol !== "http:" || !["localhost", "127.0.0.1", "[::1]"].includes(workspace.hostname)) return "failed";
    busy = true;
    try {
      const response = await fetch(workspace.origin + "/api/v1/agent/identity/providers", {
        headers: { Origin: workspace.origin, ...(development ? { Authorization: "Bearer better-me-agent-token" } : {}) },
        redirect: "error", signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) return "failed";
      const catalog = await response.json() as { authorizeOrigin?: unknown; service?: unknown };
      const flow = parseLogin(input, catalog.authorizeOrigin, workspace.origin);
      if (!flow || catalog.service !== "ready" || win.isDestroyed() || frame !== wc.mainFrame || frame.origin !== workspace.origin) return "failed";
      return await openLogin(win, flow);
    } catch { return "failed"; }
    finally { busy = false; }
  });
}
