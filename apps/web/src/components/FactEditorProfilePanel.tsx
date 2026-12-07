import { memo, useCallback, useEffect, useRef, useState, type RefObject } from "react";
import type { Profile, TextStyleRange } from "@better-me/core";
import { Camera, Tag, Trash2, User } from "lucide-react";
import { updateResumeTraitSource } from "../lib/resume-translation";
import type { TranslateFn, ViewMode } from "./FactEditorClaimItem";
import { TagListEditor } from "./TagListEditor";
import { TextFormattingField } from "./TextFormattingField";

export const FactCareerGoalsCard = memo(function FactCareerGoalsCard({
  targetRoles,
  traits,
  traitTranslations,
  links,
  salaryRange,
  constraints,
  viewMode,
  t,
  onUpdateProfile,
  onEnsureBilingualView,
}: {
  targetRoles: Profile["targetRoles"];
  traits: Profile["traits"];
  traitTranslations: Profile["traitTranslations"];
  links: Profile["links"];
  salaryRange: Profile["salaryRange"];
  constraints: Profile["constraints"];
  viewMode: ViewMode;
  t: TranslateFn;
  onUpdateProfile: (updater: (p: Profile) => Profile) => void;
  onEnsureBilingualView: () => void;
}) {
  const updateTraitSource = (index: number, value?: string) => {
    onUpdateProfile((profile) => updateResumeTraitSource(profile, index, value));
  };

  const updateTraitEnglish = (source: string, value: string) => {
    if (!source.trim()) return;
    onUpdateProfile((profile) => {
      const translations = { ...profile.traitTranslations, [source]: value };
      if (!value.trim()) delete translations[source];
      return { ...profile, traitTranslations: translations };
    });
  };

  return (
    <div className="rounded-xl border border-[var(--color-line)] bg-white p-5 shadow-xs space-y-4">
      <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2 border-b border-slate-100 pb-3">
        <Tag className="h-4 w-4 text-[var(--color-accent)]" />
        {t("求职偏好与硬性红线 (SSOT)", "Job preferences & firm constraints (SSOT)")}</h3>

      <div data-editor-anchor="profile:targetRoles" className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <h4 className="text-xs font-semibold text-slate-700">{t("目标岗位", "Target roles")}</h4>
          <button type="button" onClick={() => onUpdateProfile((profile) => ({ ...profile, targetRoles: [...profile.targetRoles, { zh: "", en: "" }] }))} className="text-xs font-medium text-[var(--color-accent)]">{t("+ 添加目标岗位", "+ Add target role")}</button>
        </div>
        {targetRoles.map((role, index) => (
          <div key={index} className="flex items-start gap-2 rounded-lg border border-slate-200 p-2">
            <div className="grid flex-1 gap-2 sm:grid-cols-2">
              {viewMode !== "en" && (
                <div>
                  <label htmlFor={`target-role-zh-${index}`} className="mb-1 block text-[11px] text-slate-600">{t("目标岗位（中文）", "Target role (Chinese)")}</label>
                  <input id={`target-role-zh-${index}`} value={role.zh} placeholder={t("填写实际目标岗位", "Enter your actual target role")} onChange={(event) => onUpdateProfile((profile) => ({ ...profile, targetRoles: profile.targetRoles.map((item, itemIndex) => itemIndex === index ? { ...item, zh: event.target.value } : item) }))} className="w-full rounded border border-slate-200 px-2 py-1 text-xs outline-none focus:border-[var(--color-accent)]" />
                </div>
              )}
              {viewMode !== "zh" && (
                <div>
                  <label htmlFor={`target-role-en-${index}`} className="mb-1 block text-[11px] text-slate-600">Target role (English)</label>
                  <input id={`target-role-en-${index}`} value={role.en ?? ""} placeholder="Optional English role" onChange={(event) => onUpdateProfile((profile) => ({ ...profile, targetRoles: profile.targetRoles.map((item, itemIndex) => itemIndex === index ? { ...item, en: event.target.value } : item) }))} className="w-full rounded border border-slate-200 px-2 py-1 text-xs outline-none focus:border-[var(--color-accent)]" />
                </div>
              )}
            </div>
            <button type="button" aria-label={t(`删除第 ${index + 1} 个目标岗位`, `Delete target role ${index + 1}`)} onClick={() => onUpdateProfile((profile) => ({ ...profile, targetRoles: profile.targetRoles.filter((_, itemIndex) => itemIndex !== index) }))} className="rounded p-1 text-slate-400 hover:text-rose-600"><Trash2 className="h-3.5 w-3.5" /></button>
          </div>
        ))}
      </div>

      <div data-editor-anchor="profile:traits" className="space-y-2 border-t border-slate-100 pt-3">
        <div className="flex items-center justify-between gap-2">
          <h4 className="text-xs font-semibold text-slate-700">{t("核心优势与专长", "Strengths & expertise")}</h4>
          <button type="button" onClick={() => {
            onEnsureBilingualView();
            onUpdateProfile((profile) => ({ ...profile, traits: [...profile.traits, ""] }));
          }} className="text-xs font-medium text-[var(--color-accent)]">{t("+ 添加优势", "+ Add strength")}</button>
        </div>
        {traits.map((trait, index) => (
          <div key={index} className="flex items-end gap-2">
            <div className="grid min-w-0 flex-1 gap-2">
              {viewMode !== "en" && (
                <input aria-label={t(`第 ${index + 1} 条核心优势`, `Strength ${index + 1}`)} value={trait} placeholder={t("填写有经历或作品支持的优势", "Enter a strength supported by experience or work samples")} onChange={(event) => updateTraitSource(index, event.target.value)} className="w-full rounded border border-slate-200 px-2 py-1 text-xs outline-none focus:border-[var(--color-accent)]" />
              )}
              {viewMode !== "zh" && (
                <label className="block text-xs text-slate-600">
                  {t("核心优势（英文）", "Key competency (English)")}
                  <input value={Object.hasOwn(traitTranslations ?? {}, trait) ? traitTranslations?.[trait] ?? "" : ""} placeholder="Optional English competency" disabled={!trait.trim()} onChange={(event) => updateTraitEnglish(trait, event.target.value)} className="w-full rounded border border-slate-200 px-2 py-1 text-xs outline-none focus:border-[var(--color-accent)]" />
                </label>
              )}
            </div>
            <button type="button" aria-label={t(`删除第 ${index + 1} 条核心优势`, `Delete strength ${index + 1}`)} onClick={() => updateTraitSource(index)} className="rounded p-1 text-slate-400 hover:text-rose-600"><Trash2 className="h-3.5 w-3.5" /></button>
          </div>
        ))}
        <p className="text-[11px] text-slate-500">{t("支持中英文对照；可通过顶部「生成英文简历」自动生成英文表达，也可在此直接微调。", "Supports Chinese/English; generate drafts via “Generate English resume” or edit directly here.")}</p>
      </div>

      <div data-editor-anchor="profile:links" className="space-y-2 border-t border-slate-100 pt-3">
        <div className="flex items-center justify-between gap-2">
          <h4 className="text-xs font-semibold text-slate-700">{t("作品与个人链接", "Portfolio & personal links")}</h4>
          <button type="button" onClick={() => onUpdateProfile((profile) => ({ ...profile, links: [...profile.links, { label: "", url: "" }] }))} className="text-xs font-medium text-[var(--color-accent)]">{t("+ 添加链接", "+ Add link")}</button>
        </div>
        {links.map((link, index) => (
          <div key={index} className="flex items-start gap-2 rounded-lg border border-slate-200 p-2">
            <div className="grid flex-1 gap-2">
              <input aria-label={t(`第 ${index + 1} 个链接名称`, `Link ${index + 1} label`)} value={link.label} placeholder={t("链接名称，如 GitHub / 作品集", "Link label, such as GitHub / Portfolio")} onChange={(event) => onUpdateProfile((profile) => ({ ...profile, links: profile.links.map((item, itemIndex) => itemIndex === index ? { ...item, label: event.target.value } : item) }))} className="w-full rounded border border-slate-200 px-2 py-1 text-xs outline-none focus:border-[var(--color-accent)]" />
              <input type="url" aria-label={t(`第 ${index + 1} 个链接地址`, `Link ${index + 1} URL`)} value={link.url} placeholder="https://" onChange={(event) => onUpdateProfile((profile) => ({ ...profile, links: profile.links.map((item, itemIndex) => itemIndex === index ? { ...item, url: event.target.value.trim() } : item) }))} className="w-full rounded border border-slate-200 px-2 py-1 text-xs outline-none focus:border-[var(--color-accent)]" />
            </div>
            <button type="button" aria-label={t(`删除第 ${index + 1} 个链接`, `Delete link ${index + 1}`)} onClick={() => onUpdateProfile((profile) => ({ ...profile, links: profile.links.filter((_, itemIndex) => itemIndex !== index) }))} className="rounded p-1 text-slate-400 hover:text-rose-600"><Trash2 className="h-3.5 w-3.5" /></button>
          </div>
        ))}
      </div>

      <div>
        <label className="block text-xs font-semibold text-slate-700 mb-1">
          {t("期望薪资范围 (K / 月)", "Expected salary (thousands / month)")}</label>
        <div className="flex items-center gap-2 max-w-xs">
          <input
            type="number"
            aria-label={t("最低期望薪资 (K/月)", "Minimum expected salary (K/month)")}
            value={salaryRange?.minK ?? 20}
            onChange={(e) =>
              onUpdateProfile((p) => ({
                ...p,
                salaryRange: {
                  minK: Number(e.target.value),
                  maxK: p.salaryRange?.maxK ?? 28,
                  currency: p.salaryRange?.currency ?? "CNY",
                },
              }))
            }
            className="w-24 rounded-lg border border-[var(--color-line)] px-3 py-1.5 text-sm outline-none focus:border-[var(--color-accent)]"
          />
          <span className="text-slate-400">{t("至", "to")}</span>
          <input
            type="number"
            aria-label={t("最高期望薪资 (K/月)", "Maximum expected salary (K/month)")}
            value={salaryRange?.maxK ?? 28}
            onChange={(e) =>
              onUpdateProfile((p) => ({
                ...p,
                salaryRange: {
                  minK: p.salaryRange?.minK ?? 20,
                  maxK: Number(e.target.value),
                  currency: p.salaryRange?.currency ?? "CNY",
                },
              }))
            }
            className="w-24 rounded-lg border border-[var(--color-line)] px-3 py-1.5 text-sm outline-none focus:border-[var(--color-accent)]"
          />
          <span className="text-xs text-slate-500 font-medium">K / {salaryRange?.currency ?? "CNY"}</span>
        </div>
      </div>

      <div data-editor-anchor="profile:constraints">
        <label className="block text-xs font-semibold text-slate-700 mb-1.5">
          {t("求职红线约束（绝不妥协的原则）", "Firm job constraints")}</label>
        <TagListEditor
          tags={constraints}
          onChange={(nextConstraints) => onUpdateProfile((p) => ({ ...p, constraints: nextConstraints }))}
          variant="warning"
          pillShape="pill"
          addLabel={t("红线规则", "Rule")}
          placeholder={t("输入红线约束规则 (例如：不接受高频出差, 双休)", "Enter a firm constraint (for example: No frequent travel, two-day weekends)")}
          ariaLabel={t("求职红线约束", "Job constraints")}
          inputAriaLabel={t("约束规则名称", "Constraint rule name")}
        />
      </div>
    </div>
  );
});

