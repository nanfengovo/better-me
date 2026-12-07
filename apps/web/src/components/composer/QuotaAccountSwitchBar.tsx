import { useEffect, useMemo, useState } from "react";
import { Check, Terminal } from "lucide-react";
import type {
  AntigravityAcpState,
  ChatGptState,
  NativeProviderProfilesState,
} from "@better-me/agent-contracts";
import { defaultChatGptClient, type ChatGptClient } from "../../services/chatgpt-client";
import { defaultAntigravityAcpClient, type AntigravityAcpClient } from "../../services/acp-client";
import { defaultNativeAccountsClient, type NativeAccountsClient } from "../../services/native-accounts-client";
import { useBetterMeAgent } from "../../lib/betterme-agent/react";
import { useAgentRouting } from "../../lib/agent-routing";
import { useUiPreferences } from "../../lib/ui-preferences";
import { buildBackupAccountCandidates, type BackupAccountCandidate } from "../../lib/quota-fallback";
import {
  AntigravityArchMark,
  ChatGptPillMark,
  ClaudeSparkMark,
  GeminiSparkleMark,
} from "./ProviderBrandMarks";

export interface QuotaAccountSwitchBarProps {
  client?: ChatGptClient;
  acpClient?: AntigravityAcpClient;
  nativeAccountsClient?: NativeAccountsClient;
  onSwitched?: (accountSummary: string) => void;
  onOpenModelPicker?: () => void;
}

export function QuotaAccountSwitchBar({
  client = defaultChatGptClient,
  acpClient = defaultAntigravityAcpClient,
  nativeAccountsClient = defaultNativeAccountsClient,
  onSwitched,
  onOpenModelPicker,
}: QuotaAccountSwitchBarProps) {
  const { agent, snapshot } = useBetterMeAgent();
  const routing = useAgentRouting();
  const { t } = useUiPreferences();

  const [acpState, setAcpState] = useState<AntigravityAcpState | null>(null);
  const [chatGptState, setChatGptState] = useState<ChatGptState | null>(null);
  const [nativeProviders, setNativeProviders] = useState<NativeProviderProfilesState[]>([]);
  const [switchedLabel, setSwitchedLabel] = useState("");
  const [switchedKey, setSwitchedKey] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    void Promise.allSettled([
      acpClient.state(controller.signal).then(res => {
        if (!controller.signal.aborted) setAcpState(res);
      }),
      client.state(controller.signal).then(res => {
        if (!controller.signal.aborted) setChatGptState(res);
      }),
      nativeAccountsClient.listProviders(controller.signal).then(res => {
        if (!controller.signal.aborted) setNativeProviders(res);
      }),
    ]);
    return () => controller.abort();
  }, [acpClient, client, nativeAccountsClient]);

  const candidates = useMemo(
    () =>
      buildBackupAccountCandidates({
        currentSelection: snapshot?.data.selection ?? null,
        acpState,
        chatGptState,
        nativeProviders,
      }).slice(0, 3),
    [acpState, chatGptState, nativeProviders, snapshot?.data.selection],
  );

  function formatCandidateButtonLabel(cand: BackupAccountCandidate): string {
    const acct = cand.accountLabel.trim();
    const prov = cand.providerLabel.trim();
    const display = acct.toLowerCase().includes(prov.toLowerCase()) ? acct : `${acct} (${prov})`;
    return t(`⚡ 切换至 ${display}`, `⚡ Switch to ${display}`);
  }

  function handleSelectCandidate(cand: BackupAccountCandidate) {
    const acct = cand.accountLabel.trim();
    const prov = cand.providerLabel.trim();
    const summary = acct.toLowerCase().includes(prov.toLowerCase()) ? acct : `${acct} (${prov})`;

    if (cand.providerKind === "antigravity" && cand.accountId) {
      void acpClient.selectProfile?.(cand.accountId).catch(() => undefined);
    } else if (cand.providerKind === "chatgpt" && cand.accountId) {
      void client.selectProfile(cand.accountId).catch(() => undefined);
    } else if (
      (cand.providerKind === "claude-code"
        || cand.providerKind === "codex"
        || cand.providerKind === "gemini-cli"
        || cand.providerKind === "opencode")
      && cand.accountId
    ) {
      void nativeAccountsClient.selectProfile(cand.providerKind, cand.accountId).catch(() => undefined);
    }

    const commit = () => {
      agent?.setSelection(cand.selection);
      setSwitchedKey(cand.key);
      setSwitchedLabel(summary);
      onSwitched?.(summary);
    };

    if (routing?.enabled && routing.policy) {
      void routing.update({ ...routing.policy, mode: "legacy" }).then(commit).catch(() => commit());
      return;
    }
    commit();
  }

  return (
    <div className="bm-quota-switch-bar" data-testid="agent-quota-switch-bar">
      <div className="bm-quota-switch-head">
        <span>
          {switchedLabel
            ? t(
                `✓ 已切换至 ${switchedLabel}，请核对草稿后按发送重试`,
                `✓ Switched to ${switchedLabel}. Review your draft and press Send to retry.`,
              )
            : t(
                "当前账号触发配额/限流保护 · 可一键切换备用账号（草稿完整保留，不自动重发）",
                "Current account hit rate/quota limit · 1-click switch to backup account (draft preserved)",
              )}
        </span>
      </div>
      <div className="bm-quota-switch-pills">
        {candidates.map(cand => {
          const isPicked = switchedKey === cand.key;
          return (
            <button
              key={cand.key}
              type="button"
              data-testid={`quota-switch-candidate-${cand.key}`}
              aria-pressed={isPicked}
              title={formatCandidateButtonLabel(cand)}
              className={`bm-quota-switch-pill ${isPicked ? "is-selected" : ""}`}
              onClick={() => handleSelectCandidate(cand)}
            >
              {cand.providerKind === "antigravity" ? (
                <AntigravityArchMark size={12} />
              ) : cand.providerKind === "claude-code" ? (
                <ClaudeSparkMark size={12} active />
              ) : cand.providerKind === "chatgpt" || cand.providerKind === "codex" ? (
                <ChatGptPillMark />
              ) : cand.providerKind === "gemini-cli" ? (
                <GeminiSparkleMark size={12} active />
              ) : (
                <Terminal size={11} aria-hidden="true" />
              )}
              <span className="bm-quota-switch-pill-text">{formatCandidateButtonLabel(cand)}</span>
              {isPicked && <Check size={11} strokeWidth={2.4} aria-hidden="true" />}
            </button>
          );
        })}

        <button
          type="button"
          data-testid="agent-quota-manage-accounts-btn"
          className="bm-quota-manage-btn"
          onClick={() => onOpenModelPicker?.()}
        >
          <span>
            {candidates.length === 0
              ? t("切换其他账号额度 / 管理多账号", "Switch account quota / Manage accounts")
              : t("管理多账号", "Manage accounts")}
          </span>
        </button>
      </div>
    </div>
  );
}
