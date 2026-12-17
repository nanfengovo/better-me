/* eslint-disable @typescript-eslint/no-require-imports -- Electron test entry is bundled as CommonJS. */
const { app, BrowserWindow } = require("electron");
const { once } = require("node:events");
const assert = require("node:assert/strict");
const path = require("node:path");
const { installSocialLogin } = require("../src/main/social-login.ts");

const origin = process.argv.at(-1);
let step = "workspace";
app.dock?.hide();
app.whenReady().then(async () => {
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  const win = new BrowserWindow({ show: false, webPreferences: { preload: path.join(__dirname, "preload.cjs"), sandbox: true, contextIsolation: true } });
  installSocialLogin(win, origin);
  await win.loadURL(origin);
  const run = source => win.webContents.executeJavaScript(source);
  await run('window.api = async (route, data) => { const res = await fetch("/api/v1/agent/identity/" + route, { method: data ? "POST" : "GET", headers: { "Content-Type": "application/json", ...(window.owner ? {"X-BetterMe-Owner": window.owner} : {}) }, body: JSON.stringify(data) }); if (!res.ok) throw Error(route + "-" + res.status); return res.json(); }; true');
  async function authorize(payload, person, expected) {
    step = [payload.intent, payload.provider, person].join(" ");
    const created = once(app, "browser-window-created", { signal: AbortSignal.timeout(9000) });
    const result = run("window.api('oidc/start'," + JSON.stringify(payload) + ").then(r => window.desktopApi.authorizeIdentity(r.url))");
    const [, popup] = await created;
    const contents = popup.webContents;
    assert.notEqual(contents.session, win.webContents.session);
    await once(contents, "did-finish-load", { signal: AbortSignal.timeout(9000) });
    assert.equal(await contents.executeJavaScript("typeof window.desktopApi"), "undefined");
    assert.equal((await contents.session.cookies.get({ name: "betterme_session" })).length, 0);
    if (person === "close") popup.close();
    else {
      const account = expected === "manage" && once(contents, "did-finish-load", { signal: AbortSignal.timeout(9000) });
      await contents.executeJavaScript("document.querySelector('a[href$=\"person=" + person + "\"]').click()");
      if (account) {
        await account;
        assert.equal(new URL(contents.getURL()).pathname, "/account");
        popup.close();
      }
    }
    assert.equal(await result, expected);
    assert.equal(win.webContents.getURL(), origin + "/");
    console.log("Passed", step, expected);
  }
  const password = "synthetic-only-password-2026";
  const { principal } = await run("window.api('register'," + JSON.stringify({ username: "synthetic-user", displayName: "Fixture", password }) + ")");
  await run("window.owner=" + JSON.stringify(principal.id));
  await authorize({ intent: "link", provider: "wechat", password }, "alice", "link");
  assert.equal((await run("window.api('account')")).unifiedLinked, true);
  await authorize({ intent: "manage" }, "bob", "failed");
  await authorize({ intent: "manage" }, "alice", "manage");
  await run("window.api('sign-out', {})");
  await run("window.owner=null");
  await authorize({ intent: "login", provider: "qq" }, "close", "cancelled");
  await authorize({ intent: "login", provider: "wechat" }, "cancel", "cancelled");
  assert.equal((await run("window.api('session')")).principal, null);
  for (const provider of ["qq", "wechat"]) {
    await authorize({ intent: "login", provider }, "alice", "login");
    assert.equal((await run("window.api('session')")).principal.id, principal.id);
    await run("window.api('sign-out', {})");
  }
  step = "cross-site Web login";
  const webOrigin = origin.replace("127.0.0.1", "localhost");
  const browser = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, partition: "web-fixture" } });
  await browser.loadURL(webOrigin);
  const web = source => browser.webContents.executeJavaScript(source);
  const loaded = () => once(browser.webContents, "did-finish-load", { signal: AbortSignal.timeout(9000) });
  const page = loaded();
  await web(`fetch("/api/v1/agent/identity/oidc/start", {method: "POST", headers: {"Content-Type":"application/json"}, body: JSON.stringify({intent:"login",provider:"qq"})}).then(r=>r.json()).then(r=>location.assign(r.url))`);
  await page;
  const landing = loaded();
  await web(`document.querySelector('a[href$="person=alice"]').click()`);
  await landing;
  assert.equal(browser.webContents.getURL(), webOrigin + "/");
  assert.equal(await web("document.title"), "BetterMe · isolated identity test");
  assert.equal(await web('fetch("/api/v1/agent/identity/session").then(r=>r.json()).then(r=>r.principal.id)'), principal.id);
  console.log("Passed", step);
  app.exit(0);
}).catch(err => { console.log("Failed", step, err.name, err.code ?? ""); app.exit(1); });
