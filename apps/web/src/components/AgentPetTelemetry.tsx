import type { CSSProperties } from "react";
import { companionRatePeriod, describeAgentCompanionTelemetry, type AgentCompanionTelemetry as Readings } from "@better-me/agent-contracts/agent-companion-telemetry";
import type { UiLocale } from "../lib/ui-preferences";

export function AgentPetTelemetry({ value, locale, running, model, name }: {
  value: Readings;
  locale: UiLocale;
  running: boolean;
  model?: string;
  name?: string;
}) {
  const readings = describeAgentCompanionTelemetry(value, locale);
  const status = running && !value.stage && !value.toolStatus && !value.reason
    ? (locale === "en" ? "Running" : "执行中") : readings.status;
  return (
    <>
      <div className="agent-pet-telemetry-model" title={[name, model].filter(Boolean).join(" · ")}>
        <i aria-hidden="true" /><span>{model ?? name}</span>
      </div>
      <div className="agent-pet-telemetry">
        <span
          className="agent-pet-speed-ring"
          aria-hidden="true"
          data-flowing={running || undefined}
          style={{
            "--pet-ring-period": `${companionRatePeriod(value.rateKind === "live" ? value.tokenRate : undefined)}s`,
            "--pet-ring-color": readings.tierColor,
          } as CSSProperties}
        >
          <i />
        </span>
        <div className="agent-pet-telemetry-status" title={status} role="status">{status}</div>
        <div className="agent-pet-telemetry-row" title={[readings.rateNote, readings.tokens].filter(Boolean).join(" · ")}>
          <strong>{readings.speed}</strong>
          {readings.tierLabel ? (
            <span className="agent-pet-tier-tag" style={{ color: readings.tierColor }}>
              {value.rateKind === "average" ? (locale === "en" ? `${readings.tierLabel} · avg` : `${readings.tierLabel}·均速`) : readings.tierLabel}
            </span>
          ) : (
            <span>{readings.rateNote}</span>
          )}
        </div>
        <div className="agent-pet-telemetry-row" title={readings.perfLabel}>
          <span className="agent-pet-telemetry-ellipsis">{readings.perf}</span>
        </div>
        <div className="agent-pet-telemetry-row" title={[readings.networkLabel, readings.systemLabel].filter(Boolean).join(" · ")}>
          <span className="agent-pet-telemetry-ellipsis">{readings.network}</span>
        </div>
        <div className="agent-pet-telemetry-row"><span>{readings.currentCost}</span><span title={readings.todayTitle}>{readings.today}</span></div>
      </div>
    </>
  );
}
