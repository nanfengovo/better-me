import assert from "node:assert/strict";
import test from "node:test";
import { chmod, link, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { provisionIdentityDeployment } from "../src/identity/bootstrap.js";
import { loadIdentityDeployment } from "../src/identity/deployment.js";
import { checkIdentityDeployment } from "../src/identity/deployment-check.js";
import { socialIdp } from "./fixtures/social-idp.js";

test("operator bootstrap is outside the repo, private, exclusive and starts with no claimed users or providers", async t => {
  const parent = await mkdtemp(join(tmpdir(), "betterme-identity-bootstrap-"));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const directory = join(parent, "new-identity");
  const input = { directory, issuer: "https://identity.example.invalid", publicOrigin: "https://workspace.example.invalid" };
  const result = await provisionIdentityDeployment(input);
  const privateText = await readFile(join(directory, "oidc.json"), "utf8");
  const oidc = JSON.parse(privateText);
  assert.equal(JSON.stringify(result).includes(oidc.clientSecret), false);
  assert.equal(oidc.callbackUrl, input.publicOrigin + "/api/v1/agent/identity/oidc/callback");
  const data = JSON.parse(await readFile(join(directory, "init_data.json"), "utf8"));
  assert.deepEqual(data.users, []); assert.deepEqual(data.providers, []);
  assert.deepEqual(data.applications[0].providers, []);
  assert.deepEqual(data.applications[0].redirectUris, [oidc.callbackUrl]);
  assert.ok(data.certs.every((cert: Record<string, unknown>) => cert.cryptoAlgorithm === "RS256" && !cert.privateKey));
  assert.match(await readFile(join(directory, "conf/app.conf"), "utf8"), /initDataNewOnly = true/);
  if (process.platform !== "win32") {
    assert.equal((await stat(directory)).mode & 0o777, 0o700);
    for (const file of ["oidc.json", "init_data.json", "bootstrap.private.json", "client-secret", "deployment.env", "conf/app.conf"]) assert.equal((await stat(join(directory, file))).mode & 0o777, 0o600);
  }
  await assert.rejects(provisionIdentityDeployment(input), /EEXIST/);
  assert.equal((await readFile(join(directory, "oidc.json"), "utf8")) === privateText, true);
  const repository = fileURLToPath(new URL("../../../", import.meta.url));
  await assert.rejects(provisionIdentityDeployment({ ...input, directory: join(repository, "must-not-create-private-auth") }), /outside_repository/);
});

const website = { clientId: "synthetic-app", clientSecret: "synthetic-social-secret" };
const publicSite = { issuer: "https://identity.example.com", publicOrigin: "https://workspace.example.com" };
test("social bootstrap only attaches requested website providers to the business application with explicit activation", async t => {
  const parent = await mkdtemp(join(tmpdir(), "betterme-social-bootstrap-"));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const socialConfig = join(parent, "social.json");
  await writeFile(socialConfig, JSON.stringify({
    qq: { ...website, canSignIn: true }, wechat: { clientId: "wxSynthetic", clientSecret: "wechat-synthetic-secret" },
  }), { mode: 0o600 });
  const directory = join(parent, "new-site");
  const input = { ...publicSite, directory, socialConfig };
  const result = await provisionIdentityDeployment(input);
  const data = JSON.parse(await readFile(join(directory, "init_data.json"), "utf8"));
  assert.deepEqual(data.users, []);
  assert.deepEqual(data.applications[1].providers, [], "social login must never reach app-built-in");
  assert.equal(data.providers.length, 2);
  for (const [type, scopes, active] of [["QQ", "get_user_info", true], ["WeChat", "snsapi_login", false]] as const) {
    const provider = data.providers.find((entry: { type: string }) => entry.type === type);
    assert.equal(provider.category, "OAuth");
    assert.equal(provider.scopes, scopes);
    assert.equal(provider.clientSecret === (active ? website.clientSecret : "wechat-synthetic-secret"), true);
    assert.equal(provider.clientId === (active ? website.clientId : "wxSynthetic"), true);
    assert.equal(provider.clientId2, undefined);
    assert.equal(provider.clientSecret2, undefined);
    const binding = data.applications[0].providers.find((entry: { name: string }) => entry.name === provider.name);
    assert.deepEqual(binding, { owner: "admin", name: provider.name, canSignIn: active, canSignUp: false, bindingRule: [] });
  }
  const outputs = await Promise.all(["oidc.json", "deployment.env", "bootstrap.private.json", "conf/app.conf"].map(file => readFile(join(directory, file), "utf8")));
  assert.equal([JSON.stringify(result), ...outputs].some(text => text.includes(website.clientSecret) || text.includes("wechat-synthetic-secret")), false);
  await assert.rejects(provisionIdentityDeployment(input), /EEXIST/);
});

test("social config rejects malformed data, unsafe secret files and non-public issuers before creating a directory", async t => {
  const parent = await mkdtemp(join(tmpdir(), "betterme-social-invalid-"));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const socialConfig = join(parent, "social.json"), directory = join(parent, "new-site");
  const input = { ...publicSite, directory, socialConfig };
  const refuse = async (options: Partial<typeof input> = {}) => {
    await assert.rejects(provisionIdentityDeployment({ ...input, ...options }), /^Error: invalid_social_/);
    await assert.rejects(stat(directory), { code: "ENOENT" });
  };
  await refuse({ socialConfig: "social.json" });
  await refuse();
  for (const raw of ["{bad-json" + website.clientSecret, "{}", JSON.stringify({ qq: { clientId: website.clientId } }),
    JSON.stringify({ qq: { ...website, canSignUp: true } }),
    JSON.stringify({ qq: { ...website, canSignIn: "true" } }), JSON.stringify({ wechat: { ...website, clientSecret: "***" } }),
    JSON.stringify({ wechat: { ...website, bindingRule: ["Email"] } }), JSON.stringify({ qq: { ...website, clientId: "  " } }),
    JSON.stringify({ qq: website, wechat: null }), JSON.stringify({ unsupported: website })]) {
    await writeFile(socialConfig, raw, { mode: 0o600 });
    await refuse();
  }
  await writeFile(socialConfig, JSON.stringify({ qq: website }));
  for (const issuer of ["https://localhost", "https://127.0.0.1", "https://identity.localhost", "https://identity.example.com:443", "https://identity.example.com:8443"]) await refuse({ issuer });
  if (process.platform !== "win32") {
    const alias = join(parent, "alias.json");
    await symlink(socialConfig, alias);
    await refuse({ socialConfig: alias });
    await chmod(socialConfig, 0o644);
    await refuse();
    await chmod(socialConfig, 0o600);
    await chmod(parent, 0o755);
    await refuse();
    await chmod(parent, 0o700);
  }
  await link(socialConfig, join(parent, "copy.json"));
  await refuse();
});

test("CLI accepts either website independently and never echoes private values, including malformed input", async t => {
  const parent = await mkdtemp(join(tmpdir(), "betterme-social-cli-"));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const cli = fileURLToPath(new URL("../scripts/init-identity-deployment.ts", import.meta.url));
  const socialConfig = join(parent, "social.json");
  for (const id of ["qq", "wechat", "malformed"]) {
    const directory = join(parent, id);
    await writeFile(socialConfig, id === "malformed" ? "{" + website.clientSecret
      : JSON.stringify({ [id]: { ...website, canSignIn: true, canSignUp: id === "wechat" } }), { mode: 0o600 });
    const result = spawnSync(process.execPath, ["--import", "tsx", cli, "--directory", directory, "--issuer", publicSite.issuer,
      "--app-origin", publicSite.publicOrigin, "--social-config", socialConfig], { encoding: "utf8", env: { ...process.env, HOME: parent, TMPDIR: parent } });
    assert.equal((result.stdout + result.stderr).includes(website.clientSecret), false);
    assert.equal((result.stdout + result.stderr).includes(website.clientId), false);
    assert.equal(result.status, id === "malformed" ? 1 : 0);
    if (id === "malformed") {
      assert.equal(JSON.parse(result.stderr).status, "initialization_refused");
      await assert.rejects(stat(directory), { code: "ENOENT" });
    } else {
      const data = JSON.parse(await readFile(join(directory, "init_data.json"), "utf8"));
      assert.equal(data.providers.length, 1);
      assert.equal(data.providers[0].type, id === "qq" ? "QQ" : "WeChat");
      assert.equal(data.applications[0].providers[0].canSignIn, true);
      assert.equal(data.applications[0].providers[0].canSignUp, id === "wechat");
    }
  }
});

test("operator checks distinguish local, unavailable, unsafe and ready without returning secrets", async t => {
  const callback = "http://localhost:5383/api/v1/agent/identity/oidc/callback";
  const idp = await socialIdp(callback); t.after(() => idp.close());
  const deployment = { mode: "unified" as const, source: "file" as const, oidc: idp.options };
  const ready = await checkIdentityDeployment(deployment);
  assert.equal(ready.ready, true); assert.equal(ready.status, "unified_ready");
  assert.equal(JSON.stringify(ready).includes(idp.options.clientSecret), false);
  idp.controls.offline = true;
  assert.equal((await checkIdentityDeployment(deployment)).status, "oidc_catalog_unavailable");
  const offline = await checkIdentityDeployment(deployment, async () => { throw new Error("synthetic-secret-must-not-be-repeated"); });
  assert.equal(offline.status, "oidc_discovery_unavailable"); assert.equal(JSON.stringify(offline).includes("synthetic-secret"), false);
  let cancelled = false;
  const oversized = new Response(new ReadableStream<Uint8Array>({
    pull(controller) { controller.enqueue(new Uint8Array(128 * 1024 + 1)); },
    cancel() { cancelled = true; },
  }));
  assert.equal((await checkIdentityDeployment(deployment, async () => oversized)).status, "oidc_discovery_unavailable");
  assert.equal(cancelled, true, "oversized discovery is stopped without buffering an unlimited response");
  assert.equal((await checkIdentityDeployment(await loadIdentityDeployment({ env: { BETTERME_AUTH_MODE: "local" } }))).status, "local_only");
});
