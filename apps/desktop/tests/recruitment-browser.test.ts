import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import type { BrowserWindow, Rectangle, Session, WebContentsView, WebContentsViewConstructorOptions } from "electron";
import { createRecruitmentBrowserHost } from "../src/main/recruitment-browser.js";

type Request = { url: string; resourceType: string; webContentsId: number };

class FakeSession extends EventEmitter {
  checkPermission?: () => boolean;
  requestPermission?: (source: unknown, permission: string, respond: (allowed: boolean) => void) => void;
  beforeRequest?: (request: Request, respond: (value: { cancel: boolean }) => void) => void;
  flushCount = 0;
  storageFlushCount = 0;
  clearCount = 0;
  closeConnections = 0;
  proxyOptions: unknown[] = [];
  cookies = { flushStore: async () => { this.flushCount++; } };
  webRequest = { onBeforeRequest: (handler: NonNullable<FakeSession["beforeRequest"]>) => { this.beforeRequest = handler; } };
  setPermissionCheckHandler(handler: NonNullable<FakeSession["checkPermission"]>) { this.checkPermission = handler; }
  setPermissionRequestHandler(handler: NonNullable<FakeSession["requestPermission"]>) { this.requestPermission = handler; }
  async setProxy(config: unknown) { this.proxyOptions.push(config); }
  flushStorageData() { this.storageFlushCount++; }
  async clearData() { this.clearCount++; }
  async closeAllConnections() { this.closeConnections++; }
  permits(url: string, resourceType: string, webContentsId: number) {
    let allowed: boolean | undefined;
    this.beforeRequest?.({ url, resourceType, webContentsId }, result => { allowed = !result.cancel; });
    return allowed;
  }
}

class FakeContents extends EventEmitter {
  private static counter = 0;
  id = ++FakeContents.counter;
  url = "about:blank";
  loading = false;
  destroyed = false;
  muted = false;
  title = "公开职位";
  navigations: string[] = [];
  evaluations = 0;
  onEvaluate = async () => ({ html: "<main>职位</main>" });
  popup?: (input: { url: string }) => { action: string };
  async loadURL(url: string) {
    this.navigations.push(url);
    this.loading = true;
    this.emit("did-start-navigation", { url, isMainFrame: true, isSameDocument: false });
  }
  ready(url = this.navigations.at(-1)!) {
    this.url = url;
    this.loading = false;
    this.emit("did-navigate", {}, url, 200);
  }
  getURL() { return this.url; }
  getTitle() { return this.title; }
  isLoadingMainFrame() { return this.loading; }
  isDestroyed() { return this.destroyed; }
  setAudioMuted(value: boolean) { this.muted = value; }
  setWindowOpenHandler(handler: FakeContents["popup"]) { this.popup = handler; }
  focus() { /* Test attachment independently of OS window focus. */ }
  close() {
    this.destroyed = true;
    this.emit("destroyed");
  }
  async executeJavaScriptInIsolatedWorld(world: number, sources: { code: string }[]) {
    this.evaluations++;
    assert.equal(world, 1001);
    assert.deepEqual(sources, [{ code: "fixed-visible-job-reader" }]);
    return this.onEvaluate();
  }
}

class FakeView {
  webContents = new FakeContents();
  bounds?: Rectangle;
  constructor(readonly options: WebContentsViewConstructorOptions) {}
  setBounds(bounds: Rectangle) { this.bounds = bounds; }
}

class FakeWindow extends EventEmitter {
  attached: FakeView[] = [];
  contentView = {
    addChildView: (view: FakeView) => this.attached.push(view),
    removeChildView: (view: FakeView) => { this.attached = this.attached.filter(child => child !== view); },
  };
  isDestroyed() { return false; }
  getContentBounds() { return { x: 0, y: 0, width: 1200, height: 800 }; }
}

function setup() {
  const window = new FakeWindow();
  const sessions = new Map<string, FakeSession>();
  const views: FakeView[] = [];
  const host = createRecruitmentBrowserHost({
    getWindow: () => window as unknown as BrowserWindow,
    electron: {
      fromPartition: key => {
        assert.match(key, /^persist:betterme-recruitment-[a-f0-9]{64}$/);
        const session = new FakeSession();
        assert.equal(sessions.has(key), false);
        sessions.set(key, session);
        return session as unknown as Session;
      },
      createView: options => {
        const view = new FakeView(options);
        views.push(view);
        return view as unknown as WebContentsView;
      },
    },
  });
  return { window, sessions, views, host };
}

