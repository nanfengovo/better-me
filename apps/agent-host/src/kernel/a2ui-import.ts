import { A2UI_BASIC, A2uiCardSchema } from "@better-me/agent-contracts";
import { z } from "zod";
import { CareerTaskError } from "../tasks/evidence.js";
import { A2UI_MEDIA, BASIC_09, field } from "./a2ui-interop.js";

type Row = Record<string, unknown>;
const record = (data: unknown): data is Row => !!data && typeof data === "object" && !Array.isArray(data);
const invalid = (): never => { throw new CareerTaskError("invalid_a2ui_import", 422); };
const BASIC_08 = "https://a2ui.org/specification/v0_8/standard_catalog_definition.json";
const id = z.string().min(1).max(256).refine(value => !["prototype", "__proto__", "constructor"].includes(value));
const children = z.object({ explicitList: z.array(id).max(256) }).strict();
const v08 = z.tuple([
  z.object({ surfaceUpdate: z.object({ surfaceId: id, components: z.array(z.object({
    id, component: z.union([
      z.object({ Text: z.object({ text: z.object({ literalString: z.string() }).strict() }).strict() }).strict(),
      z.object({ Row: z.object({ children }).strict() }).strict(),
      z.object({ Column: z.object({ children }).strict() }).strict(),
      z.object({ Card: z.object({ child: id }).strict() }).strict(),
    ]),
  }).strict()).min(1).max(256) }).strict() }).strict(),
  z.object({ beginRendering: z.object({ surfaceId: id, root: id, catalogId: z.literal(BASIC_08).optional() }).strict() }).strict(),
]);

// v0.8 used arbitrary root IDs, typed literals and wrapped component names.
// Only complete static trees are portable. Do not infer scripts or dynamic data.
function from08(list: unknown[]) {
  const parsed = v08.safeParse(list);
  if (!parsed.success) return invalid();
  const [{ surfaceUpdate }, { beginRendering }] = parsed.data;
  const { surfaceId } = surfaceUpdate;
  const names = new Map(surfaceUpdate.components.map(({ id }, index) => [id, id === beginRendering.root ? "root" : "item" + index]));
  if (surfaceId !== beginRendering.surfaceId || !names.has(beginRendering.root) || names.size !== surfaceUpdate.components.length) return invalid();
  const ref = (key: string) => names.get(key) ?? invalid();
  const components = surfaceUpdate.components.map(({ id: key, component: node }) => {
    const id = ref(key);
    if ("Text" in node) return { id, component: "Text", text: node.Text.text.literalString };
    if ("Card" in node) return { id, component: "Card", child: ref(node.Card.child) };
    const row = "Row" in node;
    return { id, component: row ? "Row" : "Column", children: (row ? node.Row : node.Column).children.explicitList.map(ref) };
  });
  return [{ version: "1.0", createSurface: { surfaceId, catalogId: A2UI_BASIC } },
    { version: "1.0", updateComponents: { surfaceId, components } }];
}

const path = z.object({ path: z.string().startsWith("/") }).strict().transform(({ path }) => ({ "@path": path }));
const literal = z.union([z.string(), z.number().finite(), z.boolean()]);
const stringValue = z.union([z.string(), path]);
const event = z.object({ name: id, context: z.record(id, z.union([literal, path])).optional() }).strict();
const node09 = z.discriminatedUnion("component", [
  z.object({ id, component: z.literal("Text"), text: stringValue }).strict(),
  z.object({ id, component: z.literal("TextField"), label: stringValue, value: stringValue.optional() }).strict(),
  z.object({ id, component: z.literal("Button"), child: id, action: z.object({ event }).strict() }).strict(),
  z.object({ id, component: z.literal("Card"), child: id }).strict(),
  z.object({ id, component: z.enum(["Column", "Row"]), children: z.array(id).max(256) }).strict(),
]);
const v09 = z.union([
  z.object({ createSurface: z.object({ surfaceId: id, catalogId: z.literal(BASIC_09), sendDataModel: z.boolean().optional() }).strict() }).strict(),
  z.object({ updateComponents: z.object({ surfaceId: id, components: z.array(node09).min(1).max(256) }).strict() }).strict(),
  z.object({ updateDataModel: z.object({ surfaceId: id, path: z.string().optional(), value: z.union([literal, z.record(id, literal)]) }).strict() }).strict(),
]);
function from09(list: unknown[], version: string) {
  return list.map(message => {
    if (!record(message) || message.version !== version) return invalid();
    const { version: _old, ...body } = message;
    const parsed = v09.safeParse(body);
    if (!parsed.success) return invalid();
    const op = parsed.data;
    return "createSurface" in op
      ? { version: "1.0", createSurface: { ...op.createSurface, catalogId: A2UI_BASIC } }
      : { version: "1.0", ...op };
  });
}

