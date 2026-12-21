import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUpDown,
  Bike,
  Briefcase,
  Car,
  Check,
  ClipboardPaste,
  ExternalLink,
  Footprints,
  Home,
  KeyRound,
  Layers,
  MapPin,
  Navigation,
  Plus,
  Route,
  Search,
  Sparkles,
  Target,
  TrainFront,
  Trash2,
  X,
} from "lucide-react";
import {
  HousingCandidateSchema,
  MAX_DAILY_COMMUTE_STRAIGHT_KM,
  PersonalAnchorSchema,
  estimateCoordinateCommuteL1,
  evaluateWorklifeEconomics,
  haversineKm,
  parseHousingClipText,
  type CommuteLeg,
  type CommuteMode,
  type CommuteRouteQuote,
  type DepartureSlot,
  type HousingCandidate,
  type HousingCandidateStatus,
  type HousingCheckState,
  type HousingViewingChecklist,
  type PersonalAnchor,
  type PersonalAnchorKind,
  type SweetSpotZone,
  type Wgs84Coordinate,
} from "@better-me/opportunities";
import { safeHref } from "../../lib/safe-href";
import { requestSearchLocation, type StreetSearchHit } from "./prototypes/user-location";
import { AtlasLivingEnvCard } from "./AtlasLivingEnvCard";
import type { CommuteDestination, CommuteOffice } from "./commute-destinations";
import "./AtlasCommuteHousingPanel.css";

export type AtlasCommuteHousingPanelProps = {
  lens: "commute" | "housing";
  onChangeLens: (lens: "jobs" | "commute" | "housing") => void;
  anchors: readonly PersonalAnchor[];
  activeAnchor: PersonalAnchor | undefined;
  onUpsertAnchor: (anchor: PersonalAnchor, makeActive?: boolean) => void;
  onDeleteAnchor: (id: string) => void;
  onSelectAnchor: (id: string) => void;
  mode: CommuteMode;
  onChangeMode: (mode: CommuteMode) => void;
  departureSlot: DepartureSlot;
  onChangeDepartureSlot: (slot: DepartureSlot) => void;
  maxCommuteMinutes: number | undefined;
  onChangeMaxCommuteMinutes: (minutes: number | undefined) => void;
  showIsochrones: boolean;
  onToggleIsochrones: (show: boolean) => void;
  sortByCommute: boolean;
  onToggleSortByCommute: () => void;
  activeRouteJobTitle?: string;
  activeRoute?: CommuteRouteQuote | null;
  destination?: CommuteDestination;
  amapConfigured?: boolean;
  /** Candidate jobs available for Sweet Spot & N×M Housing-Job comparison (from visible/saved jobs with valid office coordinates). */
  mappableJobs: ReadonlyArray<{
    jobId: string;
    title: string;
    companyName: string;
    annualGrossCny?: number;
    workMode?: "remote" | "hybrid" | "onsite" | "unknown";
    locationId: string;
    locationLabel: string;
    coordinates: Wgs84Coordinate;
    routePrecision?: CommuteRouteQuote["precision"];
  }>;
  selectedSweetSpotJobIds: readonly string[];
  onChangeSweetSpotJobIds: (ids: string[]) => void;
  includePartnerInSweetSpot: boolean;
  onTogglePartnerInSweetSpot: (include: boolean) => void;
  sweetSpots: readonly SweetSpotZone[];
  selectedSweetSpotId?: string;
  onSelectSweetSpot: (zone: SweetSpotZone | null) => void;
  housingCandidates: readonly HousingCandidate[];
  selectedHousingId?: string;
  onSelectHousingCandidate: (id: string | undefined) => void;
  onUpsertHousingCandidate: (candidate: HousingCandidate) => void;
  onDeleteHousingCandidate: (id: string) => void;
  pickingMode: { kind: "anchor" | "housing"; label: string } | null;
  onRequestMapPick: (mode: { kind: "anchor" | "housing"; label: string } | null) => void;
  lastMapPickedCoord?: {
    requestSeq: number;
    pickId?: string;
    kind?: "anchor" | "housing";
    isEnrichment?: boolean;
    longitude: number;
    latitude: number;
    streetLabel?: string;
    cityLabel?: string;
    district?: string;
  } | null;
  hideLensSwitcher?: boolean;
  scopedL2Quotes?: ReadonlyMap<string, CommuteRouteQuote>;
  fetchImpl?: typeof fetch;
};

type HubPreset = {
  id: string;
  city: string;
  district: string;
  label: string;
  latitude: number;
  longitude: number;
};

const HUB_PRESETS: readonly HubPreset[] = [
  { id: "sh-peoples", city: "上海", district: "黄浦区", label: "人民广场", latitude: 31.2328, longitude: 121.4752 },
  { id: "sh-xujiahui", city: "上海", district: "徐汇区", label: "徐家汇", latitude: 31.1948, longitude: 121.4368 },
  { id: "sh-zhangjiang", city: "上海", district: "浦东新区", label: "张江高科", latitude: 31.2018, longitude: 121.5877 },
  { id: "sh-century", city: "上海", district: "浦东新区", label: "世纪大道", latitude: 31.2289, longitude: 121.5272 },
  { id: "sh-hongqiao", city: "上海", district: "闵行区", label: "虹桥火车站", latitude: 31.1941, longitude: 121.3189 },
  { id: "bj-xierqi", city: "北京", district: "海淀区", label: "西二旗", latitude: 40.0531, longitude: 116.3061 },
  { id: "bj-zhongguancun", city: "北京", district: "海淀区", label: "中关村", latitude: 39.9839, longitude: 116.3165 },
  { id: "bj-wangjing", city: "北京", district: "朝阳区", label: "望京", latitude: 39.9985, longitude: 116.4694 },
  { id: "bj-guomao", city: "北京", district: "朝阳区", label: "国贸", latitude: 39.9091, longitude: 116.4618 },
  { id: "sz-gaoxinyuan", city: "深圳", district: "南山区", label: "高新园", latitude: 22.5403, longitude: 113.9538 },
  { id: "sz-chegongmiao", city: "深圳", district: "福田区", label: "车公庙", latitude: 22.5362, longitude: 114.0281 },
  { id: "sz-futian", city: "深圳", district: "福田区", label: "福田", latitude: 22.5398, longitude: 114.0544 },
  { id: "sz-north", city: "深圳", district: "龙华区", label: "深圳北站", latitude: 22.6097, longitude: 114.0292 },
  { id: "hz-chuangjing", city: "杭州", district: "余杭区", label: "创景路", latitude: 30.2814, longitude: 120.0056 },
  { id: "hz-wulin", city: "杭州", district: "拱墅区", label: "武林广场", latitude: 30.2719, longitude: 120.1633 },
  { id: "hz-qianjiang", city: "杭州", district: "上城区", label: "市民中心", latitude: 30.2467, longitude: 120.2102 },
  { id: "hz-jiangling", city: "杭州", district: "滨江区", label: "江陵路", latitude: 30.2096, longitude: 120.2175 },
];

const HUB_CITIES = ["上海", "北京", "深圳", "杭州"] as const;

const ANCHOR_KIND_META: Readonly<Record<PersonalAnchorKind, { emoji: string; defaultLabel: string }>> = {
  home: { emoji: "🏠", defaultLabel: "我的住处" },
  "rental-candidate": { emoji: "🔑", defaultLabel: "备选房" },
  "partner-work": { emoji: "💼", defaultLabel: "伴侣公司" },
  custom: { emoji: "📍", defaultLabel: "自定义锚点" },
};

const MODE_OPTIONS: ReadonlyArray<{ value: CommuteMode; label: string; Icon: typeof TrainFront }> = [
  { value: "transit", label: "公交地铁", Icon: TrainFront },
  { value: "cycling", label: "骑行", Icon: Bike },
  { value: "driving", label: "驾车", Icon: Car },
  { value: "walking", label: "步行", Icon: Footprints },
];

const SLOT_OPTIONS: ReadonlyArray<{ value: DepartureSlot; label: string }> = [
  { value: "morning-peak", label: "早高峰" },
  { value: "daytime", label: "平峰" },
  { value: "evening-peak", label: "晚高峰" },
];

const MAX_MINUTES_OPTIONS: ReadonlyArray<{ value: number | undefined; label: string }> = [
  { value: undefined, label: "不限" },
  { value: 30, label: "≤30m" },
  { value: 45, label: "≤45m" },
  { value: 60, label: "≤60m" },
];

const ISOCHRONE_LEGEND = [
  { minutes: "15m", color: "#10B981" },
  { minutes: "30m", color: "#0EA5E9" },
  { minutes: "45m", color: "#F59E0B" },
  { minutes: "60m", color: "#F43F5E" },
] as const;

