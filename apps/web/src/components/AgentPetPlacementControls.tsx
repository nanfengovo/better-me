import { Minus, Plus, RotateCcw } from "lucide-react";
import { useUiPreferences } from "../lib/ui-preferences";
import { PET_FLOAT_MAX_ZOOM, PET_FLOAT_MIN_ZOOM, type usePetFloatPlacement } from "../lib/usePetFloatPlacement";
import "./agent-pet-placement-controls.css";

type PlacementControls = Pick<ReturnType<typeof usePetFloatPlacement>, "zoom" | "zoomBy" | "reset">;

export function AgentPetPlacementControls({ zoom, zoomBy, reset }: PlacementControls) {
  const { t } = useUiPreferences();
  return (
    <div className="pet-placement-controls" role="group" aria-label={t("角色位置与大小", "Character placement and size")}>
      <div className="pet-placement-row">
        <span>{t("角色大小", "Character size")}</span>
        <div className="pet-placement-stepper">
          <button type="button" aria-label={t("缩小角色", "Shrink character")} disabled={zoom <= PET_FLOAT_MIN_ZOOM}
            onClick={() => zoomBy(1 / 1.2)}><Minus size={14} /></button>
          <output aria-label={t("当前缩放", "Current scale")}>{Math.round(zoom * 100)}%</output>
          <button type="button" aria-label={t("放大角色", "Enlarge character")} disabled={zoom >= PET_FLOAT_MAX_ZOOM}
            onClick={() => zoomBy(1.2)}><Plus size={14} /></button>
        </div>
        <button type="button" className="pet-placement-reset" aria-label={t("恢复默认位置和大小", "Reset position and size")}
          title={t("恢复默认位置和大小", "Reset position and size")} onClick={reset}>
          <RotateCcw size={12} />{t("归位", "Reset")}
        </button>
      </div>
      <small>{t("拖动角色移动，滚动或双指捏合缩放。", "Drag to move. Scroll or pinch to resize.")}</small>
    </div>
  );
}
