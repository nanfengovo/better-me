/**
 * Isolated macOS speech test. Requires Chrome, ffmpeg and the packaged models.
 * From repo root run node apps/web/scripts/voice-chat-smoke.mjs [evidence-directory].
 * Only Chrome's microphone source and the Agent's text response are synthetic.
 * Vosk, the worklet and the local TTS engine run unmodified.
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { chromium } from "playwright-core";
import { createServer } from "vite";

const root = fileURLToPath(new URL("..", import.meta.url));
const evidence = process.argv[2];
const temporary = await mkdtemp(path.join(tmpdir(), "betterme-voice-"));
const run = promisify(execFile);
const spoken = "I work with local speech recognition and build useful software for our customers.";
const cases = [
  ["Samantha", "en-US", "Please tell me about your work experience."],
  ["Tingting", "zh-CN", "请介绍一下你的工作经验。"],
];
const app = `
import React,{useState} from "react";
import {createRoot} from "react-dom/client";
import {AgentVoiceTray,AgentVoiceTriggerButton,useCompanionVoiceInput} from "/src/components/AgentVoiceInput";
import {useAgentSpeech,useSessionAutoSpeech} from "/src/components/AgentSpeechControl";
import {UiPreferencesProvider} from "/src/lib/ui-preferences";
import {activatePrincipal} from "/src/lib/identity";
activatePrincipal({id:"11111111-1111-4111-8111-111111111111",username:"test",displayName:"Test"});
window.sent=[];window.tracks=[];window.utterances=[];
const devices=navigator.mediaDevices, acquire=devices.getUserMedia.bind(devices);
devices.getUserMedia=async config=>{
  if(config.video!==false)throw Error("audio only");
  const stream=await acquire(config);
  window.tracks.push(...stream.getTracks());
  return stream;
};
const speak=speechSynthesis.speak.bind(speechSynthesis);
speechSynthesis.speak=u=>{
  window.utterances.push({text:u.text,language:u.lang,local:u.voice.localService});
  return speak(u);
};
function Page() {
  const [messages,show]=useState([]),[busy,wait]=useState(false);
  const speech=useAgentSpeech("voice",true),autoSpeech=useSessionAutoSpeech(messages,speech,true,"voice");
  const onSend=async text=>{
    window.sent.push(text);wait(true);
    await new Promise(ok=>setTimeout(ok,100));
    show(m=>[...m,{role:"assistant",id:"answer",content:"Text fallback",meta:{source:"agent-host",status:"ready"},
      adaptive:[{type:"speech",text:${JSON.stringify(spoken)},lang:"en-US"},{type:"text",text:"UI details"}]}]);
    wait(false);
    return true;
  };
  const voice=useCompanionVoiceInput({scope:speech.scope,speech,autoSpeech,busy,active:true,
    disabled:busy,canSend:true,onInsert:()=>{},onSend});
  const t=zh=>zh;
  return <div style={{width:330}}><AgentVoiceTray voice={voice} disabled={busy} t={t}/>
    <div className="agent-companion-chat-compose-bar"><AgentVoiceTriggerButton voice={voice} disabled={busy} t={t}/></div>
    <output>{speech.state.phase}</output></div>;
}
createRoot(document.getElementById("root")).render(<UiPreferencesProvider><Page/></UiPreferencesProvider>);
`;

async function check(base, [voice, language, phrase]) {
  const file = path.join(temporary, voice);
  await run("/usr/bin/say", ["-v", voice, "-r", "145", "-o", file + ".aiff", phrase]);
  await run("ffmpeg", ["-loglevel", "error", "-i", file + ".aiff", "-filter:a", "adelay=550:all=1,apad=pad_dur=4",
    "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", file + ".wav"]);
  const browser = await chromium.launch({channel:"chrome",headless:true,args:[
    "--mute-audio","--use-fake-device-for-media-stream","--use-fake-ui-for-media-stream",
    "--use-file-for-fake-audio-capture=" + file + ".wav",
  ]});
  try {
    const page = await browser.newPage({viewport:{width:360,height:510}});
    page.setDefaultTimeout(35000);
    const unexpected = [];
    await page.route("**/*", route => {
      const request = route.request();
      if (request.method() === "GET" && request.url().startsWith(base)) return route.continue();
      unexpected.push(request.method());
      return route.abort();
    });
    await page.goto(base);
    const button = id => page.getByTestId(id);
    await button("agent-companion-voice-trigger").click();
    await button("voice-language").selectOption(language);
    await button("voice-conversation-start").click();
    await button("voice-record").waitFor();
    assert.equal(await page.evaluate(() => window.tracks.length),0);
    await button("voice-record").click();
    await page.locator("[data-phase=listening]").waitFor();
    await page.waitForTimeout(4800);
    await button("voice-record").click();
    const field = page.locator(".agent-voice-review-field");
    const transcript = await field.inputValue();
    const normalize = text => text.toLowerCase().replace(/[.。\s]/gu,"");
    assert.equal(normalize(transcript),normalize(phrase));
    assert.deepEqual(await page.evaluate(() => window.sent),[]);
    assert.deepEqual(await page.evaluate(() => window.tracks.map(t => t.readyState)),["ended"]);
    if (evidence) await button("agent-companion-voice-tray").screenshot({path:path.join(evidence,language + "-review.png")});
    await field.fill("Checked text");
    await button("voice-confirm-send").click();
    await page.locator("output").getByText("speaking",{exact:true}).waitFor();
    const received = await page.evaluate(() => window.sent);
    const localSpeech = await page.evaluate(() => window.utterances);
    assert.deepEqual(received,["Checked text"]);
    assert.equal(localSpeech.length,1);
    assert.equal(localSpeech[0].text,spoken);
    assert.equal(localSpeech[0].local,true);
    assert.match(localSpeech[0].language,/^en[-_]/iu);
    await button("voice-interrupt").click();
    await page.locator("output").getByText("idle",{exact:true}).waitFor();
    await button("voice-record").click();
    await page.locator("[data-phase=listening]").waitFor();
    await button("voice-exit").click();
    assert.equal(await button("agent-companion-voice-tray").count(),0);
    const finalTracks = await page.evaluate(() => window.tracks.map(t => t.readyState));
    assert.deepEqual(finalTracks,["ended","ended"]);
    assert.deepEqual(unexpected,[]);
    return {voice, language, phrase, transcript, sentBeforeConfirmation:0, receivedByFixture:received,
      localSpeech, interrupt:"idle", finalTracks, unexpectedRequests:unexpected};
  } finally {
    await browser.close();
  }
}

