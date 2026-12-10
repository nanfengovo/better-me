import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { PhoneSearchPreferences, PhoneSearchPreferenceSnapshot } from "@better-me/agent-contracts";
import { currentPrincipal, identityGenerationSnapshot, subscribeIdentityChange } from "../../lib/identity";
import { useUiPreferences } from "../../lib/ui-preferences";
import { phoneSearchPreference } from "../../services/phone-use-client";

type Props = PhoneSearchPreferences & {
  disabled: boolean;
  onApply: (criteria: PhoneSearchPreferences) => void;
};

export function PhoneSearchPreferenceControl(props: Props) {
  const identity = useSyncExternalStore(subscribeIdentityChange, identityGenerationSnapshot, identityGenerationSnapshot);
  return currentPrincipal() ? <PreferenceEditor key={identity} {...props} /> : null;
}

function PreferenceEditor({ city, minMonthlyCny, disabled, onApply }: Props) {
  const { t } = useUiPreferences();
  const [snapshot, setSnapshot] = useState<PhoneSearchPreferenceSnapshot>();
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  async function refresh(change?: { expectedRevision: number; criteria: PhoneSearchPreferences | null }) {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setMessage("");
    try {
      const next = await phoneSearchPreference(change, controller.signal);
      if (!controller.signal.aborted) setSnapshot(next);
    } catch (error) {
      if (controller.signal.aborted) return;
      setSnapshot(undefined);
      const conflict = error instanceof Error && error.message === "preference_version_conflict";
      setMessage(conflict ? t("偏好已变更，请重新读取。", "Preferences changed. Reload to continue.") : t("未能读写查岗偏好。", "Could not access preferences."));
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  const fact = snapshot?.fact;
  const hasChanges = city !== fact?.city || minMonthlyCny !== fact?.minMonthlyCny;
  return <details className="os-phone-search-preference" onToggle={event => { if (event.currentTarget.open) void refresh(); }}>
    <summary>{t("我的查岗偏好", "My search preferences")}</summary>
    {fact && <p>{fact.city || t("全国", "Any city")}{fact.minMonthlyCny ? ` · ¥${fact.minMonthlyCny.toLocaleString()}${t(" 起/月", "+/month")}` : ""}
      {" · "}{t("本人确认", "Confirmed by you")} {fact.confirmedAt.slice(0, 10)} · v{snapshot.revision}</p>}
    {snapshot && !fact && <p>{t("还没有保存的查岗偏好。", "No saved search preferences.")}</p>}
    <div className="os-phone-preference-actions">
      {fact && <button type="button" disabled={busy || disabled} onClick={() => onApply({city: fact.city, minMonthlyCny: fact.minMonthlyCny})}>{t("用于本次搜索", "Use for this search")}</button>}
      {snapshot && <button type="button" disabled={busy || disabled || !hasChanges || (!city && !minMonthlyCny)}
        onClick={() => void refresh({expectedRevision: snapshot.revision, criteria: {city, minMonthlyCny}})}>{t("记住当前条件", "Remember these criteria")}</button>}
      {snapshot && fact && <button type="button" disabled={busy || disabled} onClick={() => void refresh({expectedRevision: snapshot.revision, criteria: null})}>{t("忘记偏好", "Forget preferences")}</button>}
      {!snapshot && !busy && <button type="button" onClick={() => void refresh()}>{t("重新读取", "Reload")}</button>}
    </div>
    {message && <p role="status">{message}</p>}
  </details>;
}
