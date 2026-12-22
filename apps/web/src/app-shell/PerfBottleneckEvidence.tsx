import { PERF_GUARDRAIL_BUDGETS, visiblePaintTimings, type FrontendPerfSnapshot } from "../lib/perf-monitor";

type Translate = (zh: string, en: string) => string;

export interface PerfEvidenceRoute {
  service: string;
  route: string;
  maxMs: number;
  count: number;
}

function ms(value: number) {
  return `${Math.round(value)} ms`;
}

function relativeTime(value: number) {
  return `+${(value / 1000).toFixed(2)} s`;
}

export function PerfBottleneckEvidence({ snapshot, backend, t }: {
  snapshot: FrontendPerfSnapshot;
  backend?: PerfEvidenceRoute;
  t: Translate;
}) {
  const { diagnostics, webVitals, longTasks, alerts } = snapshot;
  const rows: { id: string; label: string; detail: string }[] = [];

  const shift = diagnostics?.peakLayoutShift;
  if (shift && webVitals.cls > 0) {
    const { topShift } = shift;
    const movement = topShift.dx !== undefined && topShift.dy !== undefined && (topShift.dx !== 0 || topShift.dy !== 0)
      ? ` · Δ(${topShift.dx}, ${topShift.dy}) px` : "";
    const mixed = topShift.hasHudSource ? t(" · 同帧含 HUD", " · Includes HUD movement") : "";
    const known = shift.attributedShift;
    const related = known?.node ? t(
      ` · 同窗口另一次偏移 ${known.node} (${known.score.toFixed(3)})`,
      ` · Another shift affected ${known.node} (${known.score.toFixed(3)})`,
    ) : "";
    rows.push({
      id: "layout",
      label: t("布局偏移", "Layout shift"),
      detail: t(
        `${topShift.node ?? "受影响节点未知"}${movement} · ${shift.count} 次 · 最大单次 ${topShift.score.toFixed(3)} · ${relativeTime(topShift.startTimeMs)}${mixed}${related}`,
        `${topShift.node ?? "Affected element unknown"}${movement} · ${shift.count} shifts · Largest ${topShift.score.toFixed(3)} · ${relativeTime(topShift.startTimeMs)}${mixed}${related}`,
      ),
    });
  }

  if (alerts.some(alert => alert.id === "fcp" || alert.id === "lcp")) {
    const paint = visiblePaintTimings(webVitals, diagnostics);
    const responseStart = diagnostics?.responseStartMs;
    const postResponse = webVitals.fcpMs !== null && responseStart != null && responseStart <= webVitals.fcpMs
      ? webVitals.fcpMs - responseStart : null;
    const parts = [
      webVitals.ttfbMs !== null ? t(`文档首字节 ${ms(webVitals.ttfbMs)}`, `Document TTFB ${ms(webVitals.ttfbMs)}`) : "",
      paint.hidden && paint.fcpMs !== null ? t(`首次可见到首绘 ${ms(paint.fcpMs)}`, `Visible to first paint ${ms(paint.fcpMs)}`) :
      postResponse !== null ? t(`收到响应到首绘 ${ms(postResponse)}`, `Response to first paint ${ms(postResponse)}`) : "",
      webVitals.lcpElement && diagnostics?.lcpSource === "native" ? `LCP ${webVitals.lcpElement}` : "",
      diagnostics?.initialVisibility === "hidden" && diagnostics.firstVisibleMs !== null
        ? t(`首次可见 ${relativeTime(diagnostics.firstVisibleMs)}`, `First visible ${relativeTime(diagnostics.firstVisibleMs)}`) : "",
    ].filter(Boolean);
    if (parts.length) rows.push({ id: "paint", label: t("启动阶段", "Startup"), detail: parts.join(" · ") });
  }

  const interaction = diagnostics?.worstInteraction;
  if (interaction && webVitals.inpMaxMs > PERF_GUARDRAIL_BUDGETS.inpMaxMs) {
    const parts = [
      [interaction.event, interaction.target].filter(Boolean).join(" "),
      interaction.startTimeMs !== undefined ? relativeTime(interaction.startTimeMs) : "",
      interaction.inputDelayMs !== undefined ? t(`等待 ${ms(interaction.inputDelayMs)}`, `Input delay ${ms(interaction.inputDelayMs)}`) : "",
      interaction.handlerMs !== undefined ? t(`处理 ${ms(interaction.handlerMs)}`, `Handler ${ms(interaction.handlerMs)}`) : "",
      interaction.presentationDelayMs !== undefined ? t(`绘制等待 ${ms(interaction.presentationDelayMs)}`, `Presentation delay ${ms(interaction.presentationDelayMs)}`) : "",
    ].filter(Boolean);
    rows.push({ id: "input", label: t("最慢交互", "Slowest input"), detail: parts.join(" · ") });
  }

  const windowSec = longTasks.windowSec ?? 60;
  const now = Date.parse(snapshot.timestamp);
  const elapsed = diagnostics?.timeOriginMs != null ? now - diagnostics.timeOriginMs : null;
  const frames = diagnostics?.longFrames ?? [];
  const frame = frames.reduce<(typeof frames)[number] | undefined>((top, candidate) => {
    if (elapsed !== null && candidate.startTime + candidate.durationMs < elapsed - windowSec * 1000) return top;
    return !top || candidate.blockingMs > top.blockingMs ? candidate : top;
  }, undefined);
  if (frame) {
    const source = frame.script?.dependency ?? frame.script?.path;
    const attribution = source
      ? [source, frame.script?.functionName, frame.script && ms(frame.script.durationMs)].filter(Boolean).join(" · ")
      : frame.styleAndLayoutStartMs ? t("包含样式与布局", "Includes style and layout") : "";
    rows.push({
      id: "frame",
      label: t("最重长帧", "Top long frame"),
      detail: [ms(frame.durationMs), t(`阻塞 ${ms(frame.blockingMs)}`, `Blocking ${ms(frame.blockingMs)}`), attribution, relativeTime(frame.startTime)].filter(Boolean).join(" · "),
    });
  } else if (longTasks.maxMs > 0) {
    rows.push({ id: "frame", label: t("主线程", "Main thread"), detail: t(
      `最近 ${windowSec} 秒最长任务 ${ms(longTasks.maxMs)} · 共 ${longTasks.count} 次`,
      `Longest task in ${windowSec} s · ${ms(longTasks.maxMs)} · ${longTasks.count} tasks`,
    ) });
  }

  const slow = diagnostics?.peakRequest;
  if (slow) {
    rows.push({
      id: "api",
      label: t("会话最慢请求", "Session peak request"),
      detail: [`${slow.method} ${slow.path}`, t(`浏览器 ${ms(slow.durationMs)}`, `Browser ${ms(slow.durationMs)}`),
        slow.serverAppMs != null ? t(`服务端 ${ms(slow.serverAppMs)}`, `Server ${ms(slow.serverAppMs)}`) : ""].filter(Boolean).join(" · "),
    });
  }
  if (backend) {
    rows.push({
      id: "backend",
      label: t("后端峰值", "Backend peak"),
      detail: t(
        `${backend.service} · ${backend.route} · ${ms(backend.maxMs)} · 累计 ${backend.count} 次`,
        `${backend.service} · ${backend.route} · ${ms(backend.maxMs)} · ${backend.count} samples`,
      ),
    });
  }

  if (!rows.length) return null;
  return (
    <dl className="bm-perf-evidence" tabIndex={0} aria-label={t("性能定位", "Performance evidence")} data-testid="perf-bottleneck-evidence">
      {rows.map(({ id, label, detail }) => (
        <div className="bm-perf-evidence-row" key={id} data-evidence={id}>
          <dt>{label}</dt>
          <dd title={detail}>{detail}</dd>
        </div>
      ))}
    </dl>
  );
}
