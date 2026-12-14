import { execFile } from "node:child_process";
import { freemem, totalmem } from "node:os";
import { promisify } from "node:util";
import {
  compactResumeContext, LOCAL_CHAT_WINDOW, type FreeChatTask, type LocalWindowProfile, type TokenCounter,
} from "@better-me/agent-contracts";
import { readOllamaRunner, type LocalRunner } from "./local-chat-runtime.js";
import { vocabularyWindow } from "./local-token-counter.js";

const sysctl = promisify(execFile);
const GiB = 1024 ** 3;
type Pressure = LocalWindowProfile["pressure"];

export async function memoryPressure(signal: AbortSignal): Promise<Pressure> {
  signal.throwIfAborted();
  if (process.platform === "darwin") {
    // macOS keeps inactive files in otherwise available memory. Use the OS
    // pressure signal rather than the (typically tiny) free page count.
    try {
      const result = await sysctl("/usr/sbin/sysctl", ["-n", "kern.memorystatus_vm_pressure_level"],
        { signal, timeout: 500, maxBuffer: 128 });
      switch (result.stdout.trim()) {
        case "1": return "normal";
        case "4": return "critical";
        default: return "warning";
      }
    } catch {
      signal.throwIfAborted();
      return "warning";
    }
  }
  const available = Math.min(process.availableMemory?.() ?? Infinity, freemem());
  if (available < GiB * 0.5) return "critical";
  return available < 2 * GiB ? "warning" : "normal";
}

export type ChatResources = { runner: LocalRunner; pressure: Pressure; memoryBytes: number; managed?: boolean };
export async function readChatResources(origin: string, model: string, signal: AbortSignal): Promise<ChatResources | undefined> {
  const runner = await readOllamaRunner(origin, model, signal);
  if (!runner) return;
  return { runner, pressure: await memoryPressure(signal), memoryBytes: totalmem() };
}

export function selectLocalWindow(resources: ChatResources, demand: number, capacity?: number) {
  const { runner, pressure, memoryBytes } = resources;
  const ceiling = memoryBytes < 12 * GiB ? 4096 : memoryBytes < 16 * GiB ? 8192 : memoryBytes < 24 * GiB ? 12288 : 16384;
  const limit = Math.min(pressure === "normal" ? ceiling : LOCAL_CHAT_WINDOW, capacity ?? 16384);
  const target = [4096, 8192, 12288, 16384].find(size => size >= demand) ?? 16384;
  const recommended = Math.min(target, limit);
  // A loaded runner is already allocated. Avoid competing reloads or growing
  // a pinned 4K session. Under critical pressure cut the next run to 4K.
  let window = Math.min(runner.window, 16384);
  let source: LocalWindowProfile["source"] = runner.state === "loaded" ? "loaded" : "fallback";
  if (capacity && ((runner.state === "idle" && recommended !== window)
      || (resources.managed && recommended > window))) {
    window = recommended;
    source = "adaptive";
  }
  if (runner.window > 16384 || (pressure === "critical" && window > LOCAL_CHAT_WINDOW)) {
    window = Math.min(window, recommended);
    source = "adaptive";
  }
  const profile: LocalWindowProfile = { source, backend: runner.backend, pressure, recommended };
  return { window, profile };
}

export function planLocalWindow(task: FreeChatTask, resources: ChatResources, count?: TokenCounter) {
  const { messages, context } = task.conversation;
  const projected = JSON.stringify({ context: compactResumeContext(context), request: messages.at(-1)?.content });
  // This is a sizing hint only. The per-step compiler still checks the exact
  // system and user wire, history, completion reserve and safety margin.
  const content = count?.(projected) ?? Math.ceil(Buffer.byteLength(projected) / 2);
  const evidenceRoom = context?.investigation ? 8192 : 0;
  return selectLocalWindow(resources, content + 768 + 256 + 640 + evidenceRoom, vocabularyWindow(count));
}