export interface FactProfilePanelProps {
  profile: Profile;
  viewMode: ViewMode;
  textStyles: Record<string, TextStyleRange[]> | undefined;
  hasStylesSupport: boolean;
  scrollerRef: RefObject<HTMLDivElement | null>;
  t: TranslateFn;
  onUpdateProfile: (updater: (p: Profile) => Profile) => void;
  onEnsureBilingualView: () => void;
  onFieldStylesChange: (key: string, ranges: TextStyleRange[]) => void;
}

export const FactProfilePanel = memo(function FactProfilePanel({
  profile,
  viewMode,
  textStyles,
  hasStylesSupport,
  scrollerRef,
  t,
  onUpdateProfile,
  onEnsureBilingualView,
  onFieldStylesChange,
}: FactProfilePanelProps) {
  const avatarInputRef = useRef<HTMLInputElement>(null);
  const avatarReadIdRef = useRef(0);
  const [avatarError, setAvatarError] = useState("");

  useEffect(() => () => {
    avatarReadIdRef.current += 1;
  }, []);

  const readAvatar = useCallback((file: File) => {
    if (!file.type.startsWith("image/")) {
      setAvatarError(t("请选择图片文件。", "Choose an image file."));
      return;
    }
    const readId = ++avatarReadIdRef.current;
    setAvatarError("");
    const reader = new FileReader();
    reader.onload = () => {
      if (readId !== avatarReadIdRef.current) return;
      if (typeof reader.result !== "string") {
        setAvatarError(t("图片读取失败，请重新选择。", "The image could not be read. Choose it again."));
        return;
      }
      const dataUrl = reader.result;
      onUpdateProfile((prev) => ({ ...prev, avatarUrl: dataUrl }));
    };
    reader.onerror = () => {
      if (readId === avatarReadIdRef.current) {
        setAvatarError(t("图片读取失败，请重新选择。", "The image could not be read. Choose it again."));
      }
    };
    reader.readAsDataURL(file);
  }, [onUpdateProfile, t]);

  const handleAvatarUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    readAvatar(file);
    e.target.value = "";
  };

  useEffect(() => {
    const handlePaste = (e: ClipboardEvent) => {
      const target = e.target;
      if (
        !(target instanceof HTMLElement) ||
        !scrollerRef.current?.contains(target) ||
        !scrollerRef.current.getClientRects().length ||
        target.closest("input, textarea, select") ||
        target.isContentEditable
      ) {
        return;
      }
      const items = e.clipboardData?.items;
      if (!items) return;
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (!item) continue;
        if (item.type.startsWith("image/")) {
          const file = item.getAsFile();
          if (file) {
            e.preventDefault();
            readAvatar(file);
            break;
          }
        }
      }
    };
    window.addEventListener("paste", handlePaste);
    return () => window.removeEventListener("paste", handlePaste);
  }, [readAvatar, scrollerRef]);

  const handleDisplayNameZhStyles = useCallback(
    (ranges: TextStyleRange[]) => onFieldStylesChange("profile:displayName:zh", ranges),
    [onFieldStylesChange],
  );
  const handleDisplayNameEnStyles = useCallback(
    (ranges: TextStyleRange[]) => onFieldStylesChange("profile:displayName:en", ranges),
    [onFieldStylesChange],
  );
  const handleHeadlineZhStyles = useCallback(
    (ranges: TextStyleRange[]) => onFieldStylesChange("profile:headline:zh", ranges),
    [onFieldStylesChange],
  );
  const handleHeadlineEnStyles = useCallback(
    (ranges: TextStyleRange[]) => onFieldStylesChange("profile:headline:en", ranges),
    [onFieldStylesChange],
  );

  const handleDisplayNameZhChange = useCallback(
    (value: string) => onUpdateProfile((p) => ({ ...p, displayName: { ...p.displayName, zh: value } })),
    [onUpdateProfile],
  );
  const handleDisplayNameEnChange = useCallback(
    (value: string) => onUpdateProfile((p) => ({ ...p, displayName: { ...p.displayName, en: value } })),
    [onUpdateProfile],
  );
  const handleHeadlineZhChange = useCallback(
    (value: string) => onUpdateProfile((p) => ({ ...p, headline: { zh: value, en: p.headline?.en ?? "" } })),
    [onUpdateProfile],
  );
  const handleHeadlineEnChange = useCallback(
    (value: string) => onUpdateProfile((p) => ({ ...p, headline: { zh: p.headline?.zh ?? "", en: value } })),
    [onUpdateProfile],
  );

  return (
    <div data-editor-anchor="profile" className="space-y-6 max-w-2xl mx-auto py-2">
      <div className="rounded-xl border border-[var(--color-line)] bg-white p-5 shadow-xs space-y-4">
        <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2 border-b border-slate-100 pb-3">
          <User className="h-4 w-4 text-[var(--color-accent)]" />
          {t("基本个人信息", "Basic information")}</h3>

        <div data-editor-anchor="profile:photo" className="flex items-center gap-4 border-b border-slate-100 pb-4">
          <div className="relative group shrink-0">
            {profile.avatarUrl ? (
              <img
                src={profile.avatarUrl}
                alt="Avatar"
                className="h-20 w-16 rounded-lg border border-slate-300 object-cover shadow-xs"
              />
            ) : (
              <div className="flex h-20 w-16 flex-col items-center justify-center rounded-lg border-2 border-dashed border-slate-200 bg-slate-50 text-slate-400">
                <User className="h-6 w-6" />
                <span className="text-[10px] mt-1 font-medium">{t("无头像", "No photo")}</span>
              </div>
            )}
          </div>
          <div className="space-y-1.5 min-w-0">
            <div className="flex items-center gap-2">
              <input
                type="file"
                ref={avatarInputRef}
                onChange={handleAvatarUpload}
                accept="image/*"
                className="hidden"
              />
              <button
                type="button"
                onClick={() => avatarInputRef.current?.click()}
                className="flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 shadow-2xs hover:bg-slate-50 transition"
              >
                <Camera className="h-3.5 w-3.5 text-slate-500" />
                <span>{profile.avatarUrl ? t("更换照片", "Change photo") : t("上传个人头像", "Upload photo")}</span>
              </button>
              {profile.avatarUrl && (
                <button
                  type="button"
                  onClick={() => {
                    avatarReadIdRef.current += 1;
                    setAvatarError("");
                    onUpdateProfile((p) => ({ ...p, avatarUrl: undefined }));
                  }}
                  className="rounded-md border border-slate-200 bg-white px-2 py-1 text-xs text-rose-600 hover:bg-rose-50 transition"
                >
                  {t("移除", "Remove")}</button>
              )}
            </div>
            <p className="text-[11px] text-slate-400">{t("上传或粘贴 JPG / PNG。在「设计」中控制显示，随简历保存。", "Upload or paste a JPG / PNG. Control visibility in Design; saved with your resume.")}</p>
            {avatarError && <p role="alert" className="text-xs text-rose-700">{avatarError}</p>}
          </div>
        </div>

        <div data-editor-anchor="profile:displayName" className={viewMode === "bilingual" ? "grid grid-cols-1 md:grid-cols-2 gap-4" : "grid grid-cols-1 gap-4"}>
          {(viewMode === "bilingual" || viewMode === "zh") && (
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                {t("中文姓名", "Name in Chinese")}</label>
              <TextFormattingField
                label={t("中文姓名", "Name in Chinese")}
                rows={1}
                ranges={textStyles?.["profile:displayName:zh"]}
                onStylesChange={hasStylesSupport ? handleDisplayNameZhStyles : undefined}
                value={profile.displayName.zh}
                onChange={handleDisplayNameZhChange}
              />
            </div>
          )}

          {(viewMode === "bilingual" || viewMode === "en") && (
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                {t("英文姓名 (English Name)", "Name in English")}</label>
              <TextFormattingField
                label={t("英文姓名", "Name in English")}
                rows={1}
                ranges={textStyles?.["profile:displayName:en"]}
                onStylesChange={hasStylesSupport ? handleDisplayNameEnStyles : undefined}
                value={profile.displayName.en ?? ""}
                onChange={handleDisplayNameEnChange}
              />
            </div>
          )}
        </div>

        <div data-editor-anchor="profile:headline" className="space-y-3 pt-1">
          {(viewMode === "bilingual" || viewMode === "zh") && (
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                {t("个人定位 / 一句话简介 (中文)", "Headline / short introduction (Chinese)")}</label>
              <TextFormattingField
                label={t("中文个人定位", "Headline in Chinese")}
                writingKey={JSON.stringify(["profile_headline", "zh"])}
                rows={1}
                ranges={textStyles?.["profile:headline:zh"]}
                onStylesChange={hasStylesSupport ? handleHeadlineZhStyles : undefined}
                value={profile.headline?.zh ?? ""}
                onChange={handleHeadlineZhChange}
                placeholder={t("例如：产品设计师 · 专注用户体验", "For example: Product Designer · Focused on user experience")}
              />
            </div>
          )}

          {(viewMode === "bilingual" || viewMode === "en") && (
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Professional Headline (English)
              </label>
              <TextFormattingField
                label={t("英文个人定位", "Headline in English")}
                writingKey={JSON.stringify(["profile_headline", "en"])}
                rows={1}
                ranges={textStyles?.["profile:headline:en"]}
                onStylesChange={hasStylesSupport ? handleHeadlineEnStyles : undefined}
                value={profile.headline?.en ?? ""}
                onChange={handleHeadlineEnChange}
                placeholder="e.g. Distributed Systems Engineer · Cloud Native Architecture"
              />
            </div>
          )}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-1">
          {([
            { field: "education", zh: t("学历（中文）", "Education (Chinese)"), en: t("学历（英文）", "Education (English)") },
            { field: "location", zh: t("所在城市（中文）", "Location (Chinese)"), en: t("所在城市（英文）", "Location (English)") },
          ] as const).map(({ field, zh, en }) => (
            <div key={field} data-editor-anchor={`profile:${field}`} className="space-y-2">
              {viewMode !== "en" && (
                <label className="block text-xs font-semibold text-slate-700">
                  {zh}
                  <input
                    type="text"
                    value={profile[field]?.zh ?? ""}
                    onChange={(event) => {
                      const value = event.target.value;
                      onUpdateProfile((prev) => ({
                        ...prev,
                        [field]: { ...prev[field], zh: value },
                      }));
                    }}
                    className="mt-1 w-full rounded-lg border border-[var(--color-line)] px-3 py-1.5 text-sm focus:border-[var(--color-accent)] outline-none"
                  />
                </label>
              )}
              {viewMode !== "zh" && (
                <label className="block text-xs font-semibold text-slate-700">
                  {en}
                  <input
                    type="text"
                    value={profile[field]?.en ?? ""}
                    onChange={(event) => {
                      const value = event.target.value;
                      onUpdateProfile((prev) => ({
                        ...prev,
                        [field]: { zh: prev[field]?.zh ?? "", en: value },
                      }));
                    }}
                    className="mt-1 w-full rounded-lg border border-[var(--color-line)] px-3 py-1.5 text-sm focus:border-[var(--color-accent)] outline-none"
                  />
                </label>
              )}
            </div>
          ))}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-1">
          <div data-editor-anchor="profile:email">
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              {t("邮箱 (Email)", "Email")}</label>
            <input
              type="email"
              value={profile.email ?? ""}
              onChange={(e) => onUpdateProfile((p) => ({ ...p, email: e.target.value.trim() || undefined }))}
              className="w-full rounded-lg border border-[var(--color-line)] px-3 py-1.5 text-sm focus:border-[var(--color-accent)] outline-none"
              placeholder="name@example.com"
            />
          </div>
          <div data-editor-anchor="profile:phone">
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              {t("电话 (Phone)", "Phone")}</label>
            <input
              type="text"
              value={profile.phone ?? ""}
              onChange={(e) => onUpdateProfile((p) => ({ ...p, phone: e.target.value }))}
              className="w-full rounded-lg border border-[var(--color-line)] px-3 py-1.5 text-sm focus:border-[var(--color-accent)] outline-none"
              placeholder="+86 138-0000-0000"
            />
          </div>
        </div>
      </div>

      <FactCareerGoalsCard
        targetRoles={profile.targetRoles}
        traits={profile.traits}
        traitTranslations={profile.traitTranslations}
        links={profile.links}
        salaryRange={profile.salaryRange}
        constraints={profile.constraints}
        viewMode={viewMode}
        t={t}
        onUpdateProfile={onUpdateProfile}
        onEnsureBilingualView={onEnsureBilingualView}
      />
    </div>
  );
});
