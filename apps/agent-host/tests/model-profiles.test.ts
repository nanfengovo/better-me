import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { ModelProfileVault } from "../src/model-profiles/vault.js";
import { createTestCredentialEncryption } from "../src/chatgpt/credential-encryption.js";
import { createAgentServer } from "../src/server.js";
import { MemorySaver } from "./fixtures/checkpointer.js";
import { registerTestIdentity } from "./fixtures/identity.js";
const config=(baseUrl:string,model:string,apiKey:string,provider:"openai-compatible"|"gemini"|"ollama"="openai-compatible")=>({provider,baseUrl,model,apiKey,temperature:0.3});
const gpt=config("https://api.openai.com/v1","synthetic-gpt","synthetic-test-key-gpt");
const ds=config("https://api.deepseek.com","synthetic-ds","synthetic-test-key-ds");
const gem=config("https://generativelanguage.googleapis.com/v1beta/openai/","synthetic-gemini","synthetic-test-key-gemini","gemini");
const local=config("http://127.0.0.1:11434/v1","synthetic-local","","ollama");
test("encrypted profiles retain independent provider, endpoint and model slots, update atomically, fail closed",async t=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"bm-model-profiles-"));t.after(()=>rm(directory,{recursive:true,force:true}));
  const encryption=createTestCredentialEncryption(),vault=new ModelProfileVault({ownerId:"alice",directory,encryption});
  const results=await Promise.all([gpt,ds,gem,local].map(c=>vault.save(c)));
  assert.equal(new Set(results.map(p=>p.id)).size,4);
  assert.equal((await vault.list()).profiles.length,4);
  const disk=await readFile(path.join(directory,"model-profiles-v1.json"),"utf8");
  for(const key of [gpt.apiKey,ds.apiKey,gem.apiKey])assert.ok(!disk.includes(key));
  const restart=new ModelProfileVault({ownerId:"alice",directory,encryption});
  for(let i=0;i<4;i++)assert.deepEqual(await restart.resolve(results[i]!.id),[gpt,ds,gem,local][i]);
  const rotated=await restart.save({...gpt,apiKey:"new-fixture-key"});
  assert.equal(rotated.id,results[0]!.id);assert.equal((await restart.resolve(rotated.id)).apiKey,"new-fixture-key");
  assert.deepEqual(await restart.resolve(results[1]!.id),ds);
  const same=await restart.save(ds,{migration:true});assert.equal(same.id,results[1]!.id);
  await assert.rejects(restart.save({...ds,apiKey:"older-legacy-key"},{migration:true}));
  await assert.rejects(restart.save({...ds,apiKey:""}));
  assert.deepEqual(await restart.resolve(results[1]!.id),ds);
  await assert.rejects(restart.save({...ds,baseUrl:"http://remote.invalid/v1"}));
  await assert.rejects(restart.save({...ds,baseUrl:"https://remote.invalid/?token=secret"}));
  const wrong=new ModelProfileVault({ownerId:"bob",directory,encryption});
  await assert.rejects(wrong.resolve(rotated.id));await assert.rejects(wrong.list());
  const unavailable=new ModelProfileVault({ownerId:"alice",directory,encryption:{...encryption,isAvailable:()=>false}});
  await assert.rejects(unavailable.save(ds));await assert.rejects(unavailable.resolve(rotated.id));
  assert.equal((await restart.list()).profiles.length,4);
  assert.deepEqual(await restart.accountDefault(),{profileId:null,revision:0,status:"unset"});
  await assert.rejects(restart.setAccountDefault({profileId:results[3]!.id,expectedRevision:0},async()=>true),/ineligible/);
  await assert.rejects(restart.setAccountDefault({profileId:rotated.id,expectedRevision:0},async()=>false),/identity_changed/);
  assert.deepEqual(await restart.setAccountDefault({profileId:rotated.id,expectedRevision:0},async()=>true),{profileId:rotated.id,revision:1,status:"ready"});
  await assert.rejects(restart.setAccountDefault({profileId:results[1]!.id,expectedRevision:0},async()=>true),/revision_conflict/);
  assert.deepEqual(await new ModelProfileVault({ownerId:"alice",directory,encryption}).accountDefault(),{profileId:rotated.id,revision:1,status:"ready"});
  assert.deepEqual(await unavailable.accountDefault(),{profileId:rotated.id,revision:1,status:"unavailable"});
  assert.deepEqual(await restart.setAccountDefault({profileId:null,expectedRevision:1},async()=>true),{profileId:null,revision:2,status:"unset"});
});
async function startProfileHost(t:TestContext,sourceCredentialEncryption=createTestCredentialEncryption()){
  const directory=await mkdtemp(path.join(os.tmpdir(),"bm-model-profiles-http-"));
  const server=createAgentServer({port:0,host:"127.0.0.1",authToken:"fixture-token",allowedOrigins:["http://localhost:5173"],identityDirectory:directory,checkpointer:new MemorySaver() as never,pricingSyncEnabled:false,sourceCredentialEncryption});
  if(!server.listening)await new Promise<void>(resolve=>server.once("listening",resolve));
  t.after(async()=>{await new Promise<void>(resolve=>server.close(()=>resolve()));await rm(directory,{recursive:true,force:true});});
  const address=server.address();assert.ok(address&&typeof address==="object");
  return "http://127.0.0.1:"+address.port;
}
test("actual Host profiles HTTP is owner-scoped, only explicit resolve returns a key, never in catalog",async t=>{
  const base=await startProfileHost(t), alice=await registerTestIdentity(base,"fixture-token","profile_alice"),bob=await registerTestIdentity(base,"fixture-token","profile_bob");
  const call=async(owner:typeof alice,suffix="",body?:unknown)=>fetch(base+"/api/v1/agent/model-profiles"+suffix,{method:body===undefined?"GET":"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer fixture-token",...owner.headers},...(body===undefined?{}:{body:JSON.stringify(body)})});
  const saved=await call(alice,"",gpt);assert.equal(saved.status,200);const data=await saved.json();const id=data.profile.id;assert.ok(!JSON.stringify(data).includes(gpt.apiKey));
  const list=await call(alice);assert.equal(list.headers.get("cache-control"),"no-store");assert.ok(!(await list.text()).includes(gpt.apiKey));
  assert.equal((await call(bob,"/resolve",{id})).status,404);
  assert.equal((await call(alice,"/resolve",{id})).status,200);
  assert.deepEqual((await (await call(alice,"/resolve",{id})).json()).config,gpt);
  assert.equal((await (await call(bob)).json()).profiles.length,0);
  assert.equal((await call(bob,"/default",{profileId:id,expectedRevision:0})).status,404);
  const def=await call(alice,"/default",{profileId:id,expectedRevision:0});
  assert.equal(def.status,200);
  const receipt=await def.json();
  assert.deepEqual(receipt.accountDefault,{profileId:id,revision:1,status:"ready"});
  assert.deepEqual(Object.keys(receipt.accountDefault).sort(),["profileId","revision","status"]);
  assert.ok(!JSON.stringify(receipt).includes(gpt.apiKey));
  assert.equal((await call(alice,"/default",{profileId:null,expectedRevision:0})).status,409);
  assert.equal((await call(alice,"/default",{profileId:null,expectedRevision:1,baseUrl:gpt.baseUrl})).status,400);
  assert.deepEqual((await (await call(bob,"/default")).json()).accountDefault,{profileId:null,revision:0,status:"unset"});
  assert.deepEqual((await (await call(alice,"/default")).json()).accountDefault,receipt.accountDefault);

});

