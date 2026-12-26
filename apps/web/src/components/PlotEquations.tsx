/** @jsxRuntime automatic */
import { memo } from "react";
import { ChevronDown } from "lucide-react";
import { matchesPlotMeasurement, type AdaptivePlot } from "@better-me/agent-contracts";
import { useUiPreferences } from "../lib/ui-preferences";
import { MathFormula, renderMathText } from "./MathFormula";
import { plotNotation, plotSymbol } from "./plot-notation";
import "./plot-equations.css";

type Props = {
  block: AdaptivePlot;
  values: Readonly<Record<string,number>>;
  end: number | undefined;
  metrics: readonly number[] | undefined;
  isDark: boolean;
};
const Principle = memo(({ text }: { text:string }) => <p dir="auto">{renderMathText(text)}</p>);
function measurement(id: AdaptivePlot["metrics"][number]["expression"], limit:string) {
  const axis = id[0];
  if (id.endsWith("End")) return axis + "(" + limit + ")";
  const op = id.endsWith("Max") ? "\\max" : "\\min";
  return op + "_{0\\le t\\le " + limit + "}" + axis + "(t)";
}

export function PlotEquations({block, values, end, metrics}: Props) {
  const {t} = useUiPreferences();
  const inputs = Object.fromEntries(block.inputs.map(i=>[i.name,values[i.name] ?? i.value]));
  const duration = block.metrics.find(m=>m.expression==="end");
  function metricSymbol(name:string) {
    // A label such as "t" cannot also rename a distinct readout.
    if (["x","y","t","pi"].includes(name) || Object.hasOwn(inputs,name) ||
        block.metrics.filter(m=>m.name===name).length>1) return "";
    return plotSymbol(name);
  }
  const limit = duration && metricSymbol(duration.name) || "\\mathrm{end}";
  const trig = [block.x,block.y,block.end,...block.metrics.map(m=>m.formula)].some(f=>f && /(?:sin|cos)\s*\(/u.test(f));
  const rows = block.metrics.map((m,index)=>({ ...m, current:metrics?.[index] }));
  if (!duration) rows.unshift({name:"end",label:t("参数上限","Parameter limit"),expression:"end",unit:"",current:end});

  return <details open data-plot-principle="" className="bm-equations">
    <summary>{t("原理与方程", "Principle and equations")}<ChevronDown size={16} aria-hidden/></summary>
    <Principle text={block.principle}/>
    <div className="bm-equations-keys">
      {block.inputs.map(i=><span key={i.name}>
        {i.label}{i.unit && !i.label.includes(i.unit) ? " ("+i.unit+")" : ""} · <MathFormula source={plotSymbol(i.name)}/> = {inputs[i.name]}
      </span>)}
      {trig && <span>{t("三角函数使用角度制", "Angles in degrees")}</span>}
    </div>
    <div className="bm-equations-axes">
      {(["x","y"] as const).map(k=><div key={k} data-plot-equation={k}>
        <MathFormula source={k+"(t) = "+plotNotation(block[k])} display/>
      </div>)}
      <div><MathFormula source={"0\\le t\\le "+limit}/></div>
    </div>
    {rows.map(({expression,formula,current,name,label,unit})=>{
      const source = expression==="end" ? block.end : formula && current!==undefined &&
        matchesPlotMeasurement(formula,inputs,current) ? formula : undefined;
      const symbol = expression==="end" ? limit : metricSymbol(name);
      const equation = source ? plotNotation(source) : measurement(expression,limit);
      const substitution = source && plotNotation(source,inputs);
      return <div className="bm-equations-row" key={expression} data-plot-equation={expression}>
        <div className="bm-equations-symbol">
          <b>{label}</b>
          <MathFormula source={(symbol ? symbol+" = " : "")+equation} display/>
        </div>
        {current!==undefined && <div className="bm-equations-value">
          {substitution && substitution!==equation && <MathFormula source={substitution} display/>}
          <span>≈ <strong>{Number(current.toPrecision(5))}</strong> {unit}</span>
        </div>}
      </div>;
    })}
    {block.metrics.some(m=>/M(?:in|ax)$/u.test(m.expression)) &&
      <small>{t("极值取自曲线采样点，可能有少量误差。","Extrema are estimates from the sampled curve.")}</small>}
  </details>;
}
