import type { ProgramUiQuickJsEngine } from "./program-ui-quickjs-engine.js";
import {
  INTERACTIVE_UI_LIMITS,
  validateInteractiveUiTree,
  type InteractiveUiElementNode,
} from "./ui-catalog-registry.js";
import { transpileInteractiveJsx } from "./interactive-ui-jsx.js";

/**
 * Isolated QuickJS-WASM Guest Execution Engine for BetterMe Interactive UI.
 *
 * - Executes ONLY inside a constrained QuickJS-WASM context (never host eval).
 * - Zero DOM, network, storage, timers, or privileged host bindings.
 * - Supports message-scoped `useValue(key, initial)` shared across multiple
 *   `bm-ui` blocks plus block-local `useState`, `useReducer`, `useMemo`,
 *   `useCallback`, `useRef`, and local helper JSX components.
 */

export interface InteractiveUiEnv {
  locale: "zh" | "en";
  theme: "light" | "dark";
  reducedMotion: boolean;
}

export interface InteractiveUiStateSnapshot {
  shared: Record<string, unknown>;
  locals: Record<string, unknown[]>;
}

export interface InteractiveUiBlockSource {
  blockIndex: number;
  source: string;
  /** When true, `source` is already JSX-transpiled JS. */
  compiled?: boolean;
}

export interface InteractiveUiAction {
  blockIndex: number;
  callbackId: string;
  payload?: unknown;
}

export interface InteractiveUiEvalRequest {
  blocks: readonly InteractiveUiBlockSource[];
  state?: InteractiveUiStateSnapshot;
  env: InteractiveUiEnv;
  action?: InteractiveUiAction;
}

export interface InteractiveUiBlockEvalResult {
  blockIndex: number;
  ok: boolean;
  tree?: InteractiveUiElementNode;
  error?: string;
}

export interface InteractiveUiEvalResponse {
  ok: boolean;
  blocks: InteractiveUiBlockEvalResult[];
  state: InteractiveUiStateSnapshot;
  error?: string;
}

/**
 * Pure ES2022 guest harness executed inside QuickJS. No host handles enter the
 * VM — input arrives via JSON.parse and output exits via JSON.stringify.
 */
