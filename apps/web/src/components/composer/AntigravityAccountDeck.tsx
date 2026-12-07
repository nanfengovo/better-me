import { Check, LogIn, Plus } from "lucide-react";
import type { AntigravityProfile } from "@better-me/agent-contracts";
import { compactTierBadge } from "./modelPickerTypesAndHelpers";

export interface AntigravityAccountDeckProps {
  antigravityProfiles: readonly AntigravityProfile[];
  activeAcpProfile: AntigravityProfile;
  addingAccountFor: string | null;
  newAccountLabel: string;
  busy: boolean;
  t: (zh: string, en: string) => string;
  onSetAddingAccountFor: (next: string | null) => void;
  onSetNewAccountLabel: (next: string) => void;
  onSelectAntigravityProfile: (profileId: string) => void;
  onCreateAntigravityProfile: (label: string) => Promise<void>;
  onDeleteAntigravityProfile: (profileId: string) => Promise<void>;
}

export function AntigravityAccountDeck({
  antigravityProfiles,
  activeAcpProfile,
  addingAccountFor,
  newAccountLabel,
  busy,
  t,
  onSetAddingAccountFor,
  onSetNewAccountLabel,
  onSelectAntigravityProfile,
  onCreateAntigravityProfile,
  onDeleteAntigravityProfile,
}: AntigravityAccountDeckProps) {
  const isAdding = addingAccountFor === "antigravity";
  const isMulti = antigravityProfiles.length >= 2;
  const readyCount = antigravityProfiles.filter(
    slot => slot.authenticated && slot.status !== "rate_limited",
  ).length;

  const submitNewAntigravityAccount = () => {
    const trimmed = newAccountLabel.trim();
    if (!trimmed || busy) return;
    void onCreateAntigravityProfile(trimmed)
      .then(() => {
        onSetAddingAccountFor(null);
        onSetNewAccountLabel("");
      })
      .catch(() => undefined);
  };

  return (
    <div className={`bm-account-strip-wrap ${isMulti ? "is-multi" : "is-single"}`}>
      <div className="bm-account-deck-header">
        <div className="bm-account-deck-meta">
          <span className="bm-account-deck-title">{t("账号槽位", "Accounts")}</span>
          {isMulti && (
            <span className="bm-account-count-badge" data-testid="bm-account-count-badge">
              {t(`${readyCount}/${antigravityProfiles.length} 可用`, `${readyCount}/${antigravityProfiles.length} ready`)}
            </span>
          )}
        </div>
        <button
          type="button"
          data-testid="bm-add-account-btn"
          aria-expanded={isAdding}
          disabled={busy}
          className={`bm-account-add-btn ${isAdding ? "is-open" : ""}`}
          onClick={() => {
            onSetAddingAccountFor(isAdding ? null : "antigravity");
            onSetNewAccountLabel("");
          }}
        >
          <Plus size={11} aria-hidden="true" />
          <span>{t("新账号", "Add")}</span>
        </button>
      </div>

      <div
        className={`bm-account-strip ${isMulti ? "is-multi" : "is-single"}`}
        role="group"
        aria-label={t("Antigravity 多账号切换", "Antigravity account slots")}
      >
        {antigravityProfiles.map(slot => {
          const isActive = slot.id === activeAcpProfile.id;
          const isLimited = slot.status === "rate_limited";
          const dotClass = isLimited ? "is-limited" : slot.authenticated ? "is-ready" : "";
          const tierBadge = compactTierBadge(slot.tier?.name);
          const fullTooltip = [
            slot.label,
            slot.tier?.name,
            isLimited
              ? t("触发 429 限流保护", "429 rate limited")
              : slot.authenticated
                ? t("已授权就绪", "Authorized")
                : t("待登录 Google 账号", "Sign-in needed"),
          ].filter(Boolean).join(" · ");

          return (
            <span
              key={slot.id}
              className={`bm-account-slot-group ${isActive ? "is-active" : ""} ${isLimited ? "is-rate-limited" : ""}`}
            >
              <button
                type="button"
                data-account-slot={slot.id}
                aria-pressed={isActive}
                disabled={busy}
                title={fullTooltip}
                className="bm-account-slot-pill"
                onClick={() => onSelectAntigravityProfile(slot.id)}
              >
                <span className={`bm-account-dot ${dotClass}`} aria-hidden="true" />
                <span className="bm-account-slot-name">{slot.label}</span>
                {isLimited ? (
                  <span className="bm-account-429-badge" data-testid={`account-429-badge-${slot.id}`}>
                    {t("429 限流", "429")}
                  </span>
                ) : tierBadge ? (
                  <span className={`bm-account-tier-chip is-${tierBadge.tone}`}>
                    {tierBadge.text}
                  </span>
                ) : !slot.authenticated ? (
                  <span className="bm-account-tier-chip is-muted">
                    {t("待登录", "Auth")}
                  </span>
                ) : null}
                {isActive && (isMulti || slot.authenticated) && (
                  <Check size={11} strokeWidth={2.5} className="bm-account-active-check" aria-hidden="true" />
                )}
              </button>
              {!slot.isDefault && slot.id !== "default" && (
                <button
                  type="button"
                  data-delete-account={slot.id}
                  disabled={busy}
                  aria-label={t(`删除账号 ${slot.label}`, `Delete account ${slot.label}`)}
                  title={t(`移除槽位：${slot.label}`, `Remove slot: ${slot.label}`)}
                  className="bm-account-slot-delete"
                  onClick={() => void onDeleteAntigravityProfile(slot.id)}
                >
                  ×
                </button>
              )}
            </span>
          );
        })}
      </div>

      {isAdding && (
        <div className="bm-account-inline-box" data-testid="bm-new-account-form">
          <input
            type="text"
            value={newAccountLabel}
            onChange={event => onSetNewAccountLabel(event.target.value)}
            onKeyDown={event => {
              if (event.key === "Enter") {
                event.preventDefault();
                submitNewAntigravityAccount();
              } else if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                onSetAddingAccountFor(null);
                onSetNewAccountLabel("");
              }
            }}
            placeholder={t("备注名，如：个人副号 / 工作号", "Label, e.g. Personal / Work")}
            aria-label={t("新 Antigravity 账号备注名", "New Antigravity account label")}
            className="bm-account-inline-input"
          />
          <div className="bm-account-inline-actions">
            <button
              type="button"
              className="bm-account-ghost-btn"
              onClick={() => { onSetAddingAccountFor(null); onSetNewAccountLabel(""); }}
            >
              {t("取消", "Cancel")}
            </button>
            <button
              type="button"
              data-testid="bm-submit-new-account-btn"
              disabled={busy || !newAccountLabel.trim()}
              className="bm-account-primary-btn"
              onClick={submitNewAntigravityAccount}
            >
              <LogIn size={11} aria-hidden="true" />
              <span>{t("创建并 Google 登录", "Create & Google Sign-In")}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
