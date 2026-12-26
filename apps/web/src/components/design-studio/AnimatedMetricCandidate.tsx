/** @jsxRuntime automatic */
import { useState, type FormEvent } from "react";
import { AnimatedMetric, MOTION_TOKENS } from "@better-me/ui/animated-metric";
import { ANIMATED_METRIC_MANIFEST } from "@better-me/ui/catalog";
import "@better-me/ui/animated-metric.css";
import type { UiLocale, UiTranslator } from "../../lib/ui-preferences";

const DEMO_INITIAL_VALUE=1250.75;
const DEMO_LOCALES=["zh-CN","en-US","de-DE","fr-FR"] as const;
type DemoLocale=typeof DEMO_LOCALES[number];

/** A trusted code-owned story only. The standalone library name is not registered as an Agent component. */
export function AnimatedMetricCandidate({t,locale}:{t:UiTranslator;locale:UiLocale}) {
  const [value,setValue]=useState(DEMO_INITIAL_VALUE);
  const [draft,setDraft]=useState(String(DEMO_INITIAL_VALUE));
  const [formatLocale,setFormatLocale]=useState<DemoLocale>(locale==="zh"?"zh-CN":"en-US");
  const [disableMotion,setDisableMotion]=useState(false);
  const [invalid,setInvalid]=useState(false);
  const apply=(event:FormEvent<HTMLFormElement>)=>{
    event.preventDefault();
    const text=draft.trim(),parsed=Number(text);
    // The story has an intentional bounded numeric range and a fixed 2-place display.
    // Editing a draft is not a committed metric update.
    if(!/^-?\d{1,6}(?:\.\d{1,2})?$/.test(text)||!Number.isFinite(parsed)){
      setInvalid(true);return;
    }
    setInvalid(false);
    setDraft(text);
    setValue(parsed===0?0:parsed);
  };
  const shared={value,unit:"pts",locale:formatLocale,fractionDigits:2,reserveIntegerDigits:6};
  return <section className="ds-metric-candidate" aria-label={t("独立动效组件候选","Independent motion component candidate")}>
    <p>{t("可信 React · 合成数值演示 · 未注册为 Agent 可调用组件","Trusted React · synthetic values · Not registered for Agent calls")}</p>
    <form className="ds-metric-controls" data-testid="design-metric-form" onSubmit={apply} noValidate>
      <div className="ds-metric-controls-row">
        <label>{t("数值草稿（小数点用 .）","Value draft (use . for decimals)")}
          <input type="text" inputMode="decimal" maxLength={10} value={draft} aria-invalid={invalid} data-testid="design-metric-value" onChange={event=>{setDraft(event.currentTarget.value);setInvalid(false);}}/>
        </label>
        <button type="submit" className="ds-button ds-primary" data-testid="design-metric-apply">{t("提交数值","Apply value")}</button>
      </div>
      {invalid&&<p role="alert">{t("请输入 ±999999.99 范围内的数值，最多两位小数。","Enter a number within ±999999.99 with at most two decimal places.")}</p>}
      <label>{t("数字格式","Number locale")}
        <select value={formatLocale} data-testid="design-metric-locale" onChange={event=>{const next=DEMO_LOCALES.find(item=>item===event.currentTarget.value);if(next)setFormatLocale(next);}}>
          <option value="zh-CN">中文 · zh-CN</option><option value="en-US">English · en-US</option>
          <option value="de-DE">Deutsch · de-DE</option><option value="fr-FR">Français · fr-FR</option>
        </select>
      </label>
      <label className="ds-metric-reduce-label"><input type="checkbox" checked={disableMotion} onChange={event=>setDisableMotion(event.currentTarget.checked)} data-testid="design-metric-reduced"/>{t("仅在预览禁用动效","Disable motion in this preview")}</label>
      <p>{t("系统减少动态效果偏好始终优先；不更改系统或应用设置。","System reduced-motion preference is always respected; no system or app settings change.")}</p>
    </form>
    <div className="ds-metric-comparison">
      <div data-design-metric="animated"><h3>{t("自动动效","Automatic motion")} · {MOTION_TOKENS.metricDurationMs}ms</h3>
        <AnimatedMetric {...shared} label={t("已提交数值","Committed value")} motion={disableMotion?"none":"auto"}/>
      </div>
      <div data-design-metric="instant"><h3>{t("即时显示","Instant display")}</h3>
        <AnimatedMetric {...shared} label={t("已提交数值","Committed value")} motion="none"/>
      </div>
    </div>
  </section>;
}

export function AnimatedMetricCandidateSpec({t}:{t:UiTranslator}) {
  const spec=ANIMATED_METRIC_MANIFEST;
  return <div className="ds-spec" aria-label={t("独立库候选规范","Independent library candidate specification")}>
    <h3>{t("独立库候选规范","Independent library candidate specification")}</h3>
    <code>@better-me/ui/animated-metric · v{spec.version}</code>
    <p>{t("本示例直接使用已固定的公开库组件，由宿主 React 渲染，不运行 QuickJS 或候选源码。AnimatedMetric 本身不可作为 Agent 组件调用；不会写入已注册 DESIGN.md 或组件目录。","This story renders the pinned public-library component directly in host React, with no QuickJS or candidate-source execution. AnimatedMetric itself is not an Agent component tag; it is excluded from registered DESIGN.md and the catalog.")}</p>
    <ul>{spec.designRules.map(rule=><li key={rule}>{rule}</li>)}</ul>
    <div className="ds-binding-list">{spec.tokenBindings.map(token=><span key={token}>{token}</span>)}</div>
  </div>;
}