const GUEST_HARNESS_SOURCE = `(function __bmRun(payload){
  var shared = (payload.state && payload.state.shared && typeof payload.state.shared === "object") ? payload.state.shared : Object.create(null);
  var locals = (payload.state && payload.state.locals && typeof payload.state.locals === "object") ? payload.state.locals : Object.create(null);
  var env = payload.env || { locale: "zh", theme: "light", reducedMotion: false };
  var locale = env.locale === "en" ? "en" : "zh";
  var theme = env.theme === "dark" ? "dark" : "light";
  var reducedMotion = Boolean(env.reducedMotion);

  var __bmFrag = Symbol.for("bm.frag");
  var __bmTag = function(name, localFn){ return typeof localFn === "function" ? localFn : name; };

  function shallowDepsEqual(a, b){
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (var i = 0; i < a.length; i++) {
      if (!Object.is(a[i], b[i])) return false;
    }
    return true;
  }

  function safeClone(v, depth){
    if (depth > 16 || v === undefined) return undefined;
    if (v === null || typeof v === "boolean" || typeof v === "string") return v;
    if (typeof v === "number") return Number.isFinite(v) ? v : null;
    if (Array.isArray(v)) {
      var arr = [];
      for (var i = 0; i < v.length && i < 1024; i++) arr.push(safeClone(v[i], depth + 1));
      return arr;
    }
    if (typeof v === "object") {
      var out = {};
      var keys = Object.keys(v);
      for (var j = 0; j < keys.length && j < 256; j++) {
        var k = keys[j];
        if (k === "__proto__" || k === "constructor" || k === "prototype") continue;
        var c = safeClone(v[k], depth + 1);
        if (c !== undefined) out[k] = c;
      }
      return out;
    }
    return undefined;
  }

  var activeBlockKey = "0";
  var hookCursor = 0;
  var cbCounter = 0;
  var callbacksByBlock = Object.create(null);

  function ensureHooks(key){
    if (!Array.isArray(locals[key])) locals[key] = [];
    return locals[key];
  }

  function useState(initial){
    var key = activeBlockKey;
    var slots = ensureHooks(key);
    var idx = hookCursor++;
    if (idx >= slots.length) {
      slots[idx] = typeof initial === "function" ? initial() : initial;
    }
    var setter = function(next){
      var target = ensureHooks(key);
      var prev = target[idx];
      target[idx] = typeof next === "function" ? next(prev) : next;
    };
    return [slots[idx], setter];
  }

  function useReducer(reducer, initialArg, initFn){
    var key = activeBlockKey;
    var slots = ensureHooks(key);
    var idx = hookCursor++;
    if (idx >= slots.length) {
      slots[idx] = typeof initFn === "function" ? initFn(initialArg) : initialArg;
    }
    var dispatch = function(action){
      var target = ensureHooks(key);
      target[idx] = reducer(target[idx], action);
    };
    return [slots[idx], dispatch];
  }

  function useValue(sharedKey, initial){
    var k = String(sharedKey);
    if (!Object.prototype.hasOwnProperty.call(shared, k)) {
      shared[k] = typeof initial === "function" ? initial() : initial;
    }
    var setter = function(next){
      var prev = shared[k];
      shared[k] = typeof next === "function" ? next(prev) : next;
    };
    return [shared[k], setter];
  }

  function useRef(initial){
    var pair = useState({ current: initial });
    return pair[0];
  }

  function useMemo(factory, deps){
    var key = activeBlockKey;
    var slots = ensureHooks(key);
    var idx = hookCursor++;
    var entry = slots[idx];
    if (!entry || !deps || !shallowDepsEqual(entry.deps, deps)) {
      var val = factory();
      slots[idx] = { deps: deps ? deps.slice() : null, value: val };
      return val;
    }
    return entry.value;
  }

  function useCallback(fn, deps){
    return useMemo(function(){ return fn; }, deps);
  }

  function useId(){
    var idx = hookCursor++;
    return "bm-" + activeBlockKey + "-" + idx;
  }

  function serializeProps(rawProps, blockKey){
    var out = {};
    if (!rawProps || typeof rawProps !== "object") return out;
    var keys = Object.keys(rawProps);
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      if (k === "children" || k === "key" || k === "__proto__" || k === "constructor" || k === "prototype") continue;
      var v = rawProps[k];
      if (typeof v === "function") {
        var id = "cb_" + (cbCounter++);
        callbacksByBlock[blockKey][id] = v;
        out[k] = { __bmCb: id };
      } else if (v !== undefined) {
        var cloned = safeClone(v, 0);
        if (cloned !== undefined) out[k] = cloned;
      }
    }
    return out;
  }

  function flattenChildren(input, out, depth){
    if (depth > 24 || input === null || input === undefined || typeof input === "boolean") return;
    if (Array.isArray(input)) {
      for (var i = 0; i < input.length; i++) flattenChildren(input[i], out, depth + 1);
      return;
    }
    if (typeof input === "string" || typeof input === "number") {
      out.push(String(input));
      return;
    }
    if (typeof input === "object" && input.kind === "element") {
      out.push(input);
    }
  }

  var componentDepth = 0;
  function __bmJsx(type, props){
    var rawChildren = [];
    for (var i = 2; i < arguments.length; i++) rawChildren.push(arguments[i]);

    if (typeof type === "function") {
      if (++componentDepth > 24) throw new Error("component_depth_exceeded");
      try {
        var merged = {};
        if (props && typeof props === "object") {
          var pk = Object.keys(props);
          for (var j = 0; j < pk.length; j++) merged[pk[j]] = props[pk[j]];
        }
        if (rawChildren.length === 1) merged.children = rawChildren[0];
        else if (rawChildren.length > 1) merged.children = rawChildren;
        return type(merged);
      } finally {
        componentDepth--;
      }
    }

    var tag = type === __bmFrag ? "Fragment" : String(type);
    var children = [];
    flattenChildren(rawChildren, children, 0);
    if (props && props.children !== undefined && children.length === 0) {
      flattenChildren(props.children, children, 0);
    }
    return {
      kind: "element",
      tag: tag,
      props: serializeProps(props, activeBlockKey),
      children: children
    };
  }

  function renderOne(block){
    var blockKey = String(block.blockIndex);
    activeBlockKey = blockKey;
    hookCursor = 0;
    callbacksByBlock[blockKey] = Object.create(null);
    try {
      var fn = new Function(
        "__bmJsx","__bmFrag","__bmTag","useState","useValue","useReducer","useMemo","useCallback","useRef","useId","locale","theme","reducedMotion",
        block.compiledCode
      );
      var tree = fn(__bmJsx, __bmFrag, __bmTag, useState, useValue, useReducer, useMemo, useCallback, useRef, useId, locale, theme, reducedMotion);
      if (tree === null || tree === undefined || typeof tree === "boolean") {
        return { blockIndex: block.blockIndex, ok: false, error: "empty_return" };
      }
      if (typeof tree === "string" || typeof tree === "number") {
        tree = { kind: "element", tag: "Text", props: { text: String(tree) }, children: [] };
      }
      if (typeof tree !== "object" || tree.kind !== "element") {
        return { blockIndex: block.blockIndex, ok: false, error: "invalid_return_node" };
      }
      return { blockIndex: block.blockIndex, ok: true, tree: tree };
    } catch (err) {
      return { blockIndex: block.blockIndex, ok: false, error: String(err && err.message ? err.message : err) };
    }
  }

  var blocks = Array.isArray(payload.blocks) ? payload.blocks : [];

  // Phase 1: If an interaction action is dispatched, rebuild callbacks and invoke it
  if (payload.action && typeof payload.action.callbackId === "string") {
    for (var p = 0; p < blocks.length; p++) {
      renderOne(blocks[p]);
    }
    var targetKey = String(payload.action.blockIndex);
    var table = callbacksByBlock[targetKey];
    var cb = table && table[payload.action.callbackId];
    if (typeof cb === "function") {
      try {
        cb(payload.action.payload);
      } catch (cbErr) {
        return JSON.stringify({
          ok: false,
          error: "callback_failed:" + String(cbErr && cbErr.message ? cbErr.message : cbErr),
          blocks: [],
          state: { shared: safeClone(shared, 0) || {}, locals: safeClone(locals, 0) || {} }
        });
      }
    }
  }

  // Phase 2: Authoritative render pass across all linked blocks
  cbCounter = 0;
  var rendered = [];
  for (var r = 0; r < blocks.length; r++) {
    rendered.push(renderOne(blocks[r]));
  }

  // Strip non-serializable values (like useCallback functions) from persisted locals
  var cleanLocals = {};
  var localKeys = Object.keys(locals);
  for (var lk = 0; lk < localKeys.length; lk++) {
    var bk = localKeys[lk];
    var arr = locals[bk];
    if (!Array.isArray(arr)) continue;
    cleanLocals[bk] = arr.map(function(slot){
      if (slot && typeof slot === "object" && Object.prototype.hasOwnProperty.call(slot, "deps") && Object.prototype.hasOwnProperty.call(slot, "value")) {
        return { deps: safeClone(slot.deps, 0), value: safeClone(slot.value, 0) };
      }
      return safeClone(slot, 0);
    });
  }

  return JSON.stringify({
    ok: true,
    blocks: rendered,
    state: {
      shared: safeClone(shared, 0) || {},
      locals: cleanLocals
    }
  });
})`;

