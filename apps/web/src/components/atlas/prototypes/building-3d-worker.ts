import type { DistrictHeights } from "./buildings3d/district-heights";
import {
  approachBuildings,
  selectSupplementedDistrict,
  type SupplementBounds,
  type TiledBuildingFeature,
} from "./buildings3d/approach-buildings";
import type { StreetTile } from "./buildings3d/street-tiles";
import type { ArchitecturalChunkData, BuildingFeatureInput } from "./buildings3d/mercator-camera-math";
import { buildArchitecturalChunk } from "./buildings3d/architectural-chunk-builder";
import { loadVisibleModels } from "./buildings3d/landmark-mesh";
import { plantCanopies, type GreeneryInput } from "./buildings3d/urban-greenery";

import type { StreetProp } from "./buildings3d/street-planting";
import { streetGrove, type StreetEye } from "./buildings3d/street-grove";
import { triangulateWater, type WaterInput } from "./buildings3d/water-geometry";

export interface Building3DWorkerRequest {
  requestId: number;
  features: TiledBuildingFeature[];
  approach?: StreetTile[];
  supplement?: StreetTile[];
  grid?: DistrictHeights;
  originLng: number;
  originLat: number;
  zoom?: number;
  maxBuildings: number;
  allowDistrict?: boolean;
  viewportBounds?: SupplementBounds;
  verifiedBounds?: SupplementBounds;
  greenery?: GreeneryInput;
  water?: WaterInput;
  street?: StreetProp[];
  streetEye?: StreetEye;
  obstructions?: BuildingFeatureInput[];
}

export interface Building3DWorkerResponse {
  requestId: number;
  chunk?: ArchitecturalChunkData;
  bounds?: SupplementBounds | null;
  towersOnly?: boolean;
  error?: string;
}

const workerScope = self as unknown as {
  onmessage: ((event: MessageEvent<Building3DWorkerRequest>) => void) | null;
  postMessage: (message: Building3DWorkerResponse, transfer?: Transferable[]) => void;
};

let latestRequest = 0;
workerScope.onmessage = async (event: MessageEvent<Building3DWorkerRequest>) => {
  const { requestId, approach, supplement, originLng, originLat, maxBuildings } = event.data;
  try {
    latestRequest = requestId;
    let features: BuildingFeatureInput[];
    let effectiveLimit = maxBuildings;
    let resolvedBounds: SupplementBounds | null | undefined;
    let resolvedTowersOnly: boolean | undefined;
    let { greenery, obstructions } = event.data;
    const { street, streetEye } = event.data;

    if (approach) {
      features = approachBuildings(approach, originLng, originLat, maxBuildings, event.data.grid);
    } else if (supplement && supplement.length > 0) {
      const selected = selectSupplementedDistrict({
        primary: event.data.features,
        supplement,
        grid: event.data.grid,
        originLng,
        originLat,
        zoom: event.data.zoom ?? 16,
        maxBuildings,
        allowDistrict: Boolean(event.data.allowDistrict),
        viewportBounds: event.data.viewportBounds,
        verifiedBounds: event.data.verifiedBounds,
        needObstructions: Boolean(greenery),
      });
      features = selected.features;
      effectiveLimit = selected.meshLimit;
      resolvedBounds = selected.bounds;
      resolvedTowersOnly = selected.towersOnly;
      if (selected.obstructions) {
        obstructions = selected.obstructions;
        if (!obstructions.length) greenery = undefined;
      }
    } else {
      features = event.data.features;
    }

    const trees = greenery ? plantCanopies(greenery, obstructions ?? features) : [];
    const models = await loadVisibleModels(features, trees.length > 0, street);
    if (latestRequest !== requestId) return;
    const grove = streetEye && street && trees.length ? streetGrove(streetEye, trees, street, models) : undefined;
    const chunk = buildArchitecturalChunk(features, originLng, originLat, effectiveLimit, models, grove?.distant ?? trees,
      grove && street ? [...street, ...grove.detail] : street, streetEye ? "street" : "map");
    if (grove?.contacts.length) chunk.groveContacts = grove.contacts;
    const transfer: Transferable[] = [
      chunk.solidVertices.buffer,
      chunk.shadowVertices.buffer,
      chunk.aoVertices.buffer,
    ];
    if (event.data.water) {
      const vertices = triangulateWater(event.data.water, chunk.originX, chunk.originY, chunk.mercPerMeter);
      if (vertices.length) { chunk.waterVertices = vertices; transfer.push(vertices.buffer); }
    }
    workerScope.postMessage({
      requestId,
      chunk,
      ...(resolvedBounds !== undefined ? { bounds: resolvedBounds } : {}),
      ...(resolvedTowersOnly !== undefined ? { towersOnly: resolvedTowersOnly } : {}),
    }, transfer);
  } catch (err) {
    workerScope.postMessage({
      requestId,
      error: err instanceof Error ? err.message : "Failed to build architectural chunk",
    });
  }
};
