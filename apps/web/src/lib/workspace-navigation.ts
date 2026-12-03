import { useCallback, useEffect, useRef, useState } from "react";
import { z } from "zod";
import { useRecoveryField, useWorkspaceRecovery } from "./use-workspace-recovery";

export const PageSchema = z.enum(["home", "resume", "opportunities", "resources", "atlas", "agent", "growth", "autopilot"]);
export type WorkspacePage = z.infer<typeof PageSchema>;
export type WorkspaceTab = "content" | "design";
export type AgentWorkspaceMode = "advisor" | "growth" | "studio";
const NavigationSchema = z.object({ page: PageSchema, workspaceTab: z.enum(["content", "design"]), agentMode: z.enum(["advisor", "growth", "studio"]) }).strict();
const WORKSPACE_PAGE_ALIASES: Record<string, WorkspacePage> = {
  sources: "resources",
  knowledge: "resources",
  continuity: "home",
};

export function workspacePageFromSearch(search: string) {
  const raw = new URLSearchParams(search).get("workspace")?.trim().toLowerCase();
  if (!raw) return undefined;
  const page = PageSchema.safeParse(WORKSPACE_PAGE_ALIASES[raw] ?? raw);
  return page.success ? page.data : undefined;
}

function normalizeWorkspaceSearchUrl(resolvedPage: WorkspacePage) {
  if (typeof window === "undefined") return;
  try {
    const url = new URL(window.location.href);
    const current = url.searchParams.get("workspace");
    if (current && current !== resolvedPage) {
      url.searchParams.set("workspace", resolvedPage);
      window.history.replaceState(window.history.state, "", url);
    }
  } catch { /* Ignore opaque URLs in non-browser harnesses. */ }
}

export function useWorkspaceNavigation() {
  const recovery = useWorkspaceRecovery("navigation", NavigationSchema, (): z.infer<typeof NavigationSchema> => ({ page: workspacePageFromSearch(window.location.search) ?? "resume", workspaceTab: "content", agentMode: "advisor" }));
  const [page, updatePage] = useRecoveryField(recovery, "page");
  const [workspaceTab, setWorkspaceTab] = useRecoveryField(recovery, "workspaceTab");
  const [agentMode, setAgentMode] = useRecoveryField(recovery, "agentMode");
  const [urlAtOpen] = useState(() => workspacePageFromSearch(window.location.search));
  useEffect(() => {
    if (urlAtOpen) {
      updatePage(urlAtOpen);
      normalizeWorkspaceSearchUrl(urlAtOpen);
    }
    const back = () => {
      const next = workspacePageFromSearch(window.location.search);
      if (next) normalizeWorkspaceSearchUrl(next);
      updatePage(next ?? "resume");
    };
    window.addEventListener("popstate", back);
    return () => window.removeEventListener("popstate", back);
  }, [urlAtOpen, updatePage]);
  const pageRef = useRef(page);
  pageRef.current = page;
  const setPage = useCallback((next: typeof page) => {
    if (next !== pageRef.current) {
      pageRef.current = next;
      try {
        const url = new URL(window.location.href);
        url.searchParams.set("workspace", next);
        window.history.pushState(null, "", url);
      } catch {
        /* Ignore opaque URLs in non-browser harnesses. */
      }
    }
    updatePage(next);
  }, [updatePage]);
  return { page, setPage, workspaceTab, setWorkspaceTab, agentMode, setAgentMode, recovery };
}