export function evaluateInteractiveUiInQuickJs<H extends { dispose(): void }>(
  engine: ProgramUiQuickJsEngine<H>,
  request: InteractiveUiEvalRequest,
): InteractiveUiEvalResponse {
  const emptyState: InteractiveUiStateSnapshot = {
    shared: request.state?.shared ?? {},
    locals: request.state?.locals ?? {},
  };

  if (request.blocks.length === 0) {
    return { ok: true, blocks: [], state: emptyState };
  }
  if (request.blocks.length > INTERACTIVE_UI_LIMITS.maxBlocksPerReply) {
    return { ok: false, blocks: [], state: emptyState, error: "too_many_blocks" };
  }

  const preparedBlocks: Array<{ blockIndex: number; compiledCode: string }> = [];
  const preFailed = new Map<number, string>();

  for (const blk of request.blocks) {
    if (blk.compiled) {
      preparedBlocks.push({ blockIndex: blk.blockIndex, compiledCode: blk.source });
      continue;
    }
    const transpiled = transpileInteractiveJsx(blk.source);
    if (!transpiled.ok) {
      preFailed.set(blk.blockIndex, transpiled.error);
    } else {
      preparedBlocks.push({ blockIndex: blk.blockIndex, compiledCode: transpiled.code });
    }
  }

  if (preparedBlocks.length === 0) {
    return {
      ok: true,
      blocks: request.blocks.map((b) => ({
        blockIndex: b.blockIndex,
        ok: false,
        error: preFailed.get(b.blockIndex) ?? "transpile_failed",
      })),
      state: emptyState,
    };
  }

  const encoder = new TextEncoder();
  const payloadJson = JSON.stringify({
    blocks: preparedBlocks,
    state: emptyState,
    env: request.env,
    action: request.action,
  });

  if (encoder.encode(payloadJson).length > INTERACTIVE_UI_LIMITS.maxOutputBytes * 2) {
    return { ok: false, blocks: [], state: emptyState, error: "payload_budget_exceeded" };
  }

  const runtime = engine.newRuntime();
  let vm: ReturnType<ReturnType<ProgramUiQuickJsEngine<H>["newRuntime"]>["newContext"]> | undefined;

  try {
    runtime.setMemoryLimit(INTERACTIVE_UI_LIMITS.quickJsHeapBytes);
    runtime.setMaxStackSize(INTERACTIVE_UI_LIMITS.quickJsStackBytes);
    const deadline = performance.now() + INTERACTIVE_UI_LIMITS.quickJsTimeoutMs;
    runtime.setInterruptHandler(() => performance.now() > deadline);

    vm = runtime.newContext();
    const evalScript = `${GUEST_HARNESS_SOURCE}(JSON.parse(${JSON.stringify(payloadJson)}))`;
    const result = vm.evalCode(evalScript, "betterme-interactive-ui.js");

    if (result.error) {
      result.error.dispose();
      return { ok: false, blocks: [], state: emptyState, error: "quickjs_runtime_error" };
    }

    const handle = result.value;
    if (!handle) {
      return { ok: false, blocks: [], state: emptyState, error: "quickjs_empty_result" };
    }

    let rawJson: string;
    try {
      if (vm.typeof(handle) !== "string") {
        return { ok: false, blocks: [], state: emptyState, error: "quickjs_non_string_output" };
      }
      rawJson = vm.getString(handle);
    } finally {
      handle.dispose();
    }

    if (encoder.encode(rawJson).length > INTERACTIVE_UI_LIMITS.maxOutputBytes) {
      return { ok: false, blocks: [], state: emptyState, error: "output_budget_exceeded" };
    }

    const decoded = JSON.parse(rawJson) as {
      ok?: boolean;
      error?: string;
      blocks?: Array<{ blockIndex: number; ok: boolean; tree?: unknown; error?: string }>;
      state?: InteractiveUiStateSnapshot;
    };

    if (!decoded.ok) {
      return {
        ok: false,
        blocks: [],
        state: emptyState,
        error: decoded.error ?? "guest_evaluation_failed",
      };
    }

    const nextStateJson = JSON.stringify(decoded.state ?? emptyState);
    const nextState: InteractiveUiStateSnapshot =
      encoder.encode(nextStateJson).length <= INTERACTIVE_UI_LIMITS.maxStateBytes && decoded.state
        ? decoded.state
        : emptyState;

    const byIndex = new Map<number, InteractiveUiBlockEvalResult>();
    for (const entry of decoded.blocks ?? []) {
      if (!entry.ok) {
        byIndex.set(entry.blockIndex, {
          blockIndex: entry.blockIndex,
          ok: false,
          error: entry.error ?? "render_failed",
        });
        continue;
      }
      const validated = validateInteractiveUiTree(entry.tree);
      if (!validated) {
        byIndex.set(entry.blockIndex, {
          blockIndex: entry.blockIndex,
          ok: false,
          error: "invalid_view_ir_tree",
        });
        continue;
      }
      byIndex.set(entry.blockIndex, {
        blockIndex: entry.blockIndex,
        ok: true,
        tree: validated,
      });
    }

    const finalBlocks: InteractiveUiBlockEvalResult[] = request.blocks.map((b) => {
      if (preFailed.has(b.blockIndex)) {
        return { blockIndex: b.blockIndex, ok: false, error: preFailed.get(b.blockIndex)! };
      }
      return byIndex.get(b.blockIndex) ?? { blockIndex: b.blockIndex, ok: false, error: "missing_block_result" };
    });

    return { ok: true, blocks: finalBlocks, state: nextState };
  } catch (err) {
    return {
      ok: false,
      blocks: [],
      state: emptyState,
      error: err instanceof Error ? err.message : "quickjs_invocation_failed",
    };
  } finally {
    try {
      vm?.dispose();
    } catch {
      /* Guard against QuickJS teardown assertion after stack/OOM abort */
    }
    try {
      runtime.dispose();
    } catch {
      /* Guard against QuickJS GC assertion after guest OOM/stack abort */
    }
  }
}

