import { useState } from "react";
import { createRoot } from "react-dom/client";
import "../../src/index.css";
import "../../src/studio.css";
import "../../src/theme.css";
import "../../src/atelier.css";
import "../../src/design-system/tokens.css";
import "../../src/design-system/primitives.css";
import "../../src/components/AtlasWorkspace";
import AtlasMapViewport from "../../src/components/atlas/AtlasMapViewport";
import type { AtlasPrototypeProps } from "../../src/components/atlas/prototypes/types";

// Only public landmarks and fictional jobs. No geolocation, private index or user data.
const sites = [
  { label: "上海 · 陆家嘴", longitude: 121.50125, latitude: 31.23550 },
  { label: "纽约 · 曼哈顿", longitude: -73.9857, latitude: 40.74844 },
  { label: "伦敦 · 金丝雀码头", longitude: -0.0195, latitude: 51.5051 },
  { label: "合成 3D Tiles 样例", longitude: 121.34, latitude: 31.12 },
  { label: "深圳 · 平安金融中心", longitude: 114.050355, latitude: 22.53664 },
  { label: "深圳 · 春笋", longitude: 113.94161, latitude: 22.517785 },
  { label: "深圳 · 京基一百", longitude: 114.101582, latitude: 22.545733 },
  { label: "深圳 · 市民中心", longitude: 114.054523, latitude: 22.546318 },
  { label: "上海 · 环球金融中心", longitude: 121.503041, latitude: 31.236578 },
  { label: "上海 · 东方明珠", longitude: 121.495261, latitude: 31.241891 },
] as const;
const query = new URLSearchParams(location.search);
const site = sites[Number(query.get("site"))] ?? sites[0];
const bucket: AtlasPrototypeProps["buckets"][number] = {
  ...site, id: "lab-building", displayGrade: "building",
  jobIds: ["sample"], locationIds: ["sample-location"], jobCount: 1, pinCount: 1, categories: [],
};
const buckets = [bucket];
const initialZoom = Number(query.get("z")) || 1.9;
const initialView = { center: (query.has("wide") ? [104, 26] : [site.longitude, site.latitude]) as [number, number],
  zoom: initialZoom, pitch: Number(query.get("pitch") ?? (initialZoom >= 13 ? 51 : 0)),
  bearing: Number(query.get("bearing") ?? (initialZoom >= 13 ? -18 : 0)) };
function DepthLab() {
  const [projection, setProjection] = useState<"flat" | "spatial">("spatial");
  const [request, setRequest] = useState(0);
  const [reframe, setReframe] = useState(0);
  return <section className="atlas-workspace atlas-experience atlas-command-center atlas-journey" data-pane-layout="wide"
    style={{ height: "100%", minWidth: 0, minHeight: 0, display: "grid", gridTemplate: "minmax(0,1fr) / minmax(0,1fr)", padding: 0 }}>
    <div className={query.has("dark") ? "atlas-map-card" : "atlas-map-card light"} style={{ minHeight: 0 }}><div className="atlas-scene" style={{ height: "100%" }}>
    <AtlasMapViewport mode={query.has("domestic") ? "domestic" : "global"} buckets={query.has("empty") ? [] : buckets}
      selectedBucketId={query.has("empty") ? undefined : bucket.id}
      basemap={query.has("online") ? undefined : null}
      selectedJobId={query.has("empty") ? undefined : "sample"} initialView={initialView} reframeRequest={reframe}
      onReturnToDistribution={() => { setRequest(0); setReframe(value => value + 1); }}
      focus={request ? { ...site, jobId: "sample", locationId: "sample-location", requestId: String(request),
        precision: "address", label: "演示岗位", locationLabel: site.label } : undefined}
      visual={{ theme: query.has("dark") ? "dark" : "light", viewMode: projection, autoRotate: false, maxDpr: query.has("lite") ? 1 : 1.15 }}
      onProjection={setProjection} onPick={() => setRequest(n => n + 1)}
      viewControls={!query.has("empty") && <button type="button" onClick={() => setRequest(n => n + 1)}>定位演示岗位</button>} />
    </div></div>
  </section>;
}
createRoot(document.getElementById("root")!).render(<DepthLab />);
