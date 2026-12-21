import type { DistrictHeights } from "./buildings3d/district-heights";
import { approachBuildings } from "./buildings3d/approach-buildings";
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
  features: BuildingFeatureInput[];
  approach?: StreetTile[];
  grid?: DistrictHeights;
  originLng: number;
  originLat: number;
  maxBuildings: number;
  greenery?: GreeneryInput;
  water?: WaterInput;
  street?: StreetProp[];
  streetEye?: StreetEye;
  obstructions?: BuildingFeatureInput[];
}

export interface Building3DWorkerResponse {
  requestId: number;
  chunk?: ArchitecturalChunkData;
  error?: string;
}

const workerScope = self as unknown as {
  onmessage: ((event: MessageEvent<Building3DWorkerRequest>) => void) | null;
  postMessage: (message: Building3DWorkerResponse, transfer?: Transferable[]) => void;
};

let latestRequest = 0;
workerScope.onmessage = async (event: MessageEvent<Building3DWorkerRequest>) => {
  const { requestId, approach, originLng, originLat, maxBuildings } = event.data;
  try {
    latestRequest = requestId;
    const features = approach ? approachBuildings(approach, originLng, originLat, maxBuildings, event.data.grid) : event.data.features;
    const { greenery, obstructions, street, streetEye } = event.data;
    const trees = greenery ? plantCanopies(greenery, obstructions ?? features) : [];
    const models = await loadVisibleModels(features, trees.length > 0, street);
    if (latestRequest !== requestId) return;
    const grove = streetEye && street && trees.length ? streetGrove(streetEye, trees, street, models) : undefined;
    const chunk = buildArchitecturalChunk(features, originLng, originLat, maxBuildings, models, grove?.distant ?? trees,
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
    workerScope.postMessage({ requestId, chunk }, transfer);
  } catch (err) {
    workerScope.postMessage({
      requestId,
      error: err instanceof Error ? err.message : "Failed to build architectural chunk",
    });
  }
};