// ── Worker RPC Protocol ─────────────────────────────────────────────────

export interface InteractiveUiWorkerRequestMessage {
  id: number;
  kind: "interactive-ui-eval";
  request: InteractiveUiEvalRequest;
}

export interface InteractiveUiWorkerResponseMessage {
  id: number;
  kind: "interactive-ui-result";
  response: InteractiveUiEvalResponse;
}

export async function handleInteractiveUiWorkerMessage<H extends { dispose(): void }>(
  raw: unknown,
  getEngine: () => Promise<ProgramUiQuickJsEngine<H>>,
): Promise<InteractiveUiWorkerResponseMessage | undefined> {
  if (!raw || typeof raw !== "object") return undefined;
  const msg = raw as Partial<InteractiveUiWorkerRequestMessage>;
  if (msg.kind !== "interactive-ui-eval" || typeof msg.id !== "number" || !msg.request) {
    return undefined;
  }
  try {
    const engine = await getEngine();
    const response = evaluateInteractiveUiInQuickJs(engine, msg.request);
    return { id: msg.id, kind: "interactive-ui-result", response };
  } catch (err) {
    return {
      id: msg.id,
      kind: "interactive-ui-result",
      response: {
        ok: false,
        blocks: [],
        state: { shared: {}, locals: {} },
        error: err instanceof Error ? err.message : "worker_engine_failed",
      },
    };
  }
}