const HOUSING_STATUS_LABELS: Readonly<Record<HousingCandidateStatus, string>> = {
  shortlisted: "待看",
  visited: "已看备选",
  signed: "已签约",
  eliminated: "淘汰",
};

const CHECKLIST_FIELDS: ReadonlyArray<{ key: keyof HousingViewingChecklist; label: string }> = [
  { key: "quietEnvironment", label: "隔音" },
  { key: "daylightVentilation", label: "采光通风" },
  { key: "plumbingWaterPressure", label: "水压排水" },
  { key: "cellWifiSignal", label: "手机信号" },
  { key: "elevatorSecurity", label: "电梯安防" },
  { key: "contractClear", label: "合同条款" },
];

const CHECK_CYCLE: readonly HousingCheckState[] = ["unchecked", "pass", "warn", "fail"];

const CHECK_STATE_LABELS: Readonly<Record<HousingCheckState, string>> = {
  unchecked: "未检",
  pass: "通过",
  warn: "存疑",
  fail: "踩雷",
};

const EMPTY_CHECKLIST: HousingViewingChecklist = {
  quietEnvironment: "unchecked",
  daylightVentilation: "unchecked",
  plumbingWaterPressure: "unchecked",
  cellWifiSignal: "unchecked",
  elevatorSecurity: "unchecked",
  contractClear: "unchecked",
};

function formatDistanceMeters(meters: number): string {
  if (!Number.isFinite(meters) || meters < 0) return "";
  if (meters < 1000) return `${Math.round(meters)}m`;
  return `${(meters / 1000).toFixed(1)}km`;
}

function providerLabel(quote: CommuteRouteQuote): string {
  if (quote.provider === "amap") return "高德路线规划";
  if (quote.provider === "osrm") return "公开路网";
  if (quote.provider === "offline-metro") return "本地地铁拓扑估算";
  return "距离与速度估算";
}

function legEmoji(kind: CommuteLeg["kind"]): string {
  if (kind === "walk") return "🚶";
  if (kind === "metro") return "🚇";
  if (kind === "bus") return "🚌";
  if (kind === "cycle") return "🚲";
  return "🚗";
}

function nextCheckState(current: HousingCheckState): HousingCheckState {
  const idx = CHECK_CYCLE.indexOf(current);
  return CHECK_CYCLE[(idx + 1) % CHECK_CYCLE.length] ?? "unchecked";
}

function OfficePicker({ label, offices, activeId, onChange }: {
  label: string; offices: readonly CommuteOffice[]; activeId?: string; onChange: (id: string) => void;
}) {
  return <label className="atlas-ch-office-picker"><span>{label}</span>
    <select className="atlas-ch-select" value={activeId ?? ""} onChange={event => onChange(event.target.value)}>
      <option value="" disabled>选择办公地点</option>
      {offices.map(office => <option key={office.id} value={office.id} disabled={!office.routable}>{office.label} · {office.detail}</option>)}
    </select>
  </label>;
}

