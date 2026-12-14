import { AgentFunction, Catalog, MessageProcessor, NodeResolver, createFunctionImplementation, effect, getValue, RELAXED_VALIDATION } from "@a2ui/web_core";
import { AgentToRendererMessageSchema, RendererToAgentMessageSchema } from "@a2ui/web_core/v1_0";
import { basicCatalog, OpenUrlApi, setMarkdownRenderer } from "@a2ui/web_core/catalogs/basic/v1";
import { renderA2uiNode, type WebComponentImplementation } from "@a2ui/web_core/universal";
import { html, nothing, render } from "lit";
import { A2UI_BASIC, A2UI_TASK, A2uiSubmissionSchema, type A2uiCard, type A2uiSubmission } from "@better-me/agent-contracts";

function https(value: unknown) {
  if (typeof value !== "string" || !/^https:\/\//i.test(value)) return;
  try {
    const url = new URL(value);
    if (!url.username && !url.password) return url.href;
  } catch { /* Fail closed for malformed links. */ }
}

// A dynamic @path can change after validation. Check the resolved URL(s) on
// every render, immediately before a native element would initiate a request.
function privateMedia(entry: WebComponentImplementation): WebComponentImplementation {
  if (!["Image", "AudioPlayer", "Video"].includes(entry.name)) return entry;
  const tagName = "bm-" + entry.tagName;
  type MediaElement = HTMLElement & {
    controller: { props?: { url?: string; posterUrl?: string } };
    render(): unknown;
    requestUpdate(): void;
  };
  const Base = entry.element as new () => MediaElement;
  class PrivateMedia extends Base {
    static tagName = tagName;
    private approved?: string;
    render() {
      const props = this.controller.props;
      if (!props) return nothing;
      const remote: string[] = [];
      for (const value of [props.url, props.posterUrl]) {
        if (!value || /^data:(?:image\/(?:png|jpeg|gif|webp)|audio\/(?:ogg|mpeg|wav)|video\/(?:mp4|webm));base64,[a-z\d+/=]+$/i.test(value)) continue;
        const url = https(value);
        if (!url) return html`<span role="status">媒体地址不可用</span>`;
        remote.push(url);
      }
      const key = JSON.stringify(remote);
      if (remote.length && this.approved !== key) {
        return html`<button type="button" @click=${(e: Event) => {
          if (e.isTrusted && window.confirm("允许向以下地址请求媒体？\n" + remote.join("\n"))) {
            this.approved = key;
            this.requestUpdate();
          }
        }}>加载外部媒体 · ${new URL(remote[0]!).hostname}</button>`;
      }
      return super.render();
    }
  }
  return { ...entry, tagName, element: PrivateMedia };
}

// SDK Markdown hosts accept HTML. Keep the text literal, including user data.
setMarkdownRenderer(async text => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;"));
const openUrl = createFunctionImplementation(OpenUrlApi, ({ url }) => {
  const target = https(url);
  if (!target) throw new Error("An absolute HTTPS URL is required");
  if (window.confirm("在浏览器中打开？\n" + target)) window.open(target, "_blank", "noopener,noreferrer");
});
const catalog = basicCatalog.withEntries(
  [...basicCatalog.components.values()].map(privateMedia),
  [...basicCatalog.functions.values()].map(fn => fn.name === "openUrl" ? openUrl : fn),
);

// These two functions use a separate catalog. Never change the meaning of
// an official Basic function or grant a model access to arbitrary Host tools.
const taskTurn = new AgentFunction({
  name: "taskTurn", returnType: "string",
  schema: { type: "object", properties: {}, additionalProperties: false },
  handler: () => { throw new Error("Host-only function"); },
});
const rendererVersion = createFunctionImplementation({
  name: "rendererVersion", returnType: "string", schema: taskTurn.schema, allowedCallers: "rendererOrAgent",
}, () => "1.0");
const taskCatalog = new Catalog<WebComponentImplementation>(A2UI_TASK, "1.0", [], [rendererVersion])
  .copyWith({ agentFunctions: [taskTurn] });

const RESERVED_KEYS = new Set(["__proto__", "prototype", "constructor"]);
const INCOMING_OPS = new Set([
  "createSurface",
  "updateComponents",
  "updateDataModel",
  "deleteSurface",
  "callRendererFunction",
  "agentFunctionResponse",
]);
const MAX_A2UI_MESSAGES = 128;
const MAX_A2UI_NODES = 8192;
const MAX_A2UI_BYTES = 128 * 1024;
const textEncoder = new TextEncoder();

const isPlainObj = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v) && [Object.prototype, null].includes(Object.getPrototypeOf(v));
const isValidId = (v: unknown): v is string =>
  typeof v === "string" && v.trim().length > 0 && v.length <= 256 && !RESERVED_KEYS.has(v);
const isValidPointer = (v: unknown): boolean =>
  typeof v === "string" &&
  v.length <= 512 &&
  v.split("/").length <= 32 &&
  v.split("/").every(p => !RESERVED_KEYS.has(p) && !/~(?![01])/u.test(p) && (!/^\d+$/.test(p) || Number(p) < 4096));

function measureBoundedMessage(value: unknown, remainingNodes: number): number | null {
  let remaining = remainingNodes;
  const visit = (v: unknown, depth: number): boolean => {
    if (--remaining < 0 || depth > 32) return false;
    if (v === null || typeof v === "boolean" || typeof v === "string" || Number.isFinite(v)) return true;
    if (Array.isArray(v)) return v.length <= 512 && v.every(x => visit(x, depth + 1));
    if (!isPlainObj(v)) return false;
    return Object.entries(v).every(([k, x]) => !RESERVED_KEYS.has(k) && (k !== "@path" || isValidPointer(x)) && visit(x, depth + 1));
  };
  return visit(value, 0) ? remaining : null;
}

type TranscriptSurface = { nodes: Map<string, Record<string, unknown>>; listBound: number };

function measureSurfaceLists(surface: TranscriptSurface, value: unknown): void {
  if (Array.isArray(value)) {
    surface.listBound = Math.max(surface.listBound, value.length);
    for (const item of value) measureSurfaceLists(surface, item);
  } else if (isPlainObj(value)) {
    for (const item of Object.values(value)) measureSurfaceLists(surface, item);
  }
}

function isSafeSurfaceGraph(surface: TranscriptSurface): boolean {
  const path = new Set<string>();
  let budget = 2048;
  const visit = (key: unknown, depth: number, copies: number): boolean => {
    budget -= copies;
    if (!isValidId(key) || budget < 0 || depth > 48 || path.has(key)) return false;
    const node = surface.nodes.get(key);
    if (!node) return true;
    path.add(key);
    for (const ref of [node.child, node.trigger, node.content]) {
      if (typeof ref === "string" && !visit(ref, depth + 1, copies)) return false;
    }
    if (Array.isArray(node.children) && !node.children.every(c => visit(c, depth + 1, copies))) return false;
    if (
      isPlainObj(node.children) &&
      (!isValidPointer(node.children.path) || !visit(node.children.componentId, depth + 1, copies * surface.listBound))
    ) {
      return false;
    }
    if (Array.isArray(node.tabs) && !node.tabs.every(t => isPlainObj(t) && visit(t.child, depth + 1, copies))) return false;
    path.delete(key);
    return true;
  };
  return visit("root", 0, 1);
}

type Envelope = Record<string, unknown>;
/** Private task transport. Outgoing envelopes are queued locally until consent. */
export function a2uiSession(onOutput: (message: Envelope) => void) {
  let disposed = false;
  let messageCount = 0;
  let totalBytes = 2; // "[]" JSON overhead
  let remainingNodeBudget = MAX_A2UI_NODES - 1; // root array node
  const surfaces = new Map<string, TranscriptSurface>();
  const calls = new Set<string>();
  const responses = new Set<string>();
  const processor = new MessageProcessor([catalog, taskCatalog], undefined, {
    version: "1.0", unifiedOutbound: true, defaultTimeoutMs: 120_000,
    validationConfig: { ...RELAXED_VALIDATION, allowUnknownElements: false },
    outboundListener: message => {
      if (disposed) return;
      const result = RendererToAgentMessageSchema.safeParse(message);
      if (result.success) onOutput(result.data);
    },
  });
  function receive(messages: A2uiCard["messages"]) {
    if (disposed) throw new Error("A2UI session closed");
    if (!Array.isArray(messages)) throw new Error("A2UI messages must be an array");
    const nextCount = messageCount + messages.length;
    if (nextCount < 1 || nextCount > MAX_A2UI_MESSAGES) {
      throw new Error(`A2UI transcript message count out of bounds: ${nextCount}`);
    }
    let nextBytes = totalBytes;
    let nextRemainingNodes = remainingNodeBudget;
    const stagedSurfaces = new Map<string, TranscriptSurface>(
      [...surfaces.entries()].map(([k, s]) => [k, { nodes: new Map(s.nodes), listBound: s.listBound }]),
    );
    const stagedCalls = new Set(calls);
    const stagedResponses = new Set(responses);
    const batch: Array<ReturnType<typeof AgentToRendererMessageSchema.parse>> = [];

    for (let idx = 0; idx < messages.length; idx++) {
      const m = messages[idx];
      if (!isPlainObj(m)) throw new Error("Invalid A2UI message object");
      const remaining = measureBoundedMessage(m, nextRemainingNodes);
      if (remaining === null) throw new Error("A2UI message exceeds structural bounds");
      nextRemainingNodes = remaining;
      const encodedLen = textEncoder.encode(JSON.stringify(m)).byteLength + (messageCount + idx > 0 ? 1 : 0);
      nextBytes += encodedLen;
      if (nextBytes > MAX_A2UI_BYTES) throw new Error("A2UI transcript exceeds byte limit");

      const keys = Object.keys(m).filter(k => k !== "version");
      if (m.version !== "1.0" || keys.length !== 1 || !INCOMING_OPS.has(keys[0]!)) {
        throw new Error("Invalid A2UI incoming envelope");
      }
      const name = keys[0]!;
      const body = m[name];
      if (!isPlainObj(body)) throw new Error("Invalid A2UI envelope body");
      const key = body.surfaceId;

      if (name === "agentFunctionResponse") {
        if (
          !isValidId(body.functionCallId) ||
          stagedResponses.has(body.functionCallId) ||
          Object.hasOwn(body, "value") === Object.hasOwn(body, "error") ||
          ("error" in body && (!isPlainObj(body.error) || !isValidId(body.error.code) || typeof body.error.message !== "string"))
        ) {
          throw new Error("Invalid A2UI agentFunctionResponse");
        }
        stagedResponses.add(body.functionCallId);
      } else if (name === "callRendererFunction") {
        const fn = body.callFunction;
        if (
          !isValidId(body.functionCallId) ||
          stagedCalls.has(body.functionCallId) ||
          (key !== undefined && !isValidId(key)) ||
          !isPlainObj(fn) ||
          !isValidId(fn["@call"]) ||
          (fn.catalogId !== A2UI_BASIC && fn.catalogId !== A2UI_TASK) ||
          (fn.args !== undefined && !isPlainObj(fn.args))
        ) {
          throw new Error("Invalid A2UI callRendererFunction");
        }
        stagedCalls.add(body.functionCallId);
      } else {
        if (!isValidId(key)) throw new Error("Invalid A2UI surfaceId");
        if (name === "createSurface") {
          if (
            stagedSurfaces.has(key) ||
            stagedSurfaces.size >= 8 ||
            (body.catalogId !== undefined && body.catalogId !== A2UI_BASIC) ||
            (body.sendDataModel !== undefined && typeof body.sendDataModel !== "boolean") ||
            (body.dataModel !== undefined && !isPlainObj(body.dataModel))
          ) {
            throw new Error("Invalid A2UI createSurface");
          }
          const created: TranscriptSurface = { nodes: new Map(), listBound: 1 };
          measureSurfaceLists(created, body.dataModel);
          stagedSurfaces.set(key, created);
        } else {
          const surface = stagedSurfaces.get(key);
          if (!surface) throw new Error(`Unknown A2UI surface: ${key}`);
          if (name === "deleteSurface") {
            stagedSurfaces.delete(key);
          } else if (name === "updateDataModel") {
            if (
              !Object.hasOwn(body, "value") ||
              (body.path !== undefined && (!isValidPointer(body.path) || !String(body.path).startsWith("/")))
            ) {
              throw new Error("Invalid A2UI updateDataModel");
            }
            measureSurfaceLists(surface, body.value);
            for (const segment of String(body.path ?? "").split("/")) {
              if (/^\d+$/.test(segment)) surface.listBound = Math.max(surface.listBound, Number(segment) + 1);
            }
            if (!isSafeSurfaceGraph(surface)) throw new Error("Unsafe A2UI surface graph");
          } else if (name === "updateComponents" || body.components !== undefined) {
            if (!Array.isArray(body.components)) throw new Error("Invalid A2UI components");
            const seen = new Set<string>();
            for (const c of body.components) {
              if (
                !isPlainObj(c) ||
                !isValidId(c.id) ||
                seen.has(c.id) ||
                !isValidId(c.component) ||
                !basicCatalog.components.has(c.component) ||
                (c["@catalogId"] !== undefined && c["@catalogId"] !== A2UI_BASIC)
              ) {
                throw new Error("Invalid A2UI component definition");
              }
              if (c.component === "ChoicePicker") measureSurfaceLists(surface, c.options);
              seen.add(c.id);
              surface.nodes.set(c.id, c);
            }
            if (surface.nodes.size > 256 || !isSafeSurfaceGraph(surface)) {
              throw new Error("A2UI surface graph exceeds bounds");
            }
          }
        }
      }

      batch.push(AgentToRendererMessageSchema.parse(m));
    }

    messageCount = nextCount;
    totalBytes = nextBytes;
    remainingNodeBudget = nextRemainingNodes;
    surfaces.clear();
    for (const [k, s] of stagedSurfaces) surfaces.set(k, s);
    calls.clear();
    for (const c of stagedCalls) calls.add(c);
    responses.clear();
    for (const r of stagedResponses) responses.add(r);

    return processor.processMessagesWithErrors(batch);
  }
  function submission(replyId: string, actionIndex: number, messages: Envelope[]): A2uiSubmission {
    const data = processor.getRendererDataModel("1.0");
    return A2uiSubmissionSchema.parse(structuredClone({
      replyId, actionIndex, messages,
      a2uiRendererCapabilities: processor.getRendererCapabilities({ versions: ["1.0"] }),
      ...(data ? { a2uiRendererDataModel: data } : {}),
    }));
  }
  function mount(container: HTMLElement) {
    const cleanup = new Map<string, () => void>();
    const sync = () => {
      const live = processor.getSurfaces();
      for (const [id, teardown] of cleanup) {
        if (!live.has(id)) { teardown(); cleanup.delete(id); }
      }
      for (const surface of live.values()) {
        if (cleanup.has(surface.id)) continue;
        const host = document.createElement("div");
        host.dataset.surface = surface.id;
        container.append(host);
        const resolver = new NodeResolver(surface);
        const stop = effect(() => {
          const node = getValue(resolver.rootNode);
          render(node ? renderA2uiNode(node) : nothing, host);
        });
        cleanup.set(surface.id, () => {
          stop();
          render(nothing, host);
          resolver.dispose();
          host.remove();
        });
      }
    };
    const created = processor.onSurfaceCreated(sync);
    const deleted = processor.onSurfaceDeleted(sync);
    function detach() {
      created.unsubscribe();
      deleted.unsubscribe();
      cleanup.forEach(fn => fn());
      cleanup.clear();
    }
    try { sync(); } catch (err) { detach(); throw err; }
    return detach;
  }
  function dispose() {
    disposed = true;
    processor.dispose();
  }
  return { receive, mount, submission, dispose, callAgentFunction: processor.callAgentFunction.bind(processor) };
}
