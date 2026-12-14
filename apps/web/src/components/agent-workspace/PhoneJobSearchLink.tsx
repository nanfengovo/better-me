import { Smartphone } from "lucide-react";
import { revealPhoneCollection, usePhoneCollectionNotice } from "../../lib/phone-collection-notice";

export function PhoneJobSearchLink({ sessionId, t }: { sessionId: string; t: (zh: string, en: string) => string }) {
  const notice = usePhoneCollectionNotice();
  const active = notice?.sessionId === sessionId ? notice : null;
  return (
    <button
      type="button"
      className="mt-2 inline-flex items-center gap-1.5 rounded-lg border border-current/20 px-2.5 py-1.5 text-xs font-medium hover:bg-current/5"
      onClick={() => revealPhoneCollection(sessionId)}
    >
      <Smartphone size={14} aria-hidden="true" />
      {active ? [active.label, active.detail].filter(Boolean).join(" · ") : t("查看本轮查岗", "View this search")}
    </button>
  );
}
