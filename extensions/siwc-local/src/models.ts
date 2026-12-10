// Modified from openai/sign-in-with-chatgpt-devkit (2026-11-22):
// Support optional trusted fetch implementation and deduplicate slugs.
import { apiError, ChatGPTError, fetchRemote, isObject, jsonResponse } from "./errors.js";
import type { ChatGPTModel } from "./types.js";

export async function listModels(accessToken: string, signal: AbortSignal, fetchImpl: typeof fetch = fetch): Promise<ChatGPTModel[]> {
  const response = await fetchRemote("https://api.openai.com/v1/models", {
    headers: { authorization: `Bearer ${accessToken}`, accept: "application/json" },
    signal,
  }, 30_000, fetchImpl);
  const body = await jsonResponse(response);
  if (!response.ok) throw apiError(body, response.status, response.headers.get("x-request-id"));
  if (!isObject(body) || !Array.isArray(body.models)) {
    throw new ChatGPTError("invalid_model_catalog", "ChatGPT returned an unexpected model catalog. Try again.", true, response.status);
  }
  const result: ChatGPTModel[] = [];
  const seen = new Set<string>();
  for (const model of body.models) {
    // `visibility` is a presentation hint from the account catalog, not an
    // availability check. The ChatGPT UI can return selectable models with
    // `hidden`, `experimental`, or no visibility value; only the model's
    // identity and display label determine whether it can be offered here.
    if (!isObject(model)) continue;
    if (typeof model.slug !== "string" || !model.slug.trim() || model.slug.length > 200 ||
        typeof model.display_name !== "string" || !model.display_name.trim() || model.display_name.length > 200) {
      throw new ChatGPTError("invalid_model_catalog", "ChatGPT returned an incomplete model listing. Try again.", true, response.status);
    }
    if (seen.has(model.slug)) continue;
    seen.add(model.slug);
    result.push({ slug: model.slug, displayName: model.display_name });
  }
  return result;
}