const BOSS = "https://www.zhipin.com/web/geek/job?query=C%23";
const JOB51 = "https://we.51job.com/pc/search?keyword=C%23";
const IDS = ["first-boss-search", "second-boss-search", "same-platform-user2", "first-51job-search"] as const;
const snapshot = (id: string) => ({ op: "snapshot", id, script: "fixed-visible-job-reader" });

test("embedded searches are background by default and share only the same owner's platform session", async () => {
  const f = setup();
  await f.host.dispatch({ op: "open", owner: "owner-a", platform: "BOSS直聘", id: IDS[0], url: BOSS });
  await f.host.dispatch({ op: "open", owner: "owner-a", platform: "BOSS直聘", id: IDS[1], url: BOSS });
  await f.host.dispatch({ op: "open", owner: "owner-b", platform: "BOSS直聘", id: IDS[2], url: BOSS });
  await f.host.dispatch({ op: "open", owner: "owner-a", platform: "51JOB", id: IDS[3], url: JOB51 });
  assert.equal(f.sessions.size, 3);
  assert.equal(f.window.attached.length, 0);
  const [a, b, c, d] = f.views;
  assert.ok(a && b && c && d);
  assert.equal(a.options.webPreferences?.session, b.options.webPreferences?.session);
  assert.notEqual(a.options.webPreferences?.session, c.options.webPreferences?.session);
  assert.notEqual(a.options.webPreferences?.session, d.options.webPreferences?.session);
  assert.deepEqual(a.options.webPreferences, { session: a.options.webPreferences?.session, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true });
  assert.equal(a.webContents.muted, true);
  assert.deepEqual(a.bounds, { x: 0, y: 0, width: 1280, height: 900 });

  await f.host.dispatch({ op: "show", id: IDS[0] });
  assert.deepEqual(f.window.attached, [a]);
  await f.host.dispatch({ op: "show", id: IDS[3], bounds: { x: 900, y: 150, width: 800, height: 1000 } });
  assert.deepEqual(f.window.attached, [d]);
  assert.deepEqual(d.bounds, { x: 900, y: 150, width: 300, height: 650 });
  await f.host.dispatch({ op: "hide", id: IDS[0] });
  assert.deepEqual(f.window.attached, [d]);
  await f.host.dispatch({ op: "hide", id: IDS[3] });
  assert.deepEqual(f.window.attached, []);
  assert.equal(d.webContents.destroyed, false);
  assert.equal((d.options.webPreferences?.session as unknown as FakeSession).flushCount, 1);
  assert.equal((d.options.webPreferences?.session as unknown as FakeSession).storageFlushCount, 1);
  await f.host.dispatch({ op: "resize", id: IDS[3], bounds: { x: 10, y: 10, width: 400, height: 300 } });
  assert.deepEqual(f.window.attached, [], "A late size update does not reopen the authorization view");

  await f.host.dispatch({ op: "disconnect", owner: "owner-a", platform: "BOSS直聘" });
  assert.equal(a.webContents.destroyed, true);
  assert.equal(b.webContents.destroyed, true);
  assert.equal(c.webContents.destroyed, false);
  assert.equal(d.webContents.destroyed, false);
  assert.deepEqual([...f.sessions.values()].map(session => session.clearCount), [1, 0, 0]);
  assert.deepEqual([...f.sessions.values()].map(session => session.closeConnections), [1, 0, 0]);
  await f.host.closeAll();
  assert.ok(f.views.every(view => view.webContents.destroyed));
  assert.ok([...f.sessions.values()].every(session => session.storageFlushCount === session.flushCount));
});

