import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { A2UI_BASIC } from "@better-me/agent-contracts";
import { z } from "zod";

export const A2UI_MEDIA = "application/a2ui+json";
export const BASIC_09 = "https://a2ui.org/specification/v0_9/catalogs/basic/catalog.json";
const catalogs = { "1.0": A2UI_BASIC, "v0.9.1": BASIC_09, "v0.9": BASIC_09 };
export type UiVersion = keyof typeof catalogs;
export const uiVersions = Object.keys(catalogs) as UiVersion[];
export const uiCapabilities = (version: UiVersion) => ({ supportedCatalogIds: [catalogs[version]], acceptsInlineCatalogs: false });
export const uiExtension = (version: UiVersion) => "https://a2ui.org/a2a-extension/a2ui/" + (version === "1.0" ? "v1.0" : version);

export function field(data: unknown, name: string): unknown {
  return data && typeof data === "object" && !Array.isArray(data) && Object.hasOwn(data, name)
    ? (data as Record<string, unknown>)[name] : undefined;
}
export function offersCatalog(capabilities: unknown, version: UiVersion) {
  const offered = field(field(capabilities, version), "supportedCatalogIds");
  return Array.isArray(offered) && offered.length <= 64 && offered.includes(catalogs[version]);
}

// Bound UI events to the issuing authenticated channel without retaining job
// descriptions, resume data, or a growing map of client-created surfaces.
const key = randomBytes(32);
function sign(channel: string, version: UiVersion, nonce: string) {
  return createHmac("sha256", key).update(JSON.stringify([channel, version, nonce])).digest("base64url");
}
const eventNames = z.enum(["explain", "dismiss"]);
export const uiEvent = z.object({
  surfaceId: z.string().max(100), name: eventNames, sourceComponentId: eventNames,
  timestamp: z.iso.datetime({ offset: true }), context: z.object({}).strict(),
  userMessage: z.string().max(1024).optional(), metadata: z.record(z.string(), z.unknown()).optional(),
}).strict();

export function summarySurface(channel: string, version: UiVersion, summary: string) {
  const nonce = Date.now() + "." + randomBytes(12).toString("base64url");
  const surfaceId = nonce + "." + sign(channel, version, nonce);
  return [
    { version, createSurface: { surfaceId, catalogId: catalogs[version] } },
    { version, updateComponents: { surfaceId, components: [
      { id: "root", component: "Column", children: ["summary", "hint", "explain", "dismiss"] },
      { id: "summary", component: "Text", text: summary },
      { id: "hint", component: "Text", text: " " },
      { id: "explain", component: "Button", child: "explainLabel", action: { event: { name: "explain", context: {} } } },
      { id: "explainLabel", component: "Text", text: "如何解读" },
      { id: "dismiss", component: "Button", child: "dismissLabel", action: { event: { name: "dismiss", context: {} } } },
      { id: "dismissLabel", component: "Text", text: "关闭" },
    ] } },
  ];
}

// This is an idempotent display protocol. A replay may only repeat the same
// public explanation or close the same surface. It cannot call a model or tool.
export function summaryEvent(channel: string, version: UiVersion, action: z.infer<typeof uiEvent>, explanation: string) {
  const { surfaceId, name, sourceComponentId } = action;
  const match = /^(\d{13}\.[\w-]{16})\.([\w-]{43})$/u.exec(surfaceId);
  if (!match || name !== sourceComponentId) return;
  const age = Date.now() - Number(surfaceId.slice(0, 13));
  if (age < 0 || age > 15 * 60 * 1000 || !timingSafeEqual(Buffer.from(sign(channel, version, match[1]!)), Buffer.from(match[2]!))) return;
  return name === "dismiss" ? [{ version, deleteSurface: { surfaceId } }]
    : [{ version, updateComponents: { surfaceId, components: [{ id: "hint", component: "Text", text: explanation }] } }];
}
