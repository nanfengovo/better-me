import { useCallback, useEffect, useRef, useState } from "react";
import { z } from "zod";
import {
  patchSessionContinuity,
  readSessionContinuity,
  subscribeSessionContinuityHydrated,
} from "./session-continuity";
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

function syncWorkspaceSearchUrl(resolvedPage: WorkspacePage, force = false) {
  if (typeof window === "undefined") return;
  try {
    const url = new URL(window.location.href);
    const current = url.searchParams.get("workspace");
    if ((force || current) && current !== resolvedPage) {
      url.searchParams.set("workspace", resolvedPage);
      window.history.replaceState(window.history.state, "", url);
    }
  } catch { /* Ignore opaque URLs in non-browser harnesses. */ }
}

export function useWorkspaceNavigation() {
  const recovery = useWorkspaceRecovery("navigation", NavigationSchema, (): z.infer<typeof NavigationSchema> => {
    const fromUrl = workspacePageFromSearch(window.location.search);
    const saved = readSessionContinuity()?.navigation;
    return {
      page: fromUrl ?? saved?.page ?? "resume",
      workspaceTab: saved?.workspaceTab ?? "content",
      agentMode: saved?.agentMode ?? "advisor",
    };
  });
  const [page, updatePage] = useRecoveryField(recovery, "page");
  const [workspaceTab, updateWorkspaceTab] = useRecoveryField(recovery, "workspaceTab");
  const [agentMode, updateAgentMode] = useRecoveryField(recovery, "agentMode");
  const [urlAtOpen] = useState(() => workspacePageFromSearch(window.location.search));
  const userInteractedRef = useRef(false);
  useEffect(() => {
    if (urlAtOpen) {
      updatePage(urlAtOpen);
      syncWorkspaceSearchUrl(urlAtOpen);
    } else if (recovery.restored || readSessionContinuity()?.navigation?.page) {
      syncWorkspaceSearchUrl(pageRef.current, true);
    }
    const back = () => {
      userInteractedRef.current = true;
      const next = workspacePageFromSearch(window.location.search);
      if (next) syncWorkspaceSearchUrl(next);
      updatePage(next ?? "resume");
    };
    window.addEventListener("popstate", back);
    return () => window.removeEventListener("popstate", back);
  }, [urlAtOpen, updatePage, recovery.restored]);
  useEffect(() => {
    return subscribeSessionContinuityHydrated((snapshot) => {
      if (userInteractedRef.current || urlAtOpen || !snapshot.navigation) return;
      updatePage(snapshot.navigation.page);
      updateWorkspaceTab(snapshot.navigation.workspaceTab);
      updateAgentMode(snapshot.navigation.agentMode);
      syncWorkspaceSearchUrl(snapshot.navigation.page, true);
    });
  }, [urlAtOpen, updatePage, updateWorkspaceTab, updateAgentMode]);
  useEffect(() => {
    if (!userInteractedRef.current && !urlAtOpen) return;
    patchSessionContinuity("navigation", { page, workspaceTab, agentMode });
  }, [page, workspaceTab, agentMode, urlAtOpen]);
  const pageRef = useRef(page);
  pageRef.current = page;
  const setPage = useCallback((next: typeof page) => {
    userInteractedRef.current = true;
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
  const setWorkspaceTab = useCallback<typeof updateWorkspaceTab>((next) => {
    userInteractedRef.current = true;
    updateWorkspaceTab(next);
  }, [updateWorkspaceTab]);
  const setAgentMode = useCallback<typeof updateAgentMode>((next) => {
    userInteractedRef.current = true;
    updateAgentMode(next);
  }, [updateAgentMode]);
  return { page, setPage, workspaceTab, setWorkspaceTab, agentMode, setAgentMode, recovery };
}
