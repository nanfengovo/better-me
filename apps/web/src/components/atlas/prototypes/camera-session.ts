import { activeMapFocus, validMapFocus, type AtlasMapFocus } from "../map-focus";
import type { AtlasPrototypeProps } from "./types";

/** The viewport owns these commands across renderer changes, including while the next map loads. */
export type AtlasCameraSession = {
  lastJob?: AtlasMapFocus;
  lastCompanyRequestId?: string;
  lastReframeRequest?: number;
  pending?: "job" | "company" | "overview";
  captureView?: () => void;
};

/** Keep the latest intent while the renderer or its data is loading. */
export function observeCameraRequests(session: AtlasCameraSession, props: AtlasPrototypeProps) {
  // A nonzero counter on mount is history. Only changes are commands, even
  // while the renderer is loading or replacing a lost graphics context.
  const overview = "lastReframeRequest" in session && props.reframeRequest !== undefined &&
    session.lastReframeRequest !== props.reframeRequest;
  session.lastReframeRequest = props.reframeRequest;
  const target = activeMapFocus(props.focus, props.selectedJobId);
  const previous = session.lastJob;
  const job = target && (!previous || previous.requestId !== target.requestId || previous.jobId !== target.jobId ||
    previous.locationId !== target.locationId || previous.longitude !== target.longitude ||
    previous.latitude !== target.latitude || previous.zoom !== target.zoom || previous.precision !== target.precision)
    ? target : undefined;
  if (target) session.lastJob = target;
  else if (!previous?.requestId) session.lastJob = undefined;

  const nearby = props.focusNearbyCompany;
  const company = nearby && validMapFocus(nearby) && nearby.requestId !== session.lastCompanyRequestId ? nearby : undefined;
  if (company) session.lastCompanyRequestId = company.requestId;
  if (overview) session.pending = "overview";
  else if (company) session.pending = "company";
  else if (job) session.pending = "job";
  else if ((session.pending === "job" && !target) ||
    (session.pending === "company" && !validMapFocus(nearby))) session.pending = undefined;
}

/** A selected job can remain highlighted long after its camera command completed. */
export function takeCameraRequests(session: AtlasCameraSession, props: AtlasPrototypeProps) {
  observeCameraRequests(session, props);
  const pending = session.pending;
  session.pending = undefined;
  return { overview: pending === "overview", job: pending === "job" ? session.lastJob : undefined,
    company: pending === "company" ? props.focusNearbyCompany : undefined };
}