function isUiPart(value: unknown) {
  return field(field(value, "metadata"), "mimeType") === A2UI_MEDIA;
}
function fromMcp(result: Row) {
  const meta = field(result._meta, "org.a2ui/ui");
  const embedded = Array.isArray(result.content) ? result.content.filter(item =>
    field(item, "type") === "resource" && field(field(item, "resource"), "mimeType") === A2UI_MEDIA) : [];
  if (!meta && !embedded.length) return;
  if (embedded.length > 128 || result.isError || (result.resultType !== undefined && result.resultType !== "complete") ||
      field(meta, "resourceUri") !== undefined) return invalid();
  const lists: unknown[] = [];
  let remaining = 128 * 1024;
  for (const item of embedded) {
    const audience = field(item.annotations, "audience");
    if (audience !== undefined && (!Array.isArray(audience) || !audience.includes("user"))) continue;
    const text = item.resource.text;
    if (typeof text !== "string" || (remaining -= Buffer.byteLength(text)) < 0) return invalid();
    try { lists.push(JSON.parse(text)); } catch { return invalid(); }
  }
  if (field(meta, "messages") !== undefined) lists.push(field(meta, "messages"));
  if (!lists.length || !lists.every(Array.isArray)) return invalid();
  return lists.flat();
}

// Decode self-contained display payloads only. Never dereference a resource,
// use remote catalogs, forward credentials or route an event to a remote tool.
export function importedA2ui(wire: unknown) {
  let list: unknown;
  if (Array.isArray(wire)) list = wire;
  else if (!record(wire)) return;
  else if (wire.type === "a2ui" && Array.isArray(wire.messages)) {
    if (field(wire.messages[0], "version") === "1.0") return; // private task protocol
    list = wire.messages;
  } else {
    const message = record(wire.message) ? wire.message : wire;
    const parts = Array.isArray(message.parts) && message.role === "ROLE_AGENT" ? message.parts.filter(isUiPart) : [];
    const part = isUiPart(wire) ? wire : parts[0];
    if (part) {
      if (parts.length > 1 || (part.mediaType !== undefined && part.mediaType !== A2UI_MEDIA)) return invalid();
      list = part.data;
    } else list = fromMcp(wire);
    if (list === undefined && !part) return;
  }
  if (!Array.isArray(list) || !list.length || list.length > 128) return invalid();
  const version = field(list[0], "version");
  const messages = version === "1.0" ? list : version === "v0.9" || version === "v0.9.1" ? from09(list, version) : from08(list);
  const result = A2uiCardSchema.safeParse({ type: "a2ui", messages });
  if (!result.success || !result.data.messages.some(m => m.createSurface) ||
      result.data.messages.some(m => m.callRendererFunction || m.agentFunctionResponse || m.deleteSurface)) return invalid();
  // Reject nested calls too, including later data-bound expressions.
  const executable = (value: unknown): boolean => record(value)
    ? Object.hasOwn(value, "@call") || Object.values(value).some(executable)
    : Array.isArray(value) && value.some(executable);
  if (executable(result.data)) return invalid();
  return result.data;
}