function createId(prefix: string): string {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return `${prefix}-${globalThis.crypto.randomUUID().slice(0, 8)}`;
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

/**
 * Spatial decision panel for Commute lens (anchors, modes, isochrones, route breakdown)
 * and Housing lens (multi-target sweet spots, rental clipper, checklist, and net-pay economics).
 */
export function AtlasCommuteHousingPanel({
  lens,
  onChangeLens,
  anchors,
  activeAnchor,
  onUpsertAnchor,
  onDeleteAnchor,
  onSelectAnchor,
  mode,
  onChangeMode,
  departureSlot,
  onChangeDepartureSlot,
  maxCommuteMinutes,
  onChangeMaxCommuteMinutes,
  showIsochrones,
  onToggleIsochrones,
  sortByCommute,
  onToggleSortByCommute,
  activeRouteJobTitle,
  activeRoute,
  destination,
  amapConfigured,
  mappableJobs,
  selectedSweetSpotJobIds,
  onChangeSweetSpotJobIds,
  includePartnerInSweetSpot,
  onTogglePartnerInSweetSpot,
  sweetSpots,
  selectedSweetSpotId,
  onSelectSweetSpot,
  housingCandidates,
  selectedHousingId,
  onSelectHousingCandidate,
  onUpsertHousingCandidate,
  onDeleteHousingCandidate,
  pickingMode,
  onRequestMapPick,
  lastMapPickedCoord,
  hideLensSwitcher = false,
  scopedL2Quotes,
  fetchImpl,
}: AtlasCommuteHousingPanelProps) {
  const activeOffice = destination?.offices.find(office => office.id === destination.activeId);
  // ── Anchor drawer state ──
  const [anchorDrawerOpen, setAnchorDrawerOpen] = useState(false);
  const [anchorKind, setAnchorKind] = useState<PersonalAnchorKind>("home");
  const [anchorLabel, setAnchorLabel] = useState("");
  const [anchorCityTab, setAnchorCityTab] = useState<(typeof HUB_CITIES)[number]>("上海");
  const [anchorSearchQuery, setAnchorSearchQuery] = useState("");
  const [anchorSearching, setAnchorSearching] = useState(false);
  const [anchorHits, setAnchorHits] = useState<StreetSearchHit[]>([]);
  const [anchorSearchedEmpty, setAnchorSearchedEmpty] = useState(false);
  const [anchorCoord, setAnchorCoord] = useState<Wgs84Coordinate | null>(null);
  const [anchorPlaceMeta, setAnchorPlaceMeta] = useState<{ city?: string; district?: string; streetAddress?: string }>({});
  const [anchorError, setAnchorError] = useState("");

  // ── Housing sub-tab & clipper form state ──
  const [housingTab, setHousingTab] = useState<"sweet-spot" | "shortlist">(
    housingCandidates.length > 0 ? "shortlist" : "sweet-spot",
  );
  const [housingFormOpen, setHousingFormOpen] = useState(housingCandidates.length === 0);
  const [clipText, setClipText] = useState("");
  const [clipQuotes, setClipQuotes] = useState<string[]>([]);
  const [clipSourceUrl, setClipSourceUrl] = useState("");
  const [communityName, setCommunityName] = useState("");
  const [housingTitle, setHousingTitle] = useState("");
  const [monthlyRent, setMonthlyRent] = useState("");
  const [managementFee, setManagementFee] = useState("0");
  const [utilitiesType, setUtilitiesType] = useState<"civil" | "commercial" | "unknown">("unknown");
  const [layoutText, setLayoutText] = useState("");
  const [leaseType, setLeaseType] = useState<"entire" | "shared" | "apartment">("entire");
  const [housingStatus, setHousingStatus] = useState<HousingCandidateStatus>("shortlisted");
  const [nearestMetroText, setNearestMetroText] = useState("");
  const [areaSqm, setAreaSqm] = useState("");
  const [housingCity, setHousingCity] = useState("");
  const [housingDistrict, setHousingDistrict] = useState("");
  const [housingStreet, setHousingStreet] = useState("");
  const [housingCoord, setHousingCoord] = useState<Wgs84Coordinate | null>(null);
  const [housingCoordSource, setHousingCoordSource] = useState<"search" | "manual" | undefined>(undefined);
  const [housingSearchQuery, setHousingSearchQuery] = useState("");
  const [housingSearching, setHousingSearching] = useState(false);
  const [housingHits, setHousingHits] = useState<StreetSearchHit[]>([]);
  const [housingSearchedEmpty, setHousingSearchedEmpty] = useState(false);
  const [housingFormError, setHousingFormError] = useState("");

  const searchAbortRef = useRef<AbortController | null>(null);
  const lastPickKindRef = useRef<"anchor" | "housing">(lens === "housing" ? "housing" : "anchor");
  const hasSeenPickingModeRef = useRef(Boolean(pickingMode));
  const handledPickSeqRef = useRef<number>(lastMapPickedCoord?.requestSeq ?? 0);
  const activePickIdRef = useRef<string | null>(null);
  const anchorDrawerOpenRef = useRef(anchorDrawerOpen);
  anchorDrawerOpenRef.current = anchorDrawerOpen;
  const housingFormOpenRef = useRef(housingFormOpen);
  housingFormOpenRef.current = housingFormOpen;
  const anchorLabelRef = useRef(anchorLabel);
  anchorLabelRef.current = anchorLabel;
  const communityNameRef = useRef(communityName);
  communityNameRef.current = communityName;

  useEffect(() => {
    if (pickingMode) {
      lastPickKindRef.current = pickingMode.kind;
      hasSeenPickingModeRef.current = true;
    }
  }, [pickingMode]);

  useEffect(() => {
    return () => {
      searchAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (!lastMapPickedCoord) return;
    if (lastMapPickedCoord.requestSeq === handledPickSeqRef.current) return;
    handledPickSeqRef.current = lastMapPickedCoord.requestSeq;
    const coord: Wgs84Coordinate = {
      longitude: lastMapPickedCoord.longitude,
      latitude: lastMapPickedCoord.latitude,
      coordinateSystem: "WGS84",
    };
    const targetKind =
      lastMapPickedCoord.kind ??
      pickingMode?.kind ??
      (hasSeenPickingModeRef.current
        ? lastPickKindRef.current
        : lens === "housing"
          ? "housing"
          : "anchor");

    if (lastMapPickedCoord.isEnrichment) {
      if (!lastMapPickedCoord.pickId || activePickIdRef.current !== lastMapPickedCoord.pickId) {
        return;
      }
      if (targetKind === "housing") {
        if (!housingFormOpenRef.current) return;
        if (lastMapPickedCoord.cityLabel) setHousingCity(lastMapPickedCoord.cityLabel);
        if (lastMapPickedCoord.district) setHousingDistrict(lastMapPickedCoord.district);
        if (lastMapPickedCoord.streetLabel) {
          setHousingStreet(lastMapPickedCoord.streetLabel);
          if (!communityNameRef.current.trim()) setCommunityName(lastMapPickedCoord.streetLabel);
        }
      } else {
        if (!anchorDrawerOpenRef.current) return;
        setAnchorPlaceMeta((prev) => ({
          ...prev,
          ...(lastMapPickedCoord.cityLabel ? { city: lastMapPickedCoord.cityLabel } : {}),
          ...(lastMapPickedCoord.district ? { district: lastMapPickedCoord.district } : {}),
          ...(lastMapPickedCoord.streetLabel ? { streetAddress: lastMapPickedCoord.streetLabel } : {}),
        }));
        if (!anchorLabelRef.current.trim() && lastMapPickedCoord.streetLabel) {
          setAnchorLabel(lastMapPickedCoord.streetLabel);
        }
      }
      return;
    }

    activePickIdRef.current = lastMapPickedCoord.pickId ?? null;
    hasSeenPickingModeRef.current = false;
    if (targetKind === "housing") {
      setHousingTab("shortlist");
      setHousingFormOpen(true);
      setHousingCoord(coord);
      setHousingCoordSource("manual");
      if (lastMapPickedCoord.cityLabel) setHousingCity(lastMapPickedCoord.cityLabel);
      if (lastMapPickedCoord.district) setHousingDistrict(lastMapPickedCoord.district);
      if (lastMapPickedCoord.streetLabel) {
        setHousingStreet(lastMapPickedCoord.streetLabel);
        if (!communityNameRef.current.trim()) setCommunityName(lastMapPickedCoord.streetLabel);
      }
      setHousingFormError("");
    } else {
      setAnchorDrawerOpen(true);
      setAnchorCoord(coord);
      setAnchorPlaceMeta({
        ...(lastMapPickedCoord.cityLabel ? { city: lastMapPickedCoord.cityLabel } : {}),
        ...(lastMapPickedCoord.district ? { district: lastMapPickedCoord.district } : {}),
        ...(lastMapPickedCoord.streetLabel ? { streetAddress: lastMapPickedCoord.streetLabel } : {}),
      });
      if (!anchorLabelRef.current.trim() && lastMapPickedCoord.streetLabel) {
        setAnchorLabel(lastMapPickedCoord.streetLabel);
      }
      setAnchorError("");
    }
  }, [lastMapPickedCoord, pickingMode, lens]);

  const partnerAnchor = useMemo(
    () => anchors.find((item) => item.kind === "partner-work"),
    [anchors],
  );

  const selectedHousing = useMemo(
    () => housingCandidates.find((c) => c.id === selectedHousingId),
    [housingCandidates, selectedHousingId],
  );

  const matrixHousing = useMemo(
    () => selectedHousing ?? housingCandidates[0],
    [selectedHousing, housingCandidates],
  );

  const runLocationSearch = async (query: string, target: "anchor" | "housing", cityHint?: string) => {
    const trimmed = query.trim();
    if (!trimmed) return;
    searchAbortRef.current?.abort();
    const controller = new AbortController();
    searchAbortRef.current = controller;
    if (target === "anchor") {
      setAnchorSearching(true);
      setAnchorSearchedEmpty(false);
      const hits = await requestSearchLocation(trimmed, cityHint, fetchImpl, controller.signal);
      if (!controller.signal.aborted) {
        setAnchorSearching(false);
        setAnchorHits(hits);
        setAnchorSearchedEmpty(hits.length === 0);
      }
    } else {
      setHousingSearching(true);
      setHousingSearchedEmpty(false);
      const hits = await requestSearchLocation(trimmed, cityHint || housingCity || undefined, fetchImpl, controller.signal);
      if (!controller.signal.aborted) {
        setHousingSearching(false);
        setHousingHits(hits);
        setHousingSearchedEmpty(hits.length === 0);
      }
    }
  };

  const applyClipText = (raw: string, sourceUrlVal: string) => {
    setClipText(raw);
    if (!raw.trim()) {
      setClipQuotes([]);
      return;
    }
    const proposal = parseHousingClipText(raw, sourceUrlVal || undefined);
    setClipQuotes(proposal.extractedQuotes);
    if (proposal.communityName && proposal.communityName !== "待确认小区") {
      setCommunityName(proposal.communityName);
    }
    setHousingTitle(proposal.title);
    if (proposal.monthlyRentCny !== undefined) setMonthlyRent(String(proposal.monthlyRentCny));
    setManagementFee(String(proposal.managementFeeCny));
    setUtilitiesType(proposal.utilitiesType);
    setLeaseType(proposal.leaseType);
    setLayoutText(proposal.layoutText ?? "");
    setAreaSqm(proposal.areaSqm !== undefined ? String(proposal.areaSqm) : "");
    setNearestMetroText(proposal.nearestMetroText ?? "");
    setHousingCity(proposal.city ?? "");
    setHousingDistrict(proposal.district ?? "");
    setHousingFormError("");
  };

  const handleSaveAnchor = () => {
    if (!anchorCoord) {
      setAnchorError("请先搜索地名、点选快捷枢纽或使用地图点选确定坐标。");
      return;
    }
    const finalLabel = anchorLabel.trim() || ANCHOR_KIND_META[anchorKind].defaultLabel;
    const candidate: PersonalAnchor = {
      id: createId("anchor"),
      label: finalLabel,
      kind: anchorKind,
      coordinates: anchorCoord,
      ...(anchorPlaceMeta.city ? { city: anchorPlaceMeta.city } : {}),
      ...(anchorPlaceMeta.district ? { district: anchorPlaceMeta.district } : {}),
      ...(anchorPlaceMeta.streetAddress ? { streetAddress: anchorPlaceMeta.streetAddress } : {}),
      updatedAt: new Date().toISOString(),
    };
    const parsed = PersonalAnchorSchema.safeParse(candidate);
    if (!parsed.success) {
      setAnchorError("锚点名称或坐标格式无效。");
      return;
    }
    onUpsertAnchor(parsed.data, true);
    activePickIdRef.current = null;
    if (pickingMode) onRequestMapPick(null);
    setAnchorDrawerOpen(false);
    setAnchorLabel("");
    setAnchorSearchQuery("");
    setAnchorHits([]);
    setAnchorSearchedEmpty(false);
    setAnchorCoord(null);
    setAnchorPlaceMeta({});
    setAnchorError("");
  };

  const handleSaveHousingCandidate = () => {
    const cleanCommunity = communityName.trim();
    const trimmedRent = monthlyRent.trim();
    const rentNum = Number(trimmedRent);
    const feeNum = Number(managementFee || "0");
    if (!cleanCommunity) {
      setHousingFormError("请填写小区名称。");
      return;
    }
    if (!trimmedRent || !Number.isFinite(rentNum) || rentNum < 0) {
      setHousingFormError("请填写有效的月租金额。");
      return;
    }
    const now = new Date().toISOString();
    const leaseLabel = leaseType === "shared" ? "合租" : leaseType === "apartment" ? "品牌公寓" : "整租";
    const builtTitle = housingTitle.trim() || [leaseLabel, cleanCommunity, layoutText.trim()].filter(Boolean).join(" · ");
    const safeUrl = clipSourceUrl.trim() ? safeHref(clipSourceUrl.trim()) : undefined;
    const areaNum = areaSqm.trim() ? Number(areaSqm.trim()) : undefined;

    const rawCandidate: HousingCandidate = {
      id: createId("house"),
      title: builtTitle,
      communityName: cleanCommunity,
      ...(housingCity.trim() ? { city: housingCity.trim() } : {}),
      ...(housingDistrict.trim() ? { district: housingDistrict.trim() } : {}),
      ...(housingStreet.trim() ? { streetAddress: housingStreet.trim() } : {}),
      ...(housingCoord ? { coordinates: housingCoord } : {}),
      ...(housingCoord && housingCoordSource ? { coordinateSource: housingCoordSource } : {}),
      monthlyRentCny: Math.round(rentNum),
      managementFeeCny: Number.isFinite(feeNum) && feeNum >= 0 ? Math.round(feeNum) : 0,
      utilitiesType,
      leaseType,
      ...(areaNum !== undefined && Number.isFinite(areaNum) && areaNum > 0 ? { areaSqm: areaNum } : {}),
      ...(layoutText.trim() ? { layoutText: layoutText.trim() } : {}),
      ...(nearestMetroText.trim() ? { nearestMetroText: nearestMetroText.trim() } : {}),
      ...(safeUrl ? { sourceUrl: safeUrl } : {}),
      ...(clipText.trim() ? { rawClipText: clipText.trim().slice(0, 4000) } : {}),
      status: housingStatus,
      checklist: { ...EMPTY_CHECKLIST },
      createdAt: now,
      updatedAt: now,
    };

    const valid = HousingCandidateSchema.safeParse(rawCandidate);
    if (!valid.success) {
      setHousingFormError("房源字段校验未通过，请检查价格与链接格式。");
      return;
    }
    onUpsertHousingCandidate(valid.data);
    onSelectHousingCandidate(valid.data.id);
    activePickIdRef.current = null;
    if (pickingMode) onRequestMapPick(null);
    setHousingFormOpen(false);
    setClipText("");
    setClipQuotes([]);
    setClipSourceUrl("");
    setCommunityName("");
    setHousingTitle("");
    setMonthlyRent("");
    setManagementFee("0");
    setLayoutText("");
    setAreaSqm("");
    setNearestMetroText("");
    setHousingCoord(null);
    setHousingCoordSource(undefined);
    setHousingHits([]);
    setHousingSearchedEmpty(false);
    setHousingSearchQuery("");
    setHousingFormError("");
  };

  const toggleSweetSpotJob = (jobId: string) => {
    const exists = selectedSweetSpotJobIds.includes(jobId);
    const next = exists
      ? selectedSweetSpotJobIds.filter((id) => id !== jobId)
      : [...selectedSweetSpotJobIds, jobId];
    onChangeSweetSpotJobIds(next);
  };

  const economicsRows = useMemo(() => {
    if (!matrixHousing) return [];
    const jobs = [...mappableJobs, ...(destination?.remoteHousingJobs ?? [])];
    const jobById = new Map(jobs.map((job) => [job.jobId, job]));
    const isLocalJob = (job: typeof jobs[number]): boolean => {
      if (job.workMode === "remote" || !matrixHousing.coordinates || !("coordinates" in job)) return true;
      const km = haversineKm(matrixHousing.coordinates, job.coordinates);
      return km !== undefined && km <= MAX_DAILY_COMMUTE_STRAIGHT_KM;
    };
    const prioritized: typeof jobs[number][] = [];
    const seenJobIds = new Set<string>();
    const addCandidate = (job: typeof jobs[number] | undefined) => {
      if (!job || seenJobIds.has(job.jobId) || prioritized.length >= 5) return;
      seenJobIds.add(job.jobId);
      prioritized.push(job);
    };
    // 1. Prefer local (<=150km or remote) jobs from user's sweet-spot selection
    for (const id of selectedSweetSpotJobIds) {
      const job = jobById.get(id);
      if (job && isLocalJob(job)) addCandidate(job);
    }
    // 2. Fill remaining slots with local jobs in the same metro area
    for (const job of jobs) {
      if (isLocalJob(job)) addCandidate(job);
    }
    // 3. Fallback to non-local jobs only if fewer than 5 local jobs exist
    for (const id of selectedSweetSpotJobIds) {
      addCandidate(jobById.get(id));
    }
    for (const job of jobs) {
      addCandidate(job);
    }

    const useScopedL2 = activeAnchor?.id === `housing-${matrixHousing.id}`
      && matrixHousing.coordinates?.latitude === activeAnchor.coordinates.latitude
      && matrixHousing.coordinates?.longitude === activeAnchor.coordinates.longitude && scopedL2Quotes;
    return prioritized.map((job) => {
      const isRemote = job.workMode === "remote";
      const office = "coordinates" in job && !isRemote ? job : undefined;
      const weeklyOnsiteDays = isRemote ? 0 : job.workMode === "hybrid" ? 3 : 5;
      const straightKm =
        office && matrixHousing.coordinates
          ? haversineKm(matrixHousing.coordinates, office.coordinates)
          : undefined;
      const isCrossCity =
        !isRemote && straightKm !== undefined && straightKm > MAX_DAILY_COMMUTE_STRAIGHT_KM;
      const l2Quote = office && !isCrossCity && useScopedL2 ? scopedL2Quotes.get(office.locationId) : undefined;
      const quote =
        office && !isCrossCity
          ? l2Quote ??
            (matrixHousing.coordinates
              ? estimateCoordinateCommuteL1(matrixHousing.coordinates, office.coordinates, office.locationId, mode, {
                  departureSlot,
                  precision: office.routePrecision,
                })
              : null)
          : null;
      const economics = evaluateWorklifeEconomics({
        annualGrossCny: job.annualGrossCny,
        monthlyRentCny: matrixHousing.monthlyRentCny,
        managementFeeCny: matrixHousing.managementFeeCny,
        utilitiesType: matrixHousing.utilitiesType,
        oneWayCommuteMinutes: quote ? quote.durationMinutes : 0,
        oneWayTransitCostCny: quote ? (quote.transitCostCny ?? 4) : 0,
        weeklyOnsiteDays,
      });
      return {
        job,
        isRemote,
        isCrossCity,
        quote,
        economics,
      };
    });
  }, [matrixHousing, mappableJobs, destination?.remoteHousingJobs, selectedSweetSpotJobIds, activeAnchor, scopedL2Quotes, mode, departureSlot]);

  return (
    <section
      className="atlas-ch-panel"
      data-lens={lens}
      aria-label={lens === "commute" ? "通勤圈与路线决策面板" : "租房黄金圈与房源净值面板"}
    >
      {/* Top Lens Switcher */}
      <div className="atlas-ch-topbar">
        {!hideLensSwitcher && (
          <div className="atlas-ch-segmented" role="group" aria-label="空间决策视角">
            <button
              type="button"
              aria-pressed={false}
              onClick={() => onChangeLens("jobs")}
            >
              <Briefcase size={12} aria-hidden="true" />
              <span>岗位</span>
            </button>
            <button
              type="button"
              aria-pressed={lens === "commute"}
              onClick={() => onChangeLens("commute")}
            >
              <Route size={12} aria-hidden="true" />
              <span>通勤</span>
            </button>
            <button
              type="button"
              aria-pressed={lens === "housing"}
              onClick={() => onChangeLens("housing")}
            >
              <Home size={12} aria-hidden="true" />
              <span>租房</span>
            </button>
          </div>
        )}

        {amapConfigured !== undefined && <span className={`atlas-ch-status-chip${amapConfigured ? " is-live" : ""}`}>
          {amapConfigured ? "高德路线服务可用" : "可用本地估算"}
        </span>}
      </div>

      {pickingMode && (
        <div className="atlas-ch-picking-banner" role="status">
          <span>
            <MapPin size={12} aria-hidden="true" /> 正在地图点选：{pickingMode.label}
          </span>
          <button type="button" onClick={() => onRequestMapPick(null)}>
            取消点选
          </button>
        </div>
      )}

      {/* ════════════ COMMUTE LENS ════════════ */}
      {lens === "commute" && (
        <>
          {/* 1. Anchor Bar */}
          <div className="atlas-ch-section">
            <div className="atlas-ch-section-head">
              <span className="atlas-ch-section-title">
                <MapPin size={12} aria-hidden="true" /> 出发锚点
              </span>
              <button
                type="button"
                className="atlas-ch-add-btn"
                aria-expanded={anchorDrawerOpen}
                onClick={() => {
                  setAnchorDrawerOpen((open) => {
                    const next = !open;
                    if (!next) {
                      activePickIdRef.current = null;
                      if (pickingMode) onRequestMapPick(null);
                    }
                    return next;
                  });
                  setAnchorError("");
                }}
              >
                <Plus size={12} aria-hidden="true" />
                <span>新增锚点</span>
              </button>
            </div>

            <div className="atlas-ch-anchor-bar">
              {anchors.map((anchor) => {
                const isActive = activeAnchor?.id === anchor.id;
                const meta = ANCHOR_KIND_META[anchor.kind];
                return (
                  <div
                    key={anchor.id}
                    className={`atlas-ch-anchor-chip${isActive ? " is-active" : ""}`}
                  >
                    <button
                      type="button"
                      className="atlas-ch-anchor-select"
                      aria-pressed={isActive}
                      onClick={() => onSelectAnchor(anchor.id)}
                      title={anchor.streetAddress ?? anchor.label}
                    >
                      <span aria-hidden="true">{meta.emoji}</span>
                      <span>{anchor.label}</span>
                    </button>
                    <button
                      type="button"
                      className="atlas-ch-anchor-del"
                      aria-label={`删除锚点 ${anchor.label}`}
                      onClick={() => onDeleteAnchor(anchor.id)}
                    >
                      <X size={11} aria-hidden="true" />
                    </button>
                  </div>
                );
              })}
              {anchors.length === 0 && (
                <span className="atlas-ch-empty-hint">尚未设定出发锚点，添加住处或地铁枢纽后自动计算通勤圈。</span>
              )}
            </div>

            {anchorDrawerOpen && (
              <div className="atlas-ch-drawer" aria-label="新增通勤锚点">
                <div className="atlas-ch-pill-row" role="group" aria-label="锚点类型">
                  {(["home", "rental-candidate", "partner-work", "custom"] as const).map((kind) => (
                    <button
                      key={kind}
                      type="button"
                      className="atlas-ch-mini-pill"
                      aria-pressed={anchorKind === kind}
                      onClick={() => setAnchorKind(kind)}
                    >
                      {ANCHOR_KIND_META[kind].emoji} {ANCHOR_KIND_META[kind].defaultLabel}
                    </button>
                  ))}
                </div>

                <input
                  className="atlas-ch-input"
                  value={anchorLabel}
                  onChange={(e) => setAnchorLabel(e.target.value)}
                  placeholder="锚点名称（如：徐汇合租房 / 伴侣张江公司）"
                  aria-label="锚点名称"
                />

                <div className="atlas-ch-search-row">
                  <input
                    className="atlas-ch-input"
                    value={anchorSearchQuery}
                    onChange={(e) => {
                      setAnchorSearchQuery(e.target.value);
                      setAnchorSearchedEmpty(false);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                        e.preventDefault();
                        void runLocationSearch(anchorSearchQuery, "anchor", anchorCityTab);
                      }
                    }}
                    placeholder="搜索街道、小区或地铁站…"
                    aria-label="搜索锚点位置"
                  />
                  <button
                    type="button"
                    disabled={anchorSearching || !anchorSearchQuery.trim()}
                    onClick={() => void runLocationSearch(anchorSearchQuery, "anchor", anchorCityTab)}
                  >
                    <Search size={12} aria-hidden="true" />
                    <span>{anchorSearching ? "搜索中" : "搜索"}</span>
                  </button>
                  <button
                    type="button"
                    aria-pressed={pickingMode?.kind === "anchor"}
                    onClick={() =>
                      onRequestMapPick(
                        pickingMode?.kind === "anchor"
                          ? null
                          : { kind: "anchor", label: anchorLabel.trim() || ANCHOR_KIND_META[anchorKind].defaultLabel },
                      )
                    }
                  >
                    <Navigation size={12} aria-hidden="true" />
                    <span>地图点选</span>
                  </button>
                </div>

                {anchorHits.length > 0 && (
                  <div className="atlas-ch-search-hits" role="listbox" aria-label="位置搜索结果">
                    {anchorHits.map((hit) => (
                      <button
                        key={hit.id}
                        type="button"
                        role="option"
                        aria-selected={false}
                        className="atlas-ch-hit-btn"
                        onClick={() => {
                          setAnchorCoord({
                            latitude: hit.latitude,
                            longitude: hit.longitude,
                            coordinateSystem: "WGS84",
                          });
                          setAnchorPlaceMeta({
                            ...(hit.cityLabel ? { city: hit.cityLabel } : {}),
                            streetAddress: hit.streetLabel,
                          });
                          if (!anchorLabel.trim()) setAnchorLabel(hit.label);
                          setAnchorHits([]);
                          setAnchorSearchedEmpty(false);
                          setAnchorError("");
                        }}
                      >
                        <span>{hit.label}</span>
                        <small>{[hit.cityLabel, hit.streetLabel].filter(Boolean).join(" · ")}</small>
                      </button>
                    ))}
                  </div>
                )}
                {!anchorSearching && anchorSearchedEmpty && anchorHits.length === 0 && (
                  <p className="atlas-ch-empty-hint" role="status">
                    未找到匹配地址，可尝试精简关键词或使用地图点选。
                  </p>
                )}

                <div className="atlas-ch-preset-cities">
                  <div className="atlas-ch-pill-row" role="group" aria-label="热门城市枢纽">
                    {HUB_CITIES.map((city) => (
                      <button
                        key={city}
                        type="button"
                        className="atlas-ch-mini-pill"
                        aria-pressed={anchorCityTab === city}
                        onClick={() => setAnchorCityTab(city)}
                      >
                        {city}枢纽
                      </button>
                    ))}
                  </div>
                  <div className="atlas-ch-pill-row">
                    {HUB_PRESETS.filter((h) => h.city === anchorCityTab).map((hub) => (
                      <button
                        key={hub.id}
                        type="button"
                        className="atlas-ch-mini-pill"
                        onClick={() => {
                          setAnchorCoord({
                            latitude: hub.latitude,
                            longitude: hub.longitude,
                            coordinateSystem: "WGS84",
                          });
                          setAnchorPlaceMeta({
                            city: hub.city,
                            district: hub.district,
                            streetAddress: `${hub.city}${hub.district}${hub.label}`,
                          });
                          if (!anchorLabel.trim()) setAnchorLabel(hub.label);
                          setAnchorError("");
                        }}
                      >
                        {hub.label}
                      </button>
                    ))}
                  </div>
                </div>

                {anchorCoord && (
                  <div className="atlas-ch-metric-line">
                    <span className="atlas-ch-status-chip is-live">
                      已选坐标 {anchorCoord.latitude.toFixed(4)}, {anchorCoord.longitude.toFixed(4)}
                    </span>
                    {anchorPlaceMeta.streetAddress && <span>{anchorPlaceMeta.streetAddress}</span>}
                  </div>
                )}

                {anchorError && (
                  <p className="atlas-ch-empty-hint" role="alert">
                    {anchorError}
                  </p>
                )}

                <div className="atlas-ch-drawer-row">
                  <button type="button" className="atlas-ch-primary-btn" onClick={handleSaveAnchor}>
                    <Check size={12} aria-hidden="true" />
                    <span>保存锚点</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      activePickIdRef.current = null;
                      if (pickingMode) onRequestMapPick(null);
                      setAnchorDrawerOpen(false);
                    }}
                  >
                    取消
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* 2. Mode, Departure Slot, Max Minutes & Isochrone Strip */}
          <div className="atlas-ch-controls-grid">
            <div className="atlas-ch-control-row">
              <div className="atlas-ch-segmented" role="group" aria-label="通勤方式">
                {MODE_OPTIONS.map((item) => {
                  const ModeIcon = item.Icon;
                  return (
                    <button
                      key={item.value}
                      type="button"
                      aria-pressed={mode === item.value}
                      onClick={() => onChangeMode(item.value)}
                    >
                      <ModeIcon size={12} aria-hidden="true" />
                      <span>{item.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="atlas-ch-control-row">
              <div className="atlas-ch-segmented" role="group" aria-label="出发时段">
                {SLOT_OPTIONS.map((slot) => (
                  <button
                    key={slot.value}
                    type="button"
                    aria-pressed={departureSlot === slot.value}
                    onClick={() => onChangeDepartureSlot(slot.value)}
                  >
                    {slot.label}
                  </button>
                ))}
              </div>

              <div className="atlas-ch-pill-row" role="group" aria-label="最大通勤时长">
                {MAX_MINUTES_OPTIONS.map((opt) => (
                  <button
                    key={opt.label}
                    type="button"
                    className="atlas-ch-mini-pill"
                    aria-pressed={maxCommuteMinutes === opt.value}
                    onClick={() => onChangeMaxCommuteMinutes(opt.value)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="atlas-ch-control-row">
              <button
                type="button"
                className="atlas-ch-mini-pill"
                aria-pressed={sortByCommute}
                onClick={onToggleSortByCommute}
              >
                <ArrowUpDown size={11} aria-hidden="true" />
                <span>按通勤排序</span>
              </button>

              <button
                type="button"
                className="atlas-ch-mini-pill"
                aria-pressed={showIsochrones}
                onClick={() => onToggleIsochrones(!showIsochrones)}
              >
                <Layers size={11} aria-hidden="true" />
                <span>等时圈</span>
              </button>

              {showIsochrones && (
                <div className="atlas-ch-iso-legend" aria-label="等时圈图例">
                  {ISOCHRONE_LEGEND.map((band) => (
                    <span key={band.minutes} className="atlas-ch-iso-dot">
                      <i style={{ backgroundColor: band.color }} />
                      <span>{band.minutes}</span>
                    </span>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* 3. Active Job Route Breakdown */}
          {destination?.jobId && destination.offices.length > 1 && (
            <OfficePicker label="通勤终点" offices={destination.offices} activeId={destination.activeId}
              onChange={id => destination.select(destination.jobId!, id)} />
          )}
          {activeRoute ? (
            <article className="atlas-ch-route-card" aria-label="当前岗位通勤路线拆解">
              <div className="atlas-ch-route-head">
                <strong title={activeRouteJobTitle ?? "选中岗位"}>{activeRouteJobTitle ?? "选中岗位通勤路线"}</strong>
                <span className={`atlas-ch-status-chip${activeRoute.provider === "amap" ? " is-live" : ""}`}>
                  {providerLabel(activeRoute)}
                </span>
              </div>

              {activeOffice && <p className="atlas-ch-route-endpoints">
                {activeAnchor?.label} → {activeOffice.label}
                <small>{activeOffice.detail}</small>
              </p>}
              <div className="atlas-ch-route-metrics">
                <span className="atlas-ch-route-duration">{Math.round(activeRoute.durationMinutes)} 分钟</span>
                <span>{formatDistanceMeters(activeRoute.distanceMeters)}</span>
                {activeRoute.mode === "transit" && activeRoute.provider !== "offline-circuity" && activeRoute.transfersCount !== undefined && (
                  <span>{activeRoute.provider === "offline-metro" ? "预计" : ""}{activeRoute.transfersCount === 0 ? "直达" : `${activeRoute.transfersCount} 次换乘`}</span>
                )}
                {activeRoute.provider === "amap" && activeRoute.transitCostCny !== undefined && activeRoute.transitCostCny > 0 && (
                  <span>¥{activeRoute.transitCostCny}</span>
                )}
                {activeRoute.walkingMeters !== undefined && activeRoute.walkingMeters > 0 && (
                  <span>步行 {formatDistanceMeters(activeRoute.walkingMeters)}</span>
                )}
              </div>

              {activeRoute.legs.length > 0 && (
                <div className="atlas-ch-legs">
                  {activeRoute.legs.map((leg, idx) => (
                    <span key={`${leg.kind}-${idx}-${leg.label}`} style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                      {idx > 0 && <span className="atlas-ch-leg-sep" aria-hidden="true">→</span>}
                      <span className="atlas-ch-leg-pill">
                        <span aria-hidden="true">{legEmoji(leg.kind)}</span>
                        {leg.lineColor && <i className="atlas-ch-leg-color" style={{ backgroundColor: leg.lineColor }} />}
                        <span>{leg.label}</span>
                        <strong>{Math.round(leg.durationMinutes)}m</strong>
                        {leg.stopsCount ? <small>{leg.stopsCount}站</small> : <small>{formatDistanceMeters(leg.distanceMeters)}</small>}
                      </span>
                    </span>
                  ))}
                </div>
              )}
            </article>
          ) : (
            <div className="atlas-ch-empty-hint" role="status">
              {activeOffice && <p className="atlas-ch-route-endpoints">{activeOffice.label}<small>{activeOffice.detail}</small></p>}
              {destination?.emptyReason ?? "选择有办公坐标的岗位以查看通勤路线。"}
            </div>
          )}
        </>
      )}

      {/* ════════════ HOUSING LENS ════════════ */}
      {lens === "housing" && (
        <>
          <div className="atlas-ch-subtabs">
            <div className="atlas-ch-segmented" role="tablist" aria-label="租房决策视图">
              <button
                type="button"
                id="atlas-ch-tab-sweet-spot"
                role="tab"
                aria-selected={housingTab === "sweet-spot"}
                aria-controls="atlas-ch-panel-sweet-spot"
                onClick={() => {
                  if (pickingMode) onRequestMapPick(null);
                  setHousingTab("sweet-spot");
                }}
              >
                <Target size={12} aria-hidden="true" />
                <span>🎯 黄金居住圈</span>
              </button>
              <button
                type="button"
                id="atlas-ch-tab-shortlist"
                role="tab"
                aria-selected={housingTab === "shortlist"}
                aria-controls="atlas-ch-panel-shortlist"
                onClick={() => setHousingTab("shortlist")}
              >
                <KeyRound size={12} aria-hidden="true" />
                <span>🏠 候选房源本 ({housingCandidates.length})</span>
              </button>
            </div>
          </div>

          {destination?.housingOffices?.map(group => (
            <OfficePicker key={group.jobId} label={`${group.title} · 工作地点`}
              offices={group.offices} activeId={group.activeId} onChange={id => destination.select(group.jobId, id)} />
          ))}

          {/* ── Sub-tab 1: Sweet Spot ── */}
          {housingTab === "sweet-spot" && (
            <div
              id="atlas-ch-panel-sweet-spot"
              role="tabpanel"
              aria-labelledby="atlas-ch-tab-sweet-spot"
              className="atlas-ch-section"
            >
              <div className="atlas-ch-section-head">
                <span className="atlas-ch-section-title">
                  <Sparkles size={12} aria-hidden="true" /> 目标工作地点（{selectedSweetSpotJobIds.length}/{mappableJobs.length}）
                </span>
                <div className="atlas-ch-pill-row">
                  {mappableJobs.length > 0 && (
                    <button
                      type="button"
                      className="atlas-ch-mini-pill"
                      onClick={() => onChangeSweetSpotJobIds(mappableJobs.slice(0, 3).map((j) => j.jobId))}
                    >
                      全选前 3 岗
                    </button>
                  )}
                  {selectedSweetSpotJobIds.length > 0 && (
                    <button
                      type="button"
                      className="atlas-ch-mini-pill"
                      onClick={() => onChangeSweetSpotJobIds([])}
                    >
                      清空
                    </button>
                  )}
                </div>
              </div>

              {mappableJobs.length > 0 ? (
                <div className="atlas-ch-job-chips">
                  {mappableJobs.map((job) => {
                    const selected = selectedSweetSpotJobIds.includes(job.jobId);
                    return (
                      <button
                        key={job.jobId}
                        type="button"
                        className="atlas-ch-job-chip"
                        aria-pressed={selected}
                        onClick={() => toggleSweetSpotJob(job.jobId)}
                        title={`${job.companyName} · ${job.title}（${job.locationLabel}）`}
                      >
                        <span>
                          {job.companyName} · {job.title}
                        </span>
                      </button>
                    );
                  })}
                </div>
              ) : (
                <p className="atlas-ch-empty-hint">{destination?.housingOffices?.length ? "选择工作地点后可将岗位加入比较。" : "暂无带办公坐标的岗位，请在岗位详情核对工作地点。"}</p>
              )}

              {partnerAnchor && (
                <label className="atlas-ch-checkbox-label">
                  <input
                    type="checkbox"
                    checked={includePartnerInSweetSpot}
                    onChange={(e) => onTogglePartnerInSweetSpot(e.target.checked)}
                  />
                  <span>纳入伴侣工作地锚点（{partnerAnchor.label}）</span>
                </label>
              )}

              <div className="atlas-ch-cards">
                {sweetSpots.map((zone) => {
                  const isSelected = selectedSweetSpotId === zone.id;
                  const shortZoneName = zone.name.split(" · ")[0] ?? zone.name;
                  return (
                    <article
                      key={zone.id}
                      className={`atlas-ch-card${isSelected ? " is-selected" : ""}`}
                    >
                      <div className="atlas-ch-card-head">
                        <button
                          type="button"
                          className="atlas-ch-card-title-btn"
                          onClick={() => onSelectSweetSpot(isSelected ? null : zone)}
                        >
                          <span className="atlas-ch-rank-badge">TOP {zone.rank}</span>
                          <span>{zone.name}</span>
                        </button>
                        <span className={`atlas-ch-status-chip${zone.withinTargetLimit ? " is-live" : ""}`}>
                          {zone.withinTargetLimit ? "达标" : "偏远"}
                        </span>
                      </div>

                      <div className="atlas-ch-metric-line">
                        <span>
                          <strong>最长 {zone.maxCommuteMinutes}m</strong> · 平均 {zone.avgCommuteMinutes}m
                        </span>
                        {(zone.city || zone.district) && (
                          <span>{[zone.city, zone.district].filter(Boolean).join(" ")}</span>
                        )}
                      </div>

                      <div className="atlas-ch-pill-row">
                        {zone.perTarget.map((target) => (
                          <span key={target.targetId} className="atlas-ch-status-chip">
                            {target.label} {target.durationMinutes}m
                            {target.transfersCount !== undefined ? `·${target.transfersCount}换` : ""}
                          </span>
                        ))}
                      </div>

                      <div className="atlas-ch-links-row">
                        {(() => {
                          const sweetAnchorId = `sweetspot-${zone.id}`;
                          const isActiveSweetAnchor = activeAnchor?.id === sweetAnchorId;
                          return (
                            <button
                              type="button"
                              className="atlas-ch-mini-pill"
                              aria-pressed={isActiveSweetAnchor}
                              onClick={() =>
                                onUpsertAnchor(
                                  {
                                    id: sweetAnchorId,
                                    label: `黄金圈·${shortZoneName}`,
                                    kind: "rental-candidate",
                                    coordinates: zone.coordinates,
                                    ...(zone.city ? { city: zone.city } : {}),
                                    ...(zone.district ? { district: zone.district } : {}),
                                    updatedAt: new Date().toISOString(),
                                  },
                                  true,
                                )
                              }
                            >
                              <MapPin size={11} aria-hidden="true" />
                              <span>{isActiveSweetAnchor ? "✓ 当前通勤锚点" : "设为临时通勤锚点"}</span>
                            </button>
                          );
                        })()}

                        {zone.externalSearchLinks.map((link) => {
                          const href = safeHref(link.url);
                          if (!href) return null;
                          return (
                            <a
                              key={link.platform}
                              href={href}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="atlas-ch-ext-link"
                            >
                              <span>{link.label}</span>
                              <ExternalLink size={10} aria-hidden="true" />
                            </a>
                          );
                        })}
                      </div>
                    </article>
                  );
                })}

                {sweetSpots.length === 0 && (
                  <p className="atlas-ch-empty-hint">勾选上方至少 1 个目标岗位后，自动求解多地点均衡居住带。</p>
                )}
              </div>
            </div>
          )}

          {/* ── Sub-tab 2: Housing Shortlist & Economics Matrix ── */}
          {housingTab === "shortlist" && (
            <div
              id="atlas-ch-panel-shortlist"
              role="tabpanel"
              aria-labelledby="atlas-ch-tab-shortlist"
              className="atlas-ch-section"
            >
              <div className="atlas-ch-section-head">
                <span className="atlas-ch-section-title">
                  <ClipboardPaste size={12} aria-hidden="true" /> 剪藏与候选房源
                </span>
                <button
                  type="button"
                  className="atlas-ch-add-btn"
                  aria-expanded={housingFormOpen}
                  onClick={() =>
                    setHousingFormOpen((open) => {
                      const next = !open;
                      if (!next) {
                        activePickIdRef.current = null;
                        if (pickingMode) onRequestMapPick(null);
                      }
                      return next;
                    })
                  }
                >
                  <Plus size={12} aria-hidden="true" />
                  <span>{housingFormOpen ? "收起录入" : "剪藏/录入房源"}</span>
                </button>
              </div>

              {housingFormOpen && (
                <div className="atlas-ch-drawer" aria-label="房源剪藏与录入表单">
                  <label className="atlas-ch-field">
                    <span>粘贴中介文案/链接自动识别</span>
                    <textarea
                      className="atlas-ch-textarea"
                      value={clipText}
                      onChange={(e) => applyClipText(e.target.value, clipSourceUrl)}
                      placeholder="粘贴微信/贝壳/链家/自如/小红书房源文案，自动提取小区、月租、物业费、民水民电、户型、地铁…"
                    />
                  </label>

                  {clipQuotes.length > 0 && (
                    <div className="atlas-ch-quote-chips" aria-label="自动提取片段">
                      <span className="atlas-ch-status-chip">自动提取 · 待核实</span>
                      {clipQuotes.map((quote, idx) => (
                        <span key={`${quote}-${idx}`} className="atlas-ch-quote-chip">
                          {quote}
                        </span>
                      ))}
                    </div>
                  )}

                  <div className="atlas-ch-search-row">
                    <input
                      className="atlas-ch-input"
                      value={housingSearchQuery}
                      onChange={(e) => {
                        setHousingSearchQuery(e.target.value);
                        setHousingSearchedEmpty(false);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                          e.preventDefault();
                          void runLocationSearch(housingSearchQuery, "housing");
                        }
                      }}
                      placeholder="搜索小区地址定位坐标…"
                      aria-label="搜索小区位置"
                    />
                    <button
                      type="button"
                      disabled={housingSearching || !housingSearchQuery.trim()}
                      onClick={() => void runLocationSearch(housingSearchQuery, "housing")}
                    >
                      <Search size={12} aria-hidden="true" />
                      <span>{housingSearching ? "搜索中" : "定位"}</span>
                    </button>
                    <button
                      type="button"
                      aria-pressed={pickingMode?.kind === "housing"}
                      onClick={() =>
                        onRequestMapPick(
                          pickingMode?.kind === "housing"
                            ? null
                            : { kind: "housing", label: communityName.trim() || "候选房源位置" },
                        )
                      }
                    >
                      <Navigation size={12} aria-hidden="true" />
                      <span>地图点选位置</span>
                    </button>
                  </div>

                  {housingHits.length > 0 && (
                    <div className="atlas-ch-search-hits" role="listbox" aria-label="小区定位结果">
                      {housingHits.map((hit) => (
                        <button
                          key={hit.id}
                          type="button"
                          role="option"
                          aria-selected={false}
                          className="atlas-ch-hit-btn"
                          onClick={() => {
                            setHousingCoord({
                              latitude: hit.latitude,
                              longitude: hit.longitude,
                              coordinateSystem: "WGS84",
                            });
                            setHousingCoordSource("search");
                            if (hit.cityLabel) setHousingCity(hit.cityLabel);
                            setHousingStreet(hit.streetLabel);
                            if (!communityName.trim()) setCommunityName(hit.label);
                            setHousingHits([]);
                            setHousingSearchedEmpty(false);
                            setHousingFormError("");
                          }}
                        >
                          <span>{hit.label}</span>
                          <small>{[hit.cityLabel, hit.streetLabel].filter(Boolean).join(" · ")}</small>
                        </button>
                      ))}
                    </div>
                  )}
                  {!housingSearching && housingSearchedEmpty && housingHits.length === 0 && (
                    <p className="atlas-ch-empty-hint" role="status">
                      未找到匹配地址，可尝试精简关键词或使用地图点选。
                    </p>
                  )}

                  {housingCoord && (
                    <div className="atlas-ch-metric-line">
                      <span className="atlas-ch-status-chip is-live">
                        坐标 {housingCoord.latitude.toFixed(4)}, {housingCoord.longitude.toFixed(4)}
                      </span>
                      {housingStreet && <span>{housingStreet}</span>}
                    </div>
                  )}

                  <div className="atlas-ch-form-grid">
                    <label className="atlas-ch-field">
                      <span>小区名</span>
                      <input
                        className="atlas-ch-input"
                        value={communityName}
                        onChange={(e) => setCommunityName(e.target.value)}
                        placeholder="如：田林新村"
                      />
                    </label>
                    <label className="atlas-ch-field">
                      <span>月租(¥)</span>
                      <input
                        className="atlas-ch-input"
                        type="number"
                        min={0}
                        value={monthlyRent}
                        onChange={(e) => setMonthlyRent(e.target.value)}
                        placeholder="4800"
                      />
                    </label>
                    <label className="atlas-ch-field">
                      <span>物业/服务费(¥)</span>
                      <input
                        className="atlas-ch-input"
                        type="number"
                        min={0}
                        value={managementFee}
                        onChange={(e) => setManagementFee(e.target.value)}
                        placeholder="0"
                      />
                    </label>
                    <label className="atlas-ch-field">
                      <span>水电</span>
                      <select
                        className="atlas-ch-select"
                        value={utilitiesType}
                        onChange={(e) => setUtilitiesType(e.target.value as "civil" | "commercial" | "unknown")}
                      >
                        <option value="unknown">待核实</option>
                        <option value="civil">民水民电</option>
                        <option value="commercial">商水商电</option>
                      </select>
                    </label>
                    <label className="atlas-ch-field">
                      <span>户型</span>
                      <input
                        className="atlas-ch-input"
                        value={layoutText}
                        onChange={(e) => setLayoutText(e.target.value)}
                        placeholder="1室1厅"
                      />
                    </label>
                    <label className="atlas-ch-field">
                      <span>状态</span>
                      <select
                        className="atlas-ch-select"
                        value={housingStatus}
                        onChange={(e) => setHousingStatus(e.target.value as HousingCandidateStatus)}
                      >
                        <option value="shortlisted">待看</option>
                        <option value="visited">已看备选</option>
                        <option value="signed">已签约</option>
                        <option value="eliminated">淘汰</option>
                      </select>
                    </label>
                    <label className="atlas-ch-field is-full">
                      <span>房源链接（可选）</span>
                      <input
                        className="atlas-ch-input"
                        value={clipSourceUrl}
                        onChange={(e) => setClipSourceUrl(e.target.value)}
                        placeholder="https://..."
                      />
                    </label>
                  </div>

                  {housingFormError && (
                    <p className="atlas-ch-empty-hint" role="alert">
                      {housingFormError}
                    </p>
                  )}

                  <div className="atlas-ch-drawer-row">
                    <button type="button" className="atlas-ch-primary-btn" onClick={handleSaveHousingCandidate}>
                      <Check size={12} aria-hidden="true" />
                      <span>保存到房源本</span>
                    </button>
                  </div>
                </div>
              )}

              {/* Housing Candidate Cards */}
              <div className="atlas-ch-cards">
                {housingCandidates.map((candidate) => {
                  const isSelected = selectedHousing?.id === candidate.id;
                  const safeSourceHref = candidate.sourceUrl ? safeHref(candidate.sourceUrl) : undefined;
                  return (
                    <article
                      key={candidate.id}
                      className={`atlas-ch-card${isSelected ? " is-selected" : ""}`}
                    >
                      <div className="atlas-ch-card-head">
                        <button
                          type="button"
                          className="atlas-ch-card-title-btn"
                          onClick={() => onSelectHousingCandidate(isSelected ? undefined : candidate.id)}
                        >
                          <span>{candidate.communityName}</span>
                          {candidate.layoutText && <small>{candidate.layoutText}</small>}
                        </button>
                        <div className="atlas-ch-pill-row">
                          <span className="atlas-ch-status-chip">{HOUSING_STATUS_LABELS[candidate.status]}</span>
                          <button
                            type="button"
                            className="atlas-ch-mini-pill"
                            aria-label={`删除房源 ${candidate.communityName}`}
                            onClick={() => onDeleteHousingCandidate(candidate.id)}
                          >
                            <Trash2 size={11} aria-hidden="true" />
                          </button>
                        </div>
                      </div>

                      <div className="atlas-ch-metric-line">
                        <strong>¥{candidate.monthlyRentCny.toLocaleString("zh-CN")}/月</strong>
                        {candidate.managementFeeCny > 0 && <span>+¥{candidate.managementFeeCny} 物业</span>}
                        {candidate.utilitiesType !== "unknown" && (
                          <span>{candidate.utilitiesType === "civil" ? "民水民电" : "商水商电"}</span>
                        )}
                        {candidate.areaSqm !== undefined && <span>{candidate.areaSqm}㎡</span>}
                        {candidate.nearestMetroText && <span>{candidate.nearestMetroText}</span>}
                      </div>

                      {isSelected && (
                        <>
                          {/* 6-Item Viewing Pitfall Checklist */}
                          <div className="atlas-ch-checklist" role="group" aria-label="看房避坑点检">
                            {CHECKLIST_FIELDS.map((item) => {
                              const state = candidate.checklist[item.key];
                              return (
                                <button
                                  key={item.key}
                                  type="button"
                                  className="atlas-ch-check-pill"
                                  data-state={state}
                                  onClick={() =>
                                    onUpsertHousingCandidate({
                                      ...candidate,
                                      checklist: {
                                        ...candidate.checklist,
                                        [item.key]: nextCheckState(state),
                                      },
                                      updatedAt: new Date().toISOString(),
                                    })
                                  }
                                >
                                  <span>{item.label}</span>
                                  <strong>{CHECK_STATE_LABELS[state]}</strong>
                                </button>
                              );
                            })}
                          </div>

                          <div className="atlas-ch-links-row">
                            <select
                              className="atlas-ch-select"
                              style={{ width: "auto", minHeight: 24, padding: "2px 6px", fontSize: 10.5 }}
                              aria-label={`${candidate.communityName} 状态`}
                              value={candidate.status}
                              onChange={(e) =>
                                onUpsertHousingCandidate({
                                  ...candidate,
                                  status: e.target.value as HousingCandidateStatus,
                                  updatedAt: new Date().toISOString(),
                                })
                              }
                            >
                              <option value="shortlisted">待看</option>
                              <option value="visited">已看备选</option>
                              <option value="signed">已签约</option>
                              <option value="eliminated">淘汰</option>
                            </select>

                            {(() => {
                              const housingAnchorId = `housing-${candidate.id}`;
                              const isActiveHousingAnchor = activeAnchor?.id === housingAnchorId;
                              return (
                                <button
                                  type="button"
                                  className="atlas-ch-mini-pill"
                                  aria-pressed={isActiveHousingAnchor}
                                  disabled={!candidate.coordinates}
                                  title={candidate.coordinates ? "以此房源作为通勤参照点" : "请先为该房源定位坐标"}
                                  onClick={() => {
                                    if (!candidate.coordinates) return;
                                    onUpsertAnchor(
                                      {
                                        id: housingAnchorId,
                                        label: candidate.communityName,
                                        kind: "rental-candidate",
                                        coordinates: candidate.coordinates,
                                        ...(candidate.city ? { city: candidate.city } : {}),
                                        ...(candidate.district ? { district: candidate.district } : {}),
                                        ...(candidate.streetAddress ? { streetAddress: candidate.streetAddress } : {}),
                                        updatedAt: new Date().toISOString(),
                                      },
                                      true,
                                    );
                                  }}
                                >
                                  <MapPin size={11} aria-hidden="true" />
                                  <span>{isActiveHousingAnchor ? "✓ 当前通勤锚点" : "设为通勤参照点"}</span>
                                </button>
                              );
                            })()}

                            {safeSourceHref && (
                              <a
                                href={safeSourceHref}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="atlas-ch-ext-link"
                              >
                                <span>原链接</span>
                                <ExternalLink size={10} aria-hidden="true" />
                              </a>
                            )}
                          </div>

                          <AtlasLivingEnvCard
                            title={`${candidate.communityName} · 周边配套与噪声信号`}
                            longitude={candidate.coordinates?.longitude}
                            latitude={candidate.coordinates?.latitude}
                            fetchImpl={fetchImpl}
                          />
                        </>
                      )}
                    </article>
                  );
                })}
              </div>

              {/* Worklife Economics N×M Comparison Matrix */}
              {matrixHousing && economicsRows.length > 0 && (
                <div className="atlas-ch-section" aria-label="房源与岗位净值对比矩阵">
                  <span className="atlas-ch-section-title">
                    {matrixHousing.communityName} × 岗位净值对比
                  </span>
                  <div className="atlas-ch-matrix-wrap">
                    <table className="atlas-ch-matrix">
                      <thead>
                        <tr>
                          <th>岗位</th>
                          <th>通勤</th>
                          <th>月房租杂费</th>
                          <th>扣租月余(估)</th>
                          <th>有效净时薪</th>
                        </tr>
                      </thead>
                      <tbody>
                        {economicsRows.map(({ job, isRemote, isCrossCity, quote, economics }) => (
                          <tr key={job.jobId}>
                            <td className="atlas-ch-matrix-job" title={`${job.companyName} · ${job.title}`}>
                              {job.companyName} · {job.title}
                              {!isRemote && "locationLabel" in job && <small className="atlas-ch-matrix-destination">{job.locationLabel}{job.routePrecision === "street-approx" ? " · 街道级估算" : ""}</small>}
                            </td>
                            <td>
                              {isRemote
                                ? "无需通勤"
                                : isCrossCity
                                  ? "跨城"
                                  : quote
                                    ? `${Math.round(quote.durationMinutes)}m`
                                    : "待标点"}
                            </td>
                            <td>¥{economics.monthlyHousingTotalCny.toLocaleString("zh-CN")}</td>
                            <td>
                              {!isRemote && !quote ? "待核通勤" : economics.monthlyNetDisposableCny !== undefined
                                ? `¥${economics.monthlyNetDisposableCny.toLocaleString("zh-CN")}`
                                : "未披露年薪"}
                            </td>
                            <td>
                              {isCrossCity || (!isRemote && !quote)
                                ? "—"
                                : economics.effectiveHourlyDisposableCny !== undefined
                                  ? `¥${economics.effectiveHourlyDisposableCny}/h`
                                  : "—"}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}
