import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Check, Database, Pin, PinOff, ShieldAlert, ShieldCheck, X } from "lucide-react";
import { useUiPreferences } from "../lib/ui-preferences";
import {
  sandboxOfferProjection,
  sandboxStarCardProjection,
} from "../lib/sandbox-offer-projection";
import { syncStarHudSession } from "../lib/star-hud-bridge";
import { offerPresentation, offerThemeKey } from "./autopilot/offer-presentation";
import "./sandbox-frame-motion.css";
import { DesktopWindow, type SnapMode } from "./desktop/DesktopWindow";
import {
  revokeAndUninstallMicroApp,
  togglePinMicroApp,
  updateMicroAppAuthorizedRecords,
  type InstalledMicroApp,
  type OfferBackcheckProjection,
  type VerifiedStarCardProjection,
} from "../lib/micro-app-registry";

export interface SandboxedAppDecisionEvent {
  appId: string;
  action: "onboard" | "negotiate";
  company: string;
  offerId: string;
  summary?: string;
}

interface PendingStarHudSync {
  appId: string;
  activeCardId?: string;
  lang: "zh" | "en";
  cueOnly: boolean;
  cardCount: number;
}

export function SandboxedAppHost({
  app,
  visible = true,
  offers,
  availableOffers,
  availableStarCards,
  onClose,
  onDecision,
  onSnapModeChange,
}: {
  app: InstalledMicroApp;
  visible?: boolean;
  /** Direct pre-selected offers (kept for legacy callers/tests). */
  offers?: OfferBackcheckProjection[];
  /** Candidate offers from the user's OpportunityLibrary; filtered by explicit user selection. */
  availableOffers?: OfferBackcheckProjection[];
  /** Candidate verified STAR cards from the user's FactBase; filtered by explicit user selection. */
  availableStarCards?: VerifiedStarCardProjection[];
  onClose: () => void;
  onSnapModeChange?: (mode: SnapMode) => void;
  onDecision?: (decision: SandboxedAppDecisionEvent) => void;
}) {
  const { t, theme, workspaceThemeId } = useUiPreferences();
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const frameDocument = useMemo(() => offerPresentation(app), [app]);
  const isThemedOffer = frameDocument !== app.bundleHtml;
  const stockTheme = isThemedOffer ? undefined : theme;
  const bridgeTheme = isThemedOffer ? offerThemeKey(theme, workspaceThemeId) : theme;
  const bridgeThemeRef = useRef(bridgeTheme);
  useLayoutEffect(() => { bridgeThemeRef.current = bridgeTheme; }, [bridgeTheme]);
  const [loadedDocument, setLoadedDocument] = useState<string | null>(null);
  const frameLoaded = loadedDocument === frameDocument;
  const [pinned, setPinned] = useState(app.pinnedToDock);
  const [bridgeStatus, setBridgeStatus] = useState<"connecting" | "connected">("connecting");
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pendingDecision, setPendingDecision] = useState<SandboxedAppDecisionEvent | null>(null);
  const [pendingStarHudSync, setPendingStarHudSync] = useState<PendingStarHudSync | null>(null);

  const candidatePool = useMemo(() => {
    const offerPool = availableOffers ?? offers ?? [];
    const starPool = availableStarCards ?? [];
    return { offerPool, starPool };
  }, [availableOffers, availableStarCards, offers]);

  const [selectedIds, setSelectedIds] = useState<string[]>(() => {
    if (app.authorizedRecordIds !== undefined) return app.authorizedRecordIds;
    if (offers !== undefined && availableOffers === undefined) return offers.map((o) => o.id);
    return [];
  });

  const authorizedIdsKey = app.authorizedRecordIds ? app.authorizedRecordIds.join("\u0000") : null;
  const legacyOfferIdsKey =
    app.authorizedRecordIds === undefined && offers !== undefined && availableOffers === undefined
      ? offers.map((o) => o.id).join("\u0000")
      : null;

  useEffect(() => {
    setPinned(app.pinnedToDock);
  }, [app.appId, app.pinnedToDock]);

  useEffect(() => {
    setPendingDecision(null);
    setPendingStarHudSync(null);
    setPickerOpen(false);
    setBridgeStatus("connecting");
  }, [app.appId]);

  useEffect(() => {
    if (authorizedIdsKey !== null) {
      setSelectedIds(authorizedIdsKey ? authorizedIdsKey.split("\u0000") : []);
    } else if (legacyOfferIdsKey !== null) {
      setSelectedIds(legacyOfferIdsKey ? legacyOfferIdsKey.split("\u0000") : []);
    } else {
      setSelectedIds([]);
    }
  }, [app.appId, authorizedIdsKey, legacyOfferIdsKey]);

  const selectedOffers = useMemo(
    () => candidatePool.offerPool.filter((o) => selectedIds.includes(o.id)),
    [candidatePool.offerPool, selectedIds],
  );

  const selectedStarCards = useMemo(
    () => candidatePool.starPool.filter((c) => selectedIds.includes(c.id)),
    [candidatePool.starPool, selectedIds],
  );

  const lastOfferProjection = useRef<{ document: string; key: string } | null>(null);
  const pushAuthorizedProjection = useCallback((newDocument = false) => {
    const win = iframeRef.current?.contentWindow;
    if (!win) return;
    // Only send data projections that match BOTH the app's grantedScopes AND explicit record selection.
    const projection = {
      appId: app.appId,
      version: app.version,
      codeHash: app.codeHash,
      grantedScopes: app.grantedScopes,
      offers: sandboxOfferProjection(app.grantedScopes, selectedOffers),
      starCards: sandboxStarCardProjection(app.grantedScopes, selectedStarCards),
    };
    if (isThemedOffer) {
      // Reopening can deliver a new registry object with identical data.
      // Sending offers again would reset the sandbox's local calculations.
      const key = JSON.stringify(projection);
      if (!newDocument && lastOfferProjection.current?.document === frameDocument && lastOfferProjection.current.key === key) return;
      lastOfferProjection.current = { document: frameDocument, key };
    }
    win.postMessage(
      {
        jsonrpc: "2.0",
        method: "ui/initialize",
        params: { ...projection, theme: stockTheme ?? bridgeThemeRef.current },
      },
      "*",
    );
    setBridgeStatus("connected");
  }, [app.appId, app.codeHash, app.grantedScopes, app.version, frameDocument, isThemedOffer, selectedOffers, selectedStarCards, stockTheme]);

  useEffect(() => {
    if (bridgeStatus === "connected") {
      pushAuthorizedProjection();
    }
  }, [bridgeStatus, pushAuthorizedProjection]);

  useEffect(() => {
    if (!isThemedOffer || bridgeStatus !== "connected") return;
    // The reviewed Offer accepts an initialize update with only a theme.
    // Omitting the offers field preserves its in-memory comparison entries.
    iframeRef.current?.contentWindow?.postMessage({
      jsonrpc: "2.0",
      method: "ui/initialize",
      params: { theme: bridgeTheme },
    }, "*");
  }, [bridgeStatus, bridgeTheme, isThemedOffer]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      // Strict source window & sandboxed null-origin verification (MCP-UI security boundary).
      if (!iframeRef.current || event.source !== iframeRef.current.contentWindow) return;
      if (event.origin && event.origin !== "null") return;
      const payload = event.data;
      if (!payload || payload.jsonrpc !== "2.0" || typeof payload.method !== "string") return;

      if (payload.method === "ui/ready") {
        pushAuthorizedProjection();
        return;
      }

      if (!visible) return;

      if (payload.method === "workspace/proposeDecision" && payload.params) {
        const { action, company, offerId, summary } = payload.params as {
          action?: string;
          company?: string;
          offerId?: string;
          summary?: string;
        };
        if (
          (action === "onboard" || action === "negotiate") &&
          typeof company === "string" &&
          typeof offerId === "string" &&
          app.grantedScopes.includes("selected_offers") &&
          selectedOffers.some((o) => o.id === offerId && o.company === company)
        ) {
          setPendingDecision({
            appId: app.appId,
            action,
            company,
            offerId,
            ...(typeof summary === "string" ? { summary: summary.slice(0, 240) } : {}),
          });
        }
        return;
      }

      if (payload.method === "workspace/syncStarHud" && payload.params) {
        if (!app.grantedScopes.includes("verified_star_cards")) return;
        const { activeCardId, lang, cueOnly } = payload.params as {
          activeCardId?: string;
          lang?: string;
          cueOnly?: boolean;
        };
        const authorizedStarCards = sandboxStarCardProjection(app.grantedScopes, selectedStarCards);
        setPendingStarHudSync({
          appId: app.appId,
          activeCardId: typeof activeCardId === "string" ? activeCardId : undefined,
          lang: lang === "en" ? "en" : "zh",
          cueOnly: cueOnly === true,
          cardCount: authorizedStarCards.length,
        });
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [app.appId, app.grantedScopes, pushAuthorizedProjection, selectedOffers, selectedStarCards, visible]);

  const selectableItems = useMemo(() => {
    const items: Array<{ id: string; label: string; meta: string }> = [];
    if (app.grantedScopes.includes("selected_offers")) {
      for (const o of candidatePool.offerPool) {
        items.push({ id: o.id, label: `${o.company} · ${o.role}`, meta: `${o.monthlyBaseK}k×${o.months}` });
      }
    }
    if (app.grantedScopes.includes("verified_star_cards")) {
      for (const c of candidatePool.starPool) {
        items.push({ id: c.id, label: `${c.orgZh} · ${c.projectZh}`, meta: c.period });
      }
    }
    return items;
  }, [app.grantedScopes, candidatePool.offerPool, candidatePool.starPool]);

  const commitSelectedIds = (nextIds: string[]) => {
    setSelectedIds(nextIds);
    if (!app.sessionOnly) {
      updateMicroAppAuthorizedRecords(app.appId, nextIds);
    }
  };

  function handleTogglePin() {
    if (app.sessionOnly) return;
    const next = !pinned;
    setPinned(next);
    togglePinMicroApp(app.appId, next);
  }

  function handleRevoke() {
    if (!app.sessionOnly) revokeAndUninstallMicroApp(app.appId);
    onClose();
  }

  const activeSelectedCount = selectableItems.filter((item) => selectedIds.includes(item.id)).length;
  const showRecordGrantButton =
    app.grantedScopes.includes("selected_offers") || app.grantedScopes.includes("verified_star_cards");

  return (
    <DesktopWindow
      title={`${app.icon} ${t(app.name, app.nameEn)} · ${t("Agent 微应用", "Agent Micro-App")}`}
      layoutKey={`microapp-${app.appId}`}
      defaultSnap="centered"
      hidden={!visible}
      onHide={onClose}
      onSnapModeChange={onSnapModeChange}
      actions={
        <div className="autopilot-sandbox-toolbar flex flex-wrap items-center gap-1.5 sm:gap-2 relative">
          <span
            className="autopilot-sandbox-origin-tag hidden sm:inline-flex items-center gap-1 text-[11px] text-sky-400 whitespace-nowrap"
            title="sandbox='allow-scripts' (no allow-same-origin)"
          >
            <ShieldCheck size={12} />
            <span>
              {t("隔离源域", "Isolated")} {bridgeStatus === "connected" ? "· RPC ✓" : ""}
            </span>
          </span>

          {showRecordGrantButton && (
            <button
              type="button"
              className="os-toolbar-icon-btn"
              aria-expanded={pickerOpen}
              onClick={() => setPickerOpen((v) => !v)}
              title={t("选择允许注入当前隔离沙箱的具体记录", "Choose which records are injected into this sandbox")}
            >
              <Database size={12} />
              <span>
                {t(`授权记录 (${activeSelectedCount}/${selectableItems.length})`, `Records (${activeSelectedCount}/${selectableItems.length})`)}
              </span>
            </button>
          )}

          <button
            type="button"
            className="os-toolbar-icon-btn"
            onClick={handleTogglePin}
            hidden={app.sessionOnly === true}
            title={pinned ? t("从 Dock 取消固定", "Unpin from Dock") : t("固定到 Dock", "Pin to Dock")}
          >
            {pinned ? <PinOff size={12} /> : <Pin size={12} />}
            <span>{pinned ? t("已固定", "Pinned") : t("固定", "Pin")}</span>
          </button>
          <button
            type="button"
            className="os-toolbar-icon-btn"
            style={{ borderColor: "rgba(239, 68, 68, 0.35)", color: "#f87171" }}
            onClick={handleRevoke}
            title={app.sessionOnly ? t("结束本次预览", "End this preview") : t("撤权并卸载微应用", "Revoke and uninstall micro-app")}
          >
            <ShieldAlert size={12} />
            <span>{t("撤权", "Revoke")}</span>
          </button>
        </div>
      }
    >
      <div
        className="autopilot-sandbox-body"
        style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", flex: 1, minHeight: 0, minWidth: 0, overflowWrap: "anywhere", overflowY: "auto", position: "relative" }}
      >
        {pickerOpen && (
          <div
            role="region"
            aria-label={t("沙箱数据记录授权面板", "Sandbox record authorization panel")}
            className={`autopilot-sandbox-picker min-w-0 max-h-[65%] overflow-y-auto px-4 py-2.5 border-b text-xs flex flex-col gap-2 shrink-0 ${
              theme === "light" ? "bg-slate-50 border-slate-200 text-slate-800" : "bg-[#0E1520] border-white/10 text-slate-200"
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-bold min-w-0">
                {t("勾选允许注入本次沙箱的本地记录（未勾选项绝不进入 iframe）", "Check records allowed into this sandbox")}
              </span>
              <div className="flex items-center gap-2 font-mono text-[11px]">
                {selectableItems.length > 0 && (
                  <>
                    <button
                      type="button"
                      onClick={() => commitSelectedIds(selectableItems.map((i) => i.id))}
                      className="inline-flex min-h-[34px] items-center px-1.5 text-cyan-500 hover:underline"
                    >
                      {t("全选", "Select all")}
                    </button>
                    <button
                      type="button"
                      onClick={() => commitSelectedIds([])}
                      className="inline-flex min-h-[34px] items-center px-1.5 text-slate-400 hover:underline"
                    >
                      {t("清空", "Clear")}
                    </button>
                  </>
                )}
                <button
                  type="button"
                  aria-label={t("收起记录选择", "Close record picker")}
                  onClick={() => setPickerOpen(false)}
                  className="inline-flex min-h-[34px] min-w-[34px] items-center justify-center p-1 rounded hover:bg-white/10"
                >
                  <X size={13} />
                </button>
              </div>
            </div>
            {selectableItems.length > 0 ? (
              <div className="flex flex-wrap gap-1.5 max-h-32 overflow-y-auto shrink-0">
                {selectableItems.map((item) => {
                  const checked = selectedIds.includes(item.id);
                  return (
                    <label
                      key={item.id}
                      className={`min-w-0 max-w-full min-h-[40px] px-2.5 py-1.5 rounded-lg border flex items-center gap-1.5 cursor-pointer text-[11px] font-mono ${
                        checked
                          ? theme === "light"
                            ? "bg-cyan-50 border-cyan-300 text-cyan-900 font-bold"
                            : "bg-cyan-500/15 border-cyan-400/50 text-cyan-200 font-bold"
                          : theme === "light"
                            ? "bg-white border-slate-200 text-slate-600"
                            : "bg-white/5 border-white/10 text-slate-400"
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() =>
                          commitSelectedIds(
                            checked ? selectedIds.filter((id) => id !== item.id) : [...selectedIds, item.id],
                          )
                        }
                        className="accent-cyan-500"
                      />
                      <span>{item.label}</span>
                      <span className="opacity-65">({item.meta})</span>
                    </label>
                  );
                })}
              </div>
            ) : (
              <div className="text-[11px] opacity-75">
                {t(
                  "当前本地库暂无可授权记录；请先在「岗位与投递」保存真实岗位或在「简历工作室」录入 FactBase 经历。",
                  "No local records available yet; save an opportunity or add FactBase entries first.",
                )}
              </div>
            )}
          </div>
        )}

        {pendingDecision && (
          <div
            role="status"
            className={`min-w-0 max-h-[65%] overflow-y-auto px-4 py-2.5 border-b flex items-center justify-between gap-3 flex-wrap text-xs shrink-0 ${
              theme === "light"
                ? "bg-amber-50 border-amber-200 text-amber-950"
                : "bg-amber-950/35 border-amber-500/35 text-amber-100"
            }`}
          >
            <div className="min-w-0 flex-1">
              <span className="font-bold">
                {pendingDecision.action === "onboard"
                  ? t(`确认将「${pendingDecision.company}」标记为首选跟进意向？`, `Mark ${pendingDecision.company} as preferred choice?`)
                  : t(`确认向「${pendingDecision.company}」写入谈薪锚点备忘？`, `Save negotiation memo to ${pendingDecision.company}?`)}
              </span>
              {pendingDecision.summary && (
                <span className="ml-2 font-mono text-[11px] opacity-85">({pendingDecision.summary})</span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
              <button
                type="button"
                onClick={() => {
                  onDecision?.(pendingDecision);
                  setPendingDecision(null);
                }}
                className="min-h-[38px] sm:min-h-0 px-3 py-1.5 sm:py-1 rounded-lg text-xs font-bold bg-emerald-500 text-slate-950 hover:bg-emerald-400 flex items-center justify-center gap-1"
              >
                <Check size={12} />
                <span>{t("本人确认写入机会库", "Confirm & write to library")}</span>
              </button>
              <button
                type="button"
                onClick={() => setPendingDecision(null)}
                className="min-h-[38px] sm:min-h-0 px-3 py-1.5 sm:py-1 rounded-lg text-xs border border-current/25 opacity-80 hover:opacity-100"
              >
                {t("取消", "Cancel")}
              </button>
            </div>
          </div>
        )}

        {pendingStarHudSync && (
          <div
            role="status"
            data-testid="sandbox-star-hud-confirm-bar"
            className={`min-w-0 max-h-[65%] overflow-y-auto px-4 py-2.5 border-b flex items-center justify-between gap-3 flex-wrap text-xs shrink-0 ${
              theme === "light"
                ? "bg-cyan-50 border-cyan-200 text-cyan-950"
                : "bg-cyan-950/35 border-cyan-500/35 text-cyan-100"
            }`}
          >
            <div className="min-w-0 flex-1">
              <span className="font-bold">
                {t(
                  `微应用请求同步 ${pendingStarHudSync.cardCount} 张已授权 STAR 卡片并打开宿主提词 HUD？`,
                  `Allow this micro-app to sync ${pendingStarHudSync.cardCount} authorized STAR card(s) and open the host STAR HUD?`,
                )}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
              <button
                type="button"
                data-testid="confirm-star-hud-sync"
                onClick={() => {
                  const authorizedStarCards = sandboxStarCardProjection(app.grantedScopes, selectedStarCards);
                  void syncStarHudSession({
                    cards: authorizedStarCards,
                    activeCardId: pendingStarHudSync.activeCardId,
                    lang: pendingStarHudSync.lang,
                    cueOnly: pendingStarHudSync.cueOnly,
                    open: true,
                  });
                  setPendingStarHudSync(null);
                }}
                className="min-h-[38px] sm:min-h-0 px-3 py-1.5 sm:py-1 rounded-lg text-xs font-bold bg-cyan-500 text-slate-950 hover:bg-cyan-400 flex items-center justify-center gap-1"
              >
                <Check size={12} />
                <span>{t("本人确认同步至提词 HUD", "Confirm & sync STAR HUD")}</span>
              </button>
              <button
                type="button"
                onClick={() => setPendingStarHudSync(null)}
                className="min-h-[38px] sm:min-h-0 px-3 py-1.5 sm:py-1 rounded-lg text-xs border border-current/25 opacity-80 hover:opacity-100"
              >
                {t("取消", "Cancel")}
              </button>
            </div>
          </div>
        )}

        {!frameLoaded && (
          <div className="sandbox-frame-loading" role="status">{t("正在准备沙箱…", "Preparing sandbox…")}</div>
        )}
        <iframe
          ref={iframeRef}
          inert={!frameLoaded}
          aria-hidden={frameLoaded ? undefined : true}
          data-frame-loaded={frameLoaded}
          data-testid="sandboxed-microapp-iframe"
          title={app.name}
          sandbox="allow-scripts"
          srcDoc={frameDocument}
          onLoad={() => {
            setLoadedDocument(frameDocument);
            pushAuthorizedProjection(true);
          }}
          className="autopilot-sandbox-iframe"
          style={{ width: "100%", height: "100%", border: "none", minHeight: 120, minWidth: 0, flex: 1, display: "block", colorScheme: theme }}
        />
      </div>
    </DesktopWindow>
  );
}
