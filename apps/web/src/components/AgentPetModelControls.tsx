import { Box, Image, Upload } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { MAX_PET_GLB_BYTES } from "../lib/pet-glb-file";
import type { PetRoleModelIssue } from "../lib/pet-role-models";
import type { usePetRoleModel } from "../lib/usePetRoleModel";
import { useUiPreferences } from "../lib/ui-preferences";

export function AgentPetModelControls({ agentName, model, scene, canRestoreSample }: {
  agentName: string;
  model: ReturnType<typeof usePetRoleModel>;
  scene?: ReactNode;
  canRestoreSample: boolean;
}) {
  const { t } = useUiPreferences();
  const fileInput = useRef<HTMLInputElement>(null);
  const operation = useRef(false);
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState<PetRoleModelIssue>();
  const { asset, update } = model;
  const maxMb = MAX_PET_GLB_BYTES / 1024 / 1024;
  const error = issue === "unavailable" ? t("这台设备上没有 Codex 3D 示例。", "The Codex 3D sample is unavailable on this device.")
    : issue === "size"
    ? t(`模型文件不得超过 ${maxMb} MB。`, `The model must be at most ${maxMb} MB.`)
    : issue === "external-resources"
      ? t("请导出已内嵌贴图和网格的 GLB。", "Export a GLB with embedded textures and meshes.")
      : issue === "format"
        ? t("请选择包含网格的 GLB 2.0 文件。", "Choose a GLB 2.0 file containing a mesh.")
        : issue === "storage"
          ? t("无法保存角色模型。", "Couldn’t save the character model.")
          : undefined;

  async function change(entry: Parameters<typeof update>[0]) {
    if (operation.current) return;
    operation.current = true;
    setBusy(true);
    setIssue(undefined);
    try { setIssue(await update(entry)); }
    finally {
      operation.current = false;
      setBusy(false);
    }
  }

  return (
    <section className="agent-pet-model-controls" aria-label={t("角色 3D 模型", "3D character model")} aria-busy={busy}>
      {scene}
      <div className="agent-pet-model-toolbar">
        <div className="agent-pet-model-info">
          <strong><Box size={14} aria-hidden="true" />{asset ? `${agentName} 3D` : t("3D 模型", "3D model")}</strong>
          {asset?.attribution
            ? <small>{t("原角色 ZipZipPipe · 非商用二创", "Character by ZipZipPipe · Noncommercial adaptation")}</small>
            : asset && <small title={asset.name}>{asset.name}</small>}
        </div>
        <input ref={fileInput} type="file" accept=".glb,model/gltf-binary" hidden
          onChange={event => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (file) void change({ name: file.name, blob: file });
          }}
        />
        <div className="agent-pet-model-actions">
          {asset && <button type="button" className="agent-pet-tool-btn" disabled={busy} onClick={() => void change(null)}>
            <Image size={13} aria-hidden="true" />{t("使用立绘", "Use portrait")}
          </button>}
          {!asset && canRestoreSample && <button type="button" className="agent-pet-tool-btn" disabled={busy} onClick={() => void change("local-codex")}>
            <Box size={13} aria-hidden="true" />{t("使用 3D 示例", "Use 3D sample")}
          </button>}
          <button type="button" className="agent-pet-tool-btn" disabled={busy} onClick={() => fileInput.current?.click()}>
            <Upload size={13} aria-hidden="true" />{t("导入 GLB", "Import GLB")}
          </button>
        </div>
      </div>
      {error && <p className="agent-pet-model-message" role="alert">{error}</p>}
    </section>
  );
}
