import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { until } from "./agent-os-p0-runtime.mjs";

const execute = promisify(execFile);
const prompt = "Please tell me about your work experience.";

export async function syntheticAudio(out, report) {
  const input = path.join(out, "voice.aiff");
  const wav = path.join(out, "voice.wav");
  await execute("/usr/bin/say", ["-v", "Samantha", "-r", "145", "-o", input, prompt]);
  await execute("ffmpeg", ["-nostdin", "-v", "error", "-i", input,
    "-af", "adelay=550:all=1,apad=pad_dur=4", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", wav]);
  await fs.unlink(input);
  const data = await fs.readFile(wav);
  assert.equal(data.toString("ascii", 0, 4), "RIFF");
  assert.equal(data.readUInt32LE(24), 16000);
  report.audio = { prompt, voice: "Samantha", sha256: createHash("sha256").update(data).digest("hex") };
  return wav;
}

// Electron's Chromium file source may produce silence in a packaged sandbox.
// Inject only the generated sample as a MediaStream in the isolated renderer.
// Neither the speech recognizer nor the review, dispatch or reply APIs change.
async function installAudioInput(page, wav, voice) {
  const buffer = await fs.readFile(wav);
  assert.equal(createHash("sha256").update(buffer).digest("hex"), voice.sha256);
  await page.evaluate(encoded => {
    const bytes = Uint8Array.from(atob(encoded), c => c.charCodeAt(0));
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      configurable: true,
      value: async constraints => {
        if (!constraints.audio || constraints.video !== false) throw Error("Only audio QA is enabled");
        const context = new AudioContext({ sampleRate: 16000 });
        await context.resume();
        const decoded = await context.decodeAudioData(bytes.slice().buffer);
        const source = context.createBufferSource();
        source.buffer = decoded;
        const output = context.createMediaStreamDestination();
        source.connect(output);
        source.onended = () => void context.close();
        source.start(context.currentTime + 0.2);
        return output.stream;
      },
    });
  }, buffer.toString("base64"));
  voice.source = "Synthetic WAV via Web Audio MediaStreamDestination, physical device bypassed";
}

export async function verifyVoice({ desktop, report, shot, step, send, audio }, reviewOnly) {
  const { page } = desktop;
  const voice = report.audio;
  const id = name => page.getByTestId(name);
  const tray = id("agent-companion-voice-tray");
  assert(report.virtualInput && voice.sha256);
  await installAudioInput(page, audio, voice);
  await desktop.showForVoice();
  try {
    await id("agent-companion-voice-trigger").click();
    await id("voice-language").selectOption("en-US");
    await id("voice-conversation-start").click();
    voice.turns = [];
    let previous;
    for (const name of ["voice", "voice-followup"]) {
      const evidence = { name };
      voice.turns.push(evidence);
      const record = id("voice-record");
      await record.waitFor({ timeout: 45000 });
      assert.equal(await page.evaluate(() => document.hasFocus() && !document.hidden &&
        !!window.__BETTER_ME_DESKTOP__ && typeof window.desktopApi?.armInventoryMicrophone === "function"), true);
      await record.click();
      await page.locator('[data-testid="agent-companion-voice-tray"][data-phase="listening"]').waitFor();
      const started = Date.now();
      await shot(name + "-recording");
      await delay(Math.max(0, 4800 - (Date.now() - started)));
      await record.click();
      evidence.recordMs = Date.now() - started;
      const input = tray.locator(".agent-voice-review-field");
      await until(async () => {
        evidence.phase = await tray.count() ? await tray.getAttribute("data-phase") : "closed";
        return !["listening", "opening", "finishing"].includes(evidence.phase);
      }, "recognition finalization", 20000);
      if (evidence.phase !== "review") {
        evidence.status = await tray.count() ? await tray.locator(".agent-voice-tray-status").innerText() : "closed";
        await shot(name + "-recognition-error");
        throw Error("Recognition ended at " + evidence.status);
      }
      await input.waitFor();
      const transcript = (await input.inputValue()).trim();
      assert.equal(transcript.toLowerCase().replace(/\W+/gu, " ").trim(), prompt.toLowerCase().slice(0, -1));
      evidence.transcript = transcript;
      await shot(name + "-recognized");
      step("verified English recognition with virtual microphone and local Vosk");
      if (reviewOnly) return;
      assert(!await id("voice-interrupt").isVisible());
      if (previous) {
        // Exercise the visible correction field after recognition, without
        // changing recognizer callbacks, device permissions or speech output.
        await input.fill(transcript + ". Now give me a short spoken example for a fictional bookstore clerk.");
        evidence.edited = true;
      }
      const approved = (await input.inputValue()).trim();
      await shot(name + "-reviewed");
      const row = await send(name, approved, { activate: () => id("voice-confirm-send").click(), previous });
      await id("voice-interrupt").waitFor({ timeout: 9000 });
      const speaking = page.locator(".agent-speech-progress").filter({ hasText: "朗读中" });
      await until(async () => {
        evidence.liveSpeech = await page.evaluate(() => !!window.speechSynthesis.speaking && !window.speechSynthesis.paused);
        evidence.readingIndicator = await speaking.first().isVisible();
        return evidence.liveSpeech && evidence.readingIndicator;
      }, "native speech and onstart status", 9000);
      await shot(name + "-speaking");
      await id("voice-interrupt").click();
      await until(() => page.evaluate(() => !window.speechSynthesis.speaking), "local speech interruption");
      evidence.interrupted = true;
      await shot(name + "-stopped");
      step("confirmed transcript was sent, local speech started and was interrupted");
      previous = row;
    }
  } catch (error) {
    if (await tray.count()) {
      voice.lastPhase = await tray.getAttribute("data-phase");
      voice.status = await tray.locator(".agent-voice-tray-status").innerText({ timeout: 1500 }).catch(() => undefined);
    }
    await shot("voice-failure").catch(() => {});
    throw error;
  } finally {
    if (await id("voice-exit").isVisible()) await id("voice-exit").click().catch(() => {});
    await desktop.hideAfterVoice();
  }
}