test("exact HTTPS navigation, provider assets, and same-view auth stay isolated", async () => {
  const f = setup();
  const open = { op: "open", owner: "local", platform: "51JOB", id: IDS[3], url: JOB51, proxyUrl: "http://127.0.0.1:7890" };
  for (const url of ["http://localhost/", "https://we.51job.com.evil.test/", "https://member@we.51job.com/", "https://www.zhipin.com/"]) {
    await assert.rejects(f.host.dispatch({ ...open, url }), /地址无效/);
  }
  assert.equal(f.views.length, 0);
  assert.deepEqual(await f.host.dispatch(open), { url: "", title: "", loading: true, state: "loading" });
  const [view] = f.views;
  const [session] = [...f.sessions.values()];
  assert.ok(view && session);
  const contents = view.webContents;
  assert.deepEqual(session.proxyOptions, [{ mode: "fixed_servers", proxyRules: "http://127.0.0.1:7890", proxyBypassRules: "<-loopback>" }]);
  assert.equal(session.checkPermission?.(), false);
  session.requestPermission?.({}, "camera", allowed => assert.equal(allowed, false));
  assert.equal(session.permits("https://fecdn.51jobcdn.com/we/static/app.js", "script", contents.id), true);
  assert.equal(session.permits("https://graph.example.test/login", "subFrame", contents.id), false);
  assert.equal(session.permits("https://fecdn.51jobcdn.com/a.js", "mainFrame", 0), false);
  assert.equal(session.permits("file:///tmp/job.html", "script", contents.id), false);
  assert.equal(session.permits("https://open.weixin.qq.com/connect/qrconnect?state=private", "subFrame", contents.id), true);
  assert.equal(session.permits("https://open.weixin.qq.com/unrelated", "subFrame", contents.id), false);
  assert.equal(session.permits("https://open.weixin.qq.com/connect/qrconnect?state=private", "mainFrame", contents.id), false);

  contents.ready();
  assert.deepEqual(await f.host.dispatch(snapshot(IDS[3])), {
    url: JOB51, title: "公开职位", loading: false, state: "ready", httpStatus: 200, snapshot: { html: "<main>职位</main>" },
  });
  await f.host.dispatch({ op: "show", id: IDS[3] });
  assert.equal(contents.popup?.({ url: "https://accounts.other.test/" }).action, "deny");
  assert.deepEqual(contents.navigations, [JOB51]);
  const auth = "https://open.weixin.qq.com/connect/qrconnect?state=private";
  assert.equal(contents.popup?.({ url: auth }).action, "deny");
  await Promise.resolve();
  assert.deepEqual(contents.navigations, [JOB51, auth]);
  contents.ready();
  assert.deepEqual(await f.host.dispatch(snapshot(IDS[3])), {
    url: "https://open.weixin.qq.com/connect/qrconnect", title: "", loading: false, state: "ready", httpStatus: 200, gate: "login_required",
  });
  assert.equal(contents.evaluations, 1);

  let prevented = false;
  contents.emit("will-redirect", { url: "https://other.test/oauth?state=private", isMainFrame: true, preventDefault: () => { prevented = true; } });
  assert.equal(prevented, true);
  const blocked = await f.host.dispatch(snapshot(IDS[3]));
  assert.equal((blocked as { blockedUrl: string }).blockedUrl, "https://other.test/oauth");
  assert.equal((blocked as { state: string }).state, "blocked");
  assert.equal(contents.evaluations, 1);
  await f.host.closeAll();
});

test("a main document change during snapshot never publishes the previous visible response", async () => {
  const f = setup();
  const id = IDS[0];
  await f.host.dispatch({ op: "open", owner: "local", platform: "BOSS直聘", id, url: BOSS });
  const view = f.views[0]!;
  view.webContents.ready();
  view.webContents.onEvaluate = async () => {
    const next = BOSS + "&page=2";
    await view.webContents.loadURL(next);
    view.webContents.ready(next);
    return { html: "<main>旧卡片</main>" };
  };
  const changed = await f.host.dispatch(snapshot(id));
  assert.deepEqual(changed, { url: BOSS + "&page=2", title: "公开职位", loading: true, state: "loading", httpStatus: 200 });
  await f.host.closeAll();
});

test("explicit search restore uses the owned original URL and preserves a verification page", async () => {
  const f = setup(), id = IDS[0];
  await f.host.dispatch({ op: "open", owner: "local", platform: "BOSS直聘", id, url: BOSS, searchPage: true });
  const contents = f.views[0]!.webContents;
  contents.ready("https://www.zhipin.com/web/common/security-check.html");
  await assert.rejects(f.host.dispatch({ op: "restore-search", id }), /不能恢复搜索/);
  assert.deepEqual(contents.navigations, [BOSS]);
  contents.ready("https://www.zhipin.com/web/user/");
  await f.host.dispatch({ op: "restore-search", id, url: "https://www.zhipin.com/other" });
  assert.deepEqual(contents.navigations, [BOSS, BOSS]);
  assert.equal(f.views.length, 1);
  await f.host.closeAll();
});
