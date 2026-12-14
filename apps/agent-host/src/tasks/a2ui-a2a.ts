import { z } from "zod";
import {
  A2UI_MEDIA, field, offersCatalog, summaryEvent, summarySurface, uiCapabilities, uiEvent, uiExtension, uiVersions,
} from "../kernel/a2ui-interop.js";
import type { structureMatchJd } from "../kernel/jd-match.js";

export const a2uiExtensions = uiVersions.map(version => ({
  uri: uiExtension(version), required: false, params: uiCapabilities(version), description: "Interactive JD summary",
}));
export const uiPart = z.object({
  metadata: z.object({ mimeType: z.literal(A2UI_MEDIA) }),
  mediaType: z.literal(A2UI_MEDIA).optional(),
  data: z.tuple([z.object({ version: z.string().max(16), action: uiEvent }).strict()]),
}).strict();
export function jdPresentation(ownerId: string, contextId: string, metadata: unknown, modes?: string[]) {
  if (modes?.length && !modes.includes(A2UI_MEDIA)) return;
  const version = uiVersions.find(v => offersCatalog(field(metadata,
    v === "1.0" ? "a2uiRendererCapabilities" : "a2uiClientCapabilities"), v));
  if (!version) return;
  const channel = JSON.stringify(["a2a", ownerId, contextId]);
  const part = (data: unknown[]) => ({ data, mediaType: A2UI_MEDIA, metadata: { mimeType: A2UI_MEDIA } });
  return {
    uri: uiExtension(version),
    create: (jd: ReturnType<typeof structureMatchJd>) => part(summarySurface(channel, version,
      "岗位职责 " + jd.responsibilities.length + " 条 · 任职要求 " + jd.requirements.length + " 条 · 加分项 " + jd.preferences.length + " 条")),
    respond(input: z.infer<typeof uiPart>) {
      const [message] = input.data;
      if (message.version !== version) return;
      const messages = summaryEvent(channel, version, message.action, "数量来自已识别的岗位描述条目。请结合原文区分硬性要求与优先条件。");
      return messages && part(messages);
    },
  };
}
