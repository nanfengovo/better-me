import {
  buildArchitecturalChunk,
  type ArchitecturalChunkData,
  type BuildingFeatureInput,
} from "./building-3d-scene";

export interface Building3DWorkerRequest {
  requestId: number;
  features: BuildingFeatureInput[];
  originLng: number;
  originLat: number;
  maxBuildings: number;
}

export interface Building3DWorkerResponse {
  requestId: number;
  chunk: ArchitecturalChunkData;
}

const workerScope = self as unknown as {
  onmessage: ((event: MessageEvent<Building3DWorkerRequest>) => void) | null;
  postMessage: (message: Building3DWorkerResponse, transfer: Transferable[]) => void;
};

workerScope.onmessage = (event: MessageEvent<Building3DWorkerRequest>) => {
  const { requestId, features, originLng, originLat, maxBuildings } = event.data;
  const chunk = buildArchitecturalChunk(features, originLng, originLat, maxBuildings);
  const transfer: Transferable[] = [
    chunk.solidVertices.buffer,
    chunk.shadowVertices.buffer,
    chunk.aoVertices.buffer,
  ];
  workerScope.postMessage({ requestId, chunk }, transfer);
};
