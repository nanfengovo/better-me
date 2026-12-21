import type { JobLocation, Wgs84Coordinate } from "@better-me/opportunities";

export function usableCommuteOfficeLocation(location: JobLocation): location is JobLocation & { coordinates: Wgs84Coordinate } {
  if (location.kind !== "office" || location.verification === "conflicting" || location.coordinates?.coordinateSystem !== "WGS84") return false;
  const { latitude, longitude } = location.coordinates;
  return Number.isFinite(latitude) && Number.isFinite(longitude) && Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180 &&
    (!!location.officeResolution || ["address", "street", "manual"].includes(location.precision));
}

export type CommuteOffice = { id: string; label: string; detail: string; routable: boolean };
export type HousingOfficeGroup = { jobId: string; title: string; offices: CommuteOffice[]; activeId?: string };
export type RemoteHousingJob = {
  jobId: string; title: string; companyName: string; annualGrossCny?: number; workMode: "remote";
};
export type CommuteDestination = {
  jobId?: string;
  offices: readonly CommuteOffice[];
  activeId?: string;
  emptyReason?: string;
  housingOffices?: readonly HousingOfficeGroup[];
  remoteHousingJobs?: readonly RemoteHousingJob[];
  select: (jobId: string, locationId: string) => void;
};

export function describeCommuteOffice(location: JobLocation): CommuteOffice {
  const label = location.officeResolution?.formattedAddress ?? location.streetAddress ?? location.raw;
  const routable = usableCommuteOfficeLocation(location);
  const detail = location.verification === "conflicting" ? "地址存在冲突" : !routable
    ? location.precision === "city" ? "仅城市参考" : "办公坐标待核对"
    : location.officeResolution ? "本机确认的办公点" : location.precision === "street" ? "街道级估算"
      : location.precision === "manual" ? "手动标点" : "地址级坐标";
  return { id: location.id, label, detail, routable };
}
