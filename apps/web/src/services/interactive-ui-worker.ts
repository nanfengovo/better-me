import { newQuickJSWASMModule, newVariant, RELEASE_SYNC } from "quickjs-emscripten";
import wasmUrl from "betterme-quickjs-release-wasm?url";
import { handleInteractiveUiWorkerMessage } from "@better-me/agent-contracts/interactive-ui-worker";

/**
 * Trusted Web Worker hosting the isolated QuickJS-WASM runtime for BetterMe
 * Interactive UI (`bm-ui` JSX blocks). No authored code ever runs on the
 * main browser thread; no DOM, fetch, storage, or host APIs enter the VM.
 */
const scope = self as unknown as {
  addEventListener(type: "message", handler: (event: MessageEvent<unknown>) => void): void;
  postMessage(value: unknown): void;
};

const engine = newQuickJSWASMModule(newVariant(RELEASE_SYNC, { wasmLocation: wasmUrl }));

scope.addEventListener("message", (event) => {
  void handleInteractiveUiWorkerMessage(event.data, () => engine)
    .then((reply) => {
      if (reply) scope.postMessage(reply);
    })
    .catch(() => {
      /* Parent watchdog handles worker termination cleanly. */
    });
});
