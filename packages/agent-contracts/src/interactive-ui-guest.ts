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
  /** Captured from the rendered range, never inferred from its mutable value or label. */
  sliderOrigin?: string;
}

/** Capture a rendered range before queuing input. The guest rechecks its own
 * freshly rebuilt callback and tree before invoking it. */
export function interactiveUiSliderOrigin(tree: InteractiveUiElementNode | undefined, callbackId: string): string | undefined {
  if (!tree) return;
  const ref = tree.props.onChange;
  if (tree.tag === "Slider" && ref && typeof ref === "object" && "__bmCb" in ref && ref.__bmCb === callbackId) {
    return typeof tree.props.__bmSliderOrigin === "string" ? tree.props.__bmSliderOrigin : "";
  }
  for (const child of tree.children) {
    if (typeof child === "string") continue;
    const origin = interactiveUiSliderOrigin(child, callbackId);
    if (origin !== undefined) return origin;
  }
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
  var setterSlots = new WeakMap();
  var componentPath = [];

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
    setterSlots.set(setter, ["local", key, idx]);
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
    setterSlots.set(dispatch, ["reducer", key, idx]);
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
    setterSlots.set(setter, ["shared", k]);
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
      if (k === "__bmSite" || k === "__bmSliderOrigin") continue;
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
      componentPath.push(props && [props.__bmSite, props.key]);
      try {
        var merged = {};
        if (props && typeof props === "object") {
          var pk = Object.keys(props);
          for (var j = 0; j < pk.length; j++) if (pk[j] !== "__bmSite") merged[pk[j]] = props[pk[j]];
        }
        if (rawChildren.length === 1) merged.children = rawChildren[0];
        else if (rawChildren.length > 1) merged.children = rawChildren;
        return type(merged);
      } finally {
        componentPath.pop();
        componentDepth--;
      }
    }

    var tag = type === __bmFrag ? "Fragment" : String(type);
    var children = [];
    flattenChildren(rawChildren, children, 0);
    if (props && props.children !== undefined && children.length === 0) {
      flattenChildren(props.children, children, 0);
    }
    var serialized = serializeProps(props, activeBlockKey);
    if (/^(slider|range)$/i.test(tag) && props && typeof props.onChange === "function") {
      serialized.__bmSliderOrigin = JSON.stringify([componentPath, props.__bmSite, props.key, setterSlots.get(props.onChange)]);
    }
    return {
      kind: "element",
      tag: tag,
      props: serialized,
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

  function matchesSlider(tree, action){
    var matches = 0, enabled = false;
    function visit(node) {
      if (!node || node.kind !== "element") return;
      var props = node.props;
      if (/^(slider|range)$/i.test(node.tag) && props && props.__bmSliderOrigin === action.sliderOrigin) {
        matches++;
        enabled = props.disabled !== true && props.onChange && props.onChange.__bmCb === action.callbackId;
      }
      if (Array.isArray(node.children)) node.children.forEach(visit);
    }
    visit(tree);
    return matches === 1 && enabled;
  }

  // Phase 1: If an interaction action is dispatched, rebuild callbacks and invoke it
  if (payload.action) {
    var target;
    for (var p = 0; p < blocks.length; p++) {
      var before = renderOne(blocks[p]);
      if (before.blockIndex === payload.action.blockIndex) target = before;
    }
    var targetKey = String(payload.action.blockIndex);
    var table = callbacksByBlock[targetKey];
    var cb = table && table[payload.action.callbackId];
    if (!target || !target.ok || typeof cb !== "function" ||
        (payload.action.sliderOrigin !== undefined && !matchesSlider(target.tree, payload.action))) {
      return JSON.stringify({ ok: false, error: "stale_callback" });
    }
    try {
      cb(payload.action.payload);
    } catch (cbErr) {
      return JSON.stringify({
        ok: false,
        error: "callback_failed:" + String(cbErr && cbErr.message ? cbErr.message : cbErr)
      });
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
    return { ok: !request.action, blocks: [], state: emptyState };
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
      ok: !request.action,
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

    const nextState = decoded.state && encoder.encode(JSON.stringify(decoded.state)).length <= INTERACTIVE_UI_LIMITS.maxStateBytes
      ? decoded.state : undefined;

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

    const action = request.action;
    if (action) {
      const target = finalBlocks.find(b => b.blockIndex === action.blockIndex);
      if (!target?.ok || !target.tree) {
        return { ok: false, blocks: [], state: emptyState, error: target?.error ?? "missing_action_target" };
      }
      if (!nextState) return { ok: false, blocks: [], state: emptyState, error: "invalid_action_state" };
    }
    return { ok: true, blocks: finalBlocks, state: nextState ?? emptyState };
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

// Bound a round trip even for pathological callbacks. Each sample retains
// its own QuickJS runtime, 750 ms watchdog, output limit and validation.
export const INTERACTIVE_UI_MAX_SLIDER_BATCH = 6;

export interface InteractiveUiWorkerRequestMessage {
  id: number;
  kind: "interactive-ui-eval";
  request: InteractiveUiEvalRequest;
  /** Following inputs for the same callback. Never exposed to authored JS. */
  sliderTail?: readonly number[];
}

export interface InteractiveUiWorkerResponseMessage {
  id: number;
  kind: "interactive-ui-result";
  response: InteractiveUiEvalResponse;
  sliderTail?: InteractiveUiEvalResponse[];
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
  const { action } = msg.request;
  const tail = msg.sliderTail;
  if (tail !== undefined && (
    !action || !Number.isFinite(action.payload) || !Array.isArray(tail) ||
    !tail.length || tail.length >= INTERACTIVE_UI_MAX_SLIDER_BATCH ||
    !Array.from(tail).every(Number.isFinite)
  )) return undefined;
  try {
    const engine = await getEngine();
    let request = msg.request;
    // Direct RPC callers may not have a rendered view. Bind the batch to the
    // initial range once. The browser always supplies its captured origin.
    if (tail && action && action.sliderOrigin === undefined) {
      const initial = evaluateInteractiveUiInQuickJs(engine, { ...request, action: undefined });
      const tree = initial.blocks.find(block => block.blockIndex === action.blockIndex)?.tree;
      request = { ...request, action: { ...action, sliderOrigin: interactiveUiSliderOrigin(tree, action.callbackId) ?? "" } };
    }
    const response = evaluateInteractiveUiInQuickJs(engine, request);
    const result: InteractiveUiWorkerResponseMessage = { id: msg.id, kind: "interactive-ui-result", response };
    if (tail && request.action) {
      // Mirror the controller's FIFO state transitions. A throwing callback
      // must not leak tentative state into the next, independently run input.
      let state = response.ok ? response.state : msg.request.state;
      result.sliderTail = [];
      for (const payload of tail) {
        const next = evaluateInteractiveUiInQuickJs(engine, {
          ...request, state, action: { ...request.action, payload },
        });
        if (next.ok) state = next.state;
        result.sliderTail.push(next);
      }
    }
    return result;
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
