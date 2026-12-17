import assert from "node:assert/strict";
import test from "node:test";
import { parseLogin, loginRequest, loginResult } from "../src/main/social-login-policy.js";

const workspace = "http://127.0.0.1:32741", issuer = "http://127.0.0.1:18000";
const callback = "http://localhost:5173/api/v1/agent/identity/oidc/callback";
const state = "state-only-for-one-authorization";
const start = (redirect = callback) => issuer + "/login/oauth/authorize?" + new URLSearchParams({
  response_type: "code", client_id: "fixture", state, nonce: "nonce", redirect_uri: redirect,
  code_challenge: "fixture", code_challenge_method: "S256", provider_hint: "fixture-qq",
});
const flow = () => parseLogin(start(), issuer, workspace)!;

test("desktop accepts only the actual broker's code + PKCE request and a fixed BetterMe callback", () => {
  assert.equal(flow().url.href, start());
  assert.ok(parseLogin(start().replace("fixture-qq", "fixture-wechat"), issuer, workspace));
  for (const bad of [start() + "&state=second", start().replace("S256", "plain"), start().replace("/login/oauth/authorize", "/account"),
    start().replace("127.0.0.1", "user@127.0.0.1"), start() + "#fragment", start(callback + "?other=1"), start("http://example.org" + new URL(callback).pathname),
    start("http://localhost:5173/other"), start().replace(issuer, workspace)]) assert.equal(parseLogin(bad, issuer, workspace), undefined);
  assert.equal(parseLogin(start(), "https://foreign.invalid", workspace), undefined);
});

test("only a matching top-level callback reaches the original workspace; a child never loads that URL", () => {
  const query = "?state=" + state + "&code=fixture%2Bcode";
  assert.equal(loginRequest(flow(), callback + query, true), "complete");
  assert.equal(loginRequest(flow(), callback + query, false), "block");
  for (const bad of [callback + query + "&state=" + state, callback + query + "&code=second", callback + "?state=foreign&code=x",
    callback + "?state=" + state, callback + "/wrong" + query, callback + query + "#fragment", workspace + "/api/v1/agent/identity/session",
    "file:///tmp/index.html", "http://localhost:5111/", "javascript:void(0)", "https://user@invalid.example/"]) {
    assert.equal(loginRequest(flow(), bad, true), "block");
  }
  assert.equal(loginRequest(flow(), callback + "?state=" + state + "&error=access_denied", true), "complete");
  assert.equal(loginRequest(flow(), issuer + "/callback", true), "allow");
  assert.equal(loginRequest(flow(), "https://open.weixin.qq.com/connect/qrconnect", true), "allow");
  assert.equal(loginRequest(flow(), "https://graph.qq.com/oauth2.0/authorize", true), "allow");
});

test("Host acknowledgement can only reload the workspace or open the verified broker's account center", () => {
  assert.equal(loginResult(flow(), 303, "http://localhost:5173/"), "login");
  assert.equal(loginResult(flow(), 303, "http://localhost:5173/?identity=linked"), "link");
  assert.equal(loginResult(flow(), 303, issuer + "/account"), "manage");
  assert.equal(loginResult(flow(), 302, issuer + "/account"), "failed");
  assert.equal(loginResult(flow(), 303, issuer + "/account?url=x"), "failed");
  assert.equal(loginResult(flow(), 303, "https://foreign.invalid/"), "failed");
});
