/** @jsxRuntime automatic */
import type { UiTranslator } from "../../lib/ui-preferences";
import { StudioRuntimeIcon } from "../StudioRuntimeIcon";
import type { AgentKernelConfig } from "./AutopilotAgentSprites";
import type { StudioNode } from "./autopilot-nodes";
import type { NodeStageStatus } from "./autopilot-stage-projector";
import { BlueprintMicroChamber } from "./BlueprintMicroChamber";

export interface PositionedStudioCard {
  node: StudioNode;
  nodeIndex: number;
  slotIndex: number;
  slot: { row: number; col: number };
  isSpotlight: boolean;
}

export interface AutopilotRingNodesProps {
  theme: "light" | "dark";
  t: UiTranslator;
  runtimeReady: boolean;
  consoleExpanded: boolean;
  spotlightSlot: { row: number; col: number };
  courierRimPos: string;
  currentAgent: AgentKernelConfig;
  positionedCards: PositionedStudioCard[];
  nodeStageStatuses: NodeStageStatus[];
  onSelectNode: (nodeIndex: number) => void;
}

export function AutopilotRingNodes({
  theme,
  t,
  runtimeReady,
  consoleExpanded,
  spotlightSlot,
  courierRimPos,
  currentAgent,
  positionedCards,
  nodeStageStatuses,
  onSelectNode,
}: AutopilotRingNodesProps) {
  return (
    <>
      <div
        hidden={!runtimeReady || consoleExpanded}
        data-testid="studio-agent-courier"
        style={{
          gridRowStart: spotlightSlot.row,
          gridColumnStart: spotlightSlot.col,
        }}
        className={`studio-agent-courier ${courierRimPos} pointer-events-none relative z-30 w-full h-full`}
      >
        <div className="studio-agent-courier__badge">
          <StudioRuntimeIcon agentId={currentAgent.id} className="w-3.5 h-3.5" />
        </div>
      </div>

      <div className="studio-nodes-track" role="region" aria-label={t("20 节点工序轨道", "20-node pipeline track")}>
        {positionedCards.map(({ node, nodeIndex, slot, isSpotlight }) => {
          const stageStatus = nodeStageStatuses[nodeIndex] ?? "idle";
          return (
            <button
              type="button"
              hidden={consoleExpanded}
              aria-pressed={isSpotlight}
              key={node.id}
              data-node-id={node.id}
              data-stage-status={stageStatus}
              aria-label={t(`打开 ${node.code} ${node.name}`, `Open ${node.code} ${node.name}`)}
              onClick={(e) => {
                onSelectNode(nodeIndex);
                if (typeof e.currentTarget.scrollIntoView === "function" && typeof window !== "undefined" && window.innerWidth <= 820) {
                  e.currentTarget.scrollIntoView({ behavior: "smooth", inline: "center", block: "nearest" });
                }
              }}
              style={{
                gridRowStart: slot.row,
                gridColumnStart: slot.col,
                borderColor: isSpotlight ? "var(--ap-tone-12)" : "var(--ap-tone-33)",
              }}
              className={`studio-node-card relative rounded-[14px] border p-2 flex flex-col justify-between overflow-hidden cursor-pointer transition-[transform,border-color,opacity,box-shadow,background-color] duration-180 ease-[cubic-bezier(0.23,1,0.32,1)] group active:scale-[0.98] ${
                isSpotlight ? "z-20" : ""
              }`}
            >
              <span
                aria-hidden="true"
                className={`studio-node-halo pointer-events-none absolute inset-0 rounded-[13px] transition-opacity duration-180 ease-[cubic-bezier(0.23,1,0.32,1)] ${
                  isSpotlight ? "opacity-100 is-active" : "opacity-0"
                }`}
              />
              <div className={`relative z-10 flex items-center gap-1.5 min-w-0 ${isSpotlight && runtimeReady ? "pr-5" : ""}`}>
                <span
                  className={`font-mono tabular-nums px-1.5 py-[1px] rounded-full text-[9.5px] font-bold shrink-0 ${
                    isSpotlight
                      ? "studio-node-code-active"
                      : theme === "light"
                        ? "bg-slate-100/90 text-slate-600 border border-slate-200/80"
                        : "bg-[#1C2636] text-slate-300 border border-white/10"
                  }`}
                >
                  {node.code}
                </span>
                <span
                  className={`font-sans text-[11.5px] font-semibold tracking-[-0.01em] truncate ${
                    isSpotlight
                      ? theme === "light"
                        ? "text-[#0B5CAB] font-bold"
                        : "text-sky-300 font-bold"
                      : theme === "light"
                        ? "text-slate-800"
                        : "text-slate-100"
                  }`}
                >
                  {node.name}
                </span>
              </div>

              <div className="my-0.5">
                <div className={`font-sans text-[10px] truncate ${theme === "light" ? "text-slate-500" : "text-slate-400"}`}>
                  {node.sub}
                </div>
              </div>

              <BlueprintMicroChamber
                type={node.vizType}
                isSpotlight={isSpotlight}
                code={node.code}
                agent={currentAgent}
                theme={theme}
                stageStatus={stageStatus}
                tagLabel={node.tag}
              />
            </button>
          );
        })}
      </div>
    </>
  );
}
