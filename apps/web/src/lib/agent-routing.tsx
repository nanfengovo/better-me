import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import type { AgentRoutingPolicy, AgentRoutingTrace } from "@better-me/agent-contracts";
import { currentPrincipal, identityGenerationSnapshot, subscribeIdentityChange } from "./identity";
import { isStaticPublicPreview } from "./runtime-mode";
import { AgentRoutingClientError, defaultAgentRoutingClient, type AgentRoutingClient } from "../services/agent-routing-client";
import { buildProbeCacheKey, invalidateProbeCache, runDedupedProbe } from "../services/probe-cache";

export type AgentBaseReply = { text: string; runtimeId: string };
type RoutingContext = {
  policy?: AgentRoutingPolicy; trace?: AgentRoutingTrace; error: string; busy: boolean; enabled: boolean; blocked: boolean;
  refresh: () => Promise<void>; update: (policy: AgentRoutingPolicy) => Promise<void>;
  assertSelected: () => void;
  respond: (instructions: string, messages: { role: "user" | "assistant"; content: string }[], signal: AbortSignal) => Promise<AgentBaseReply>;
};
const Context = createContext<RoutingContext | undefined>(undefined);
export function AgentRoutingProvider({ children, client = defaultAgentRoutingClient, onSelectionChange, deferInitialProbe = false }: { children: ReactNode; client?: AgentRoutingClient; onSelectionChange?: () => void; deferInitialProbe?: boolean }) {
  const identityGen = useSyncExternalStore(subscribeIdentityChange, identityGenerationSnapshot, () => "0:anon");
  const activePrincipal = currentPrincipal();
  const principalId = activePrincipal?.id;
  const [policy, setPolicy] = useState<AgentRoutingPolicy>(), [trace, setTrace] = useState<AgentRoutingTrace>();
  const [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const current = useRef(policy); current.current = policy;
  const currentJson = useRef<string | undefined>(undefined);
  const traceJson = useRef<string | undefined>(undefined);
  const lastPrincipalIdRef = useRef<string | undefined>(principalId);
  const busyRef = useRef(busy); busyRef.current = busy;
  const onSelectionChangeRef = useRef(onSelectionChange); onSelectionChangeRef.current = onSelectionChange;
  const lifetime = useRef(new AbortController());
  const setTraceIfChanged = useCallback((next: AgentRoutingTrace | undefined) => {
    const serialized = next === undefined ? undefined : JSON.stringify(next);
    if (serialized === traceJson.current) return;
    traceJson.current = serialized;
    setTrace(next);
  }, []);
  const adopt = useCallback((next: AgentRoutingPolicy) => {
    if (current.current && current.current.revision > next.revision) return false;
    if (current.current && current.current.revision !== next.revision) onSelectionChangeRef.current?.();
    const serialized = JSON.stringify(next);
    if (serialized === currentJson.current) return true;
    currentJson.current = serialized;
    current.current = next;
    setPolicy(next);
    return true;
  }, []);
  const refresh = useCallback(async () => {
    const signal = lifetime.current.signal;
    try {
      const status = client === defaultAgentRoutingClient
        ? await runDedupedProbe(
            buildProbeCacheKey("agent:routing"),
            () => client.status(),
            { ttlMs: 10_000, signal },
          )
        : await client.status(signal);
      if (signal.aborted) return;
      if (adopt(status.policy)) {
        setTraceIfChanged(status.trace);
        setError((prev) => (prev === "" ? prev : ""));
      }
    } catch (failure) {
      if (!signal.aborted) {
        const message = failure instanceof Error ? failure.message : "底座状态尚未确认；未自动改变原有选择。";
        setError((prev) => (prev === message ? prev : message));
      }
    }
  }, [client, adopt, setTraceIfChanged]);
  useEffect(() => {
    const controller = new AbortController(); lifetime.current = controller;
    if (lastPrincipalIdRef.current !== principalId) {
      lastPrincipalIdRef.current = principalId;
      current.current = undefined;
      currentJson.current = undefined;
      traceJson.current = undefined;
      setPolicy(undefined);
      setTrace(undefined);
      setError("");
      setBusy(false);
    }
    if ((!principalId || isStaticPublicPreview()) && client === defaultAgentRoutingClient) return () => controller.abort();
    let idleId: number | null = null;
    if (deferInitialProbe && client === defaultAgentRoutingClient && typeof window !== "undefined" && typeof window.requestIdleCallback === "function") {
      idleId = window.requestIdleCallback(() => {
        idleId = null;
        if (!controller.signal.aborted) void refresh();
      }, { timeout: 600 });
    } else {
      void refresh();
    }
    const poll = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      void refresh();
    };
    const onVisibility = () => {
      if (typeof document !== "undefined" && document.visibilityState === "visible") void refresh();
    };
    const timer = setInterval(poll, 30_000);
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVisibility);
    return () => {
      controller.abort();
      if (idleId !== null && typeof window !== "undefined" && typeof window.cancelIdleCallback === "function") {
        window.cancelIdleCallback(idleId);
      }
      clearInterval(timer);
      if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [client, deferInitialProbe, principalId, identityGen, refresh]);
  const update = useCallback(async (next: AgentRoutingPolicy) => {
    if (busyRef.current) return; setBusy(true); setError(""); const signal = lifetime.current.signal;
    try {
      const saved = await client.update(next, signal);
      if (client === defaultAgentRoutingClient) invalidateProbeCache("agent:routing");
      if (!signal.aborted) adopt(saved);
    }
    catch (failure) { if (!signal.aborted) setError(failure instanceof Error ? failure.message : "底座选择未保存；原配置不变。"); throw failure; }
    finally { if (!signal.aborted) setBusy(false); }
  }, [client, adopt]);
  const respond: RoutingContext["respond"] = useCallback(async (instructions, messages, signal) => {
    const selected = policy;
    if (!selected || selected.mode === "legacy") throw new AgentRoutingClientError("routing_not_enabled");
    if (current.current?.revision !== selected.revision) throw new AgentRoutingClientError("routing_revision_conflict");
    const combined = AbortSignal.any([signal, lifetime.current.signal]);
    try {
      const result = await client.respond({ id: crypto.randomUUID(), expectedRevision: selected.revision, instructions, messages }, combined);
      combined.throwIfAborted();
      if (current.current?.revision !== selected.revision) throw new AgentRoutingClientError("routing_revision_conflict");
      setTraceIfChanged(result.trace); return { text: result.text, runtimeId: result.trace.runtimeId! };
    } catch (failure) { if (!combined.aborted && failure instanceof AgentRoutingClientError && failure.trace) setTraceIfChanged(failure.trace); throw failure; }
  }, [client, policy, setTraceIfChanged]);
  const routingActive = Boolean(principalId && !isStaticPublicPreview());
  const assertSelected = useCallback(() => {
    if (routingActive && !policy || current.current?.revision !== policy?.revision) throw new AgentRoutingClientError("routing_revision_conflict");
  }, [routingActive, policy]);
  const contextValue = useMemo<RoutingContext>(() => ({
    policy, trace, error, busy,
    enabled: Boolean(policy && policy.mode !== "legacy"),
    blocked: Boolean((routingActive || client !== defaultAgentRoutingClient) && !policy),
    refresh, update, respond, assertSelected,
  }), [policy, trace, error, busy, routingActive, client, refresh, update, respond, assertSelected]);
  return <Context.Provider value={contextValue}>{children}</Context.Provider>;
}
export function useAgentRouting() { return useContext(Context); }
export function agentBaseLabel(policy?: AgentRoutingPolicy, t: (chinese: string, english: string) => string = chinese => chinese) {
  return !policy || policy.mode === "legacy" ? t("明确配置的模型", "Explicitly configured model") : policy.mode === "auto" ? `${t("自动底座 · 首选", "Auto base · preferred")} ${policy.preferred}` : `${t("Agent 底座", "Agent base")} · ${policy.preferred}`;
}
