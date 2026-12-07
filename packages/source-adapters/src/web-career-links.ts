import { parse, type DefaultTreeAdapterTypes } from "parse5";
import { normalizeSourceUrl } from "@better-me/opportunities";
import { publicUrl } from "./adapters/common.js";

export type CareerLink = { url: string; label: string; id?: string; company?: string };

export function safeDiscoveryLink(value: string, base?: string): string | undefined {
  if (!value || value.length > 4096 || /[\\\s\p{Cc}]/u.test(value) || /%(?:25|2e|2f|5c)/i.test(value.split(/[?#]/, 1)[0]!)) return;
  try {
    const url = new URL(value, base);
    url.hash = "";
    if (url.username || url.password || url.hostname.endsWith(".") || /\.(?:test|invalid)$/i.test(url.hostname)) return;
    // Collect and navigate to public vacancy pages only. Do not visit application
    // forms, sign-in routes, arbitrary downloads or executable URL schemes.
    if (/\/(?:login|signin|sign-in|register|apply|application|account|unsubscribe)(?:\/|$)/i.test(url.pathname)
      || /\.(?:zip|exe|dmg|pdf|docx|xlsx|png|jpg|js|css)$/i.test(url.pathname)) return;
    decodeURIComponent(url.pathname);
    return publicUrl(normalizeSourceUrl(url.href));
  } catch { return undefined; }
}

export function extractCareerLinks(html: string, pageUrl: string, directoryOrigin: string): CareerLink[] {
  if (Buffer.byteLength(html) > 2 * 1024 * 1024) return [];
  const root = parse(html, { scriptingEnabled: true });
  const skip = new Set(["script", "style", "template", "noscript", "svg", "iframe", "object", "textarea"]);
  type Node = DefaultTreeAdapterTypes.Node;
  type Element = DefaultTreeAdapterTypes.Element;
  const attr = (el: Element, name: string) => el.attrs.find(a => a.name === name)?.value;
  const ignored = (node: Node) => "tagName" in node && (skip.has(node.tagName) || attr(node, "hidden") !== undefined || attr(node, "aria-hidden") === "true");
  const content = (rootNode: Node) => {
    const pending = [rootNode], parts: string[] = [];
    for (let count = 0; pending.length && count < 300; count++) {
      const node = pending.pop()!;
      if (ignored(node)) continue;
      if ("value" in node && node.nodeName === "#text") parts.push(node.value);
      else if ("childNodes" in node) pending.push(...[...node.childNodes].reverse());
    }
    return parts.join(" ").replace(/\s+/g, " ").trim().slice(0, 1200);
  };
  const isDirectory = (url: string) => new URL(url).origin === directoryOrigin;
  const result: CareerLink[] = [], pending = [root as Node], seen = new Set<string>();
  for (let count = 0; pending.length && count < 50_000 && result.length < 1600; count++) {
    const node = pending.pop()!;
    if (ignored(node)) continue;
    if ("tagName" in node && node.tagName === "link" && attr(node, "rel")?.toLowerCase() === "sitemap") {
      const href = attr(node, "href"), url = href && safeDiscoveryLink(href, pageUrl);
      if (url && !seen.has(url)) { seen.add(url); result.push({ url, label: "sitemap" }); }
    } else if ("tagName" in node && node.tagName === "a") {
      const href = attr(node, "href"), url = href && safeDiscoveryLink(href, pageUrl);
      if (url && !seen.has(url)) {
        seen.add(url);
        const label = content(node), id = attr(node, "id");
        // The public directory supplies its employer in a separate visible span.
        const company = isDirectory(pageUrl) && node.childNodes.flatMap(child => "childNodes" in child ? child.childNodes : [])
          .find(child => "tagName" in child && attr(child, "class")?.split(/\s+/).includes("js"));
        result.push({ url, label, ...(id ? { id } : {}), ...(company ? { company: content(company).split("·")[0]?.trim() } : {}) });
      }
    } else if ("childNodes" in node) pending.push(...[...node.childNodes].reverse());
  }
  return result;
}
