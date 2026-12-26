import { progressiveReplyBlocks } from "@better-me/agent-contracts";
import { NativeToolError } from "./process.js";

/** Look for credentials in the cumulative wire and in decoded complete JSON strings.
 * JSON escapes may otherwise hide a credential from the raw substring test. */
export function assertNativeReplySafe(answer: string, secrets: readonly string[]): void {
  const contains = (value: string) => secrets.some(secret => !!secret && value.includes(secret));
  if (contains(answer)) throw new NativeToolError("sensitive_output");
  const checkStrings = (wire: string) => {
    for (let i = 0; i < wire.length; i++) {
      if (wire[i] !== '"') continue;
      const start = i++;
      for (; i < wire.length && wire[i] !== '"'; i++) if (wire[i] === "\\") i++;
      if (i >= wire.length) break;
      let decoded: unknown;
      try { decoded = JSON.parse(wire.slice(start, i + 1)); } catch { continue; }
      if (typeof decoded === "string" && contains(decoded)) throw new NativeToolError("sensitive_output");
    }
  };
  if (!secrets.length) return;
  // Markdown may contain escaped characters outside a complete JSON
  // string. Check that representation too, including escapes split across
  // successive frames, before a full display line leaves the Host.
  if (answer.includes("\\") && contains(answer.replace(/\\u([0-9a-f]{4})|\\(["\\/])/gi,
      (_match, hex: string | undefined, quoted: string) => hex ? String.fromCharCode(parseInt(hex,16)) : quoted))) {
    throw new NativeToolError("sensitive_output");
  }
  checkStrings(answer);
  // Check the canonical schema-normalized components too, before any ready
  // block can leave the owner-scoped transient recorder.
  for (const block of progressiveReplyBlocks(answer)) {
    if (block.code) {
      if (contains(block.code)) throw new NativeToolError("sensitive_output");
      checkStrings(block.code);
    }
  }
}

/** Observe cumulative, append-only accepted answers. Coalesces bursts while
 * asynchronously checking the current owner lease. Never creates fake deltas. */
export class NativeReplyObservation {
  private pending = "";
  private delivered = "";
  private pumping?: Promise<void>;
  private failure?: unknown;
  private stopped = false;
  private provisional = "";
  private overflow = false;
  private previewCount = 0;

  constructor(private readonly callbacks: {
    check: () => Promise<void>;
    signal: AbortSignal;
    secrets: readonly string[];
    emit: (delta: string) => void;
    abort: (error: unknown) => void;
  }) {}

  /** A verified relay may receive text before the local CLI has even
   * acknowledged the request. Buffer a bounded prefix until both gates
   * are met. Only complete lines go to the Host's private wire parser.
   * Never publish a token at a time, including a possible key prefix. */
  append(delta: string, cliReady: boolean): void {
    if (this.stopped || this.overflow) return;
    if (this.provisional.length + delta.length > 126_000) {
      this.overflow = true;
      return;
    }
    this.provisional += delta;
    if (!cliReady || (delta && !delta.includes("\n"))) return;
    const end = this.provisional.lastIndexOf("\n") + 1;
    if (end > this.pending.length) {
      // Mirror the Host Markdown preview budget. A stream of tiny lines
      // must not cause unbounded cumulative credential scans.
      if (++this.previewCount > 512) { this.overflow = true; return; }
      try { this.observe(this.provisional.slice(0,end)); }
      catch (error) {
        this.failure = error;
        this.stop();
        this.callbacks.abort(error);
        throw error;
      }
    }
  }

  observe(answer: string, terminal = false): void {
    if (this.stopped || answer === this.pending) return;
    this.callbacks.signal.throwIfAborted();
    if (!terminal && this.callbacks.secrets.length) {
      if (this.callbacks.secrets.some(secret => /[\r\n]/.test(secret))) return;
      // Older CLI decoders may expose one already complete reply envelope.
      // Preserve these validated JSON previews, but withhold an unfinished
      // line or JSON string so a split token can never be reconstructed.
      if (!answer.endsWith("\n")) {
        let complete = false;
        if (answer.endsWith("}") && answer.trimStart().startsWith("{")) {
          try { complete = JSON.parse(answer)?.kind === "reply"; } catch { /* wait for another frame */ }
        }
        if (!complete) answer = answer.slice(0, answer.lastIndexOf("\n") + 1);
        if (this.pending.startsWith(answer)) return;
      }
    }
    // Some CLIs trim the terminal newline. Do not append synthetic bytes
    // or fail an otherwise valid reply. The existing Host reconciliation
    // will revoke the provisional view when the final bytes differ.
    if (terminal && this.pending.length > answer.length && this.pending.trimEnd() === answer.trimEnd()) {
      assertNativeReplySafe(answer, this.callbacks.secrets);
      this.stop();
      return;
    }
    if (!answer.startsWith(this.pending)) throw new NativeToolError("protocol_violation");
    assertNativeReplySafe(answer, this.callbacks.secrets);
    this.pending = answer;
    this.schedule();
  }

  private schedule() {
    if (this.pumping || this.stopped || this.pending === this.delivered) return;
    this.pumping = (async () => {
      while (!this.stopped && this.pending !== this.delivered) {
        await this.callbacks.check();
        this.callbacks.signal.throwIfAborted();
        if (this.stopped) return;
        // Capture the latest validated cumulative text after the lease check;
        // the provider may have delivered more accepted frames meanwhile.
        const current = this.pending;
        const delta = current.slice(this.delivered.length);
        if (delta) this.callbacks.emit(delta);
        this.delivered = current;
      }
    })().catch(error => {
      this.failure = error;
      this.stopped = true;
      this.callbacks.abort(error);
    }).finally(() => {
      this.pumping = undefined;
      if (!this.stopped && this.pending !== this.delivered) this.schedule();
    });
  }

  stop(): void { this.stopped = true; }
  get error() { return this.failure; }
  async flush(): Promise<void> {
    while (this.pumping) await this.pumping;
    if (this.failure) throw this.failure;
  }
}