let server;
try {
  if (evidence) await mkdir(evidence,{recursive:true});
  server = await createServer({root, configFile:false, cacheDir:path.join(temporary,"vite"),
    optimizeDeps:{include:["react", "react-dom/client", "react/jsx-runtime", "react/jsx-dev-runtime", "lucide-react"]},
    server:{host:"127.0.0.1",port:0,hmr:false,open:false}, plugins:[{
      name:"isolated-voice-fixture",
      resolveId(id){ if (id === "/voice-fixture.tsx") return path.join(root,"voice-fixture.tsx"); },
      load(id){ if (id === path.join(root,"voice-fixture.tsx")) return app; },
      configureServer(instance){
        instance.middlewares.use((req,res,next) => {
          if (req.url !== "/") return next();
          res.setHeader("Content-Type","text/html");
          res.end('<!doctype html><meta charset="utf-8"><link rel="icon" href="data:,"><style>*{box-sizing:border-box}body{font:14px system-ui}</style><div id="root"></div><script type="module" src="/voice-fixture.tsx"></script>');
        });
      },
    }]});
  await server.listen();
  const results = [];
  for (const entry of cases) results.push(await check(server.resolvedUrls.local[0],entry));
  const report = JSON.stringify({source:"macOS say through Chrome fake microphone", model:"isolated text fixture",
    recognizer:"Vosk browser and AudioWorklet", speech:"local speechSynthesis, muted browser", results},null,2);
  console.log(report);
  if (evidence) await writeFile(path.join(evidence,"result.json"),report + "\n");
} finally {
  await server?.close();
  await rm(temporary,{recursive:true,force:true});
}