for (const [action, suffix, input] of [
  ["save", "", { ...gpt, apiKey: "synthetic-rotated-key" }],
  ["migrate", "/migrate", ds],
] as const) {
  test(`Host rejects a late profile ${action} after sign-out without changing the saved revision`, { timeout: 30_000 }, async t => {
    const encryption = createTestCredentialEncryption();
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    const base = await startProfileHost(t, {
      ...encryption,
      async encrypt(plaintext) {
        if (plaintext.includes(input.apiKey)) {
          entered.resolve();
          await release.promise;
        }
        return encryption.encrypt(plaintext);
      },
    });
    const user = await registerTestIdentity(base, "fixture-token", "profile_lease");
    const call = (route: string, body?: unknown, headers: Record<string, string> = user.headers) =>
      fetch(base + "/api/v1/agent" + route, {
        method: body === undefined ? "GET" : "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer fixture-token", ...headers },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    const seed = await call("/model-profiles", gpt);
    assert.equal(seed.status, 200);
    const { profile } = await seed.json();
    const pending = call("/model-profiles" + suffix, input);
    try {
      await Promise.race([entered.promise, pending.then(() => assert.fail("profile did not reach encryption"))]);
      assert.equal((await call("/identity/sign-out", {})).status, 200);
    } finally {
      release.resolve();
    }
    const denied = await pending;
    assert.equal(denied.status, 403);
    assert.deepEqual(await denied.json(), { error: "identity_changed" });
    // A response check alone can return 403 after a stale write. Read the registry from a fresh session.
    const login = await call("/identity/sign-in", { username: user.principal.username, password: "synthetic-only-password-2026" }, {});
    assert.equal(login.status, 200);
    const fresh = { ...user.headers, Cookie: login.headers.getSetCookie()[0]!.split(";")[0]! };
    const list = await call("/model-profiles", undefined, fresh);
    assert.equal(list.status, 200);
    assert.deepEqual((await list.json()).profiles, [profile]);
    assert.deepEqual((await (await call("/model-profiles/resolve", { id: profile.id }, fresh)).json()).config, gpt);
  });
}
