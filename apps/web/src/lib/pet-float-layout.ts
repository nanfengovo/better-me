export const PET_FLOAT_MIN_ZOOM = 0.6;
export const PET_FLOAT_MAX_ZOOM = 2;
export const PET_FLOAT_DEFAULT = { x: 1, y: 1, zoom: 1 } as const;

export interface PetPlacement { x: number; y: number; zoom: number }
export interface Viewport { left: number; top: number; width: number; height: number; telemetry?: boolean }
export interface Point { x: number; y: number }
export interface Size { width: number; height: number }

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);
export const clampPetZoom = (value: number) => clamp(value, PET_FLOAT_MIN_ZOOM, PET_FLOAT_MAX_ZOOM);

export function readPetPlacement(raw: string | null): PetPlacement {
  try {
    const value = JSON.parse(raw ?? "null");
    if (value && [value.x, value.y, value.zoom].every(Number.isFinite)) {
      return { x: clamp(value.x, 0, 1), y: clamp(value.y, 0, 1), zoom: clampPetZoom(value.zoom) };
    }
  } catch { /* Corrupt preferences fall back to the initial corner. */ }
  return { ...PET_FLOAT_DEFAULT };
}

export function projectPet(placement: PetPlacement, viewport: Viewport) {
  const edge = Math.min(16, viewport.width * 0.04);
  const ceiling = Math.min(54, viewport.height * 0.12);
  const floor = Math.min(34, viewport.height * 0.08);
  const availableWidth = viewport.width - 2 * edge;
  const availableHeight = viewport.height - ceiling - floor;
  const baseHeight = viewport.width <= 640 ? clamp(viewport.height * 0.23, 132, 174) : clamp(viewport.height * 0.28, 166, 224);
  const chromeHeight = viewport.telemetry ? 62 : 0;
  const height = Math.min(baseHeight * placement.zoom + chromeHeight, availableHeight, availableWidth / 0.65);
  const width = height * 0.65;
  const left = viewport.left + edge;
  const top = viewport.top + ceiling;
  const travelX = Math.max(0, availableWidth - width);
  const travelY = Math.max(0, availableHeight - height);
  return { x: left + placement.x * travelX, y: top + placement.y * travelY, width, height, left, top, travelX, travelY };
}

export function placePet(placement: PetPlacement, viewport: Viewport, point: Point): PetPlacement {
  const { left, top, travelX, travelY } = projectPet(placement, viewport);
  return {
    zoom: placement.zoom,
    x: travelX ? clamp((point.x - left) / travelX, 0, 1) : placement.x,
    y: travelY ? clamp((point.y - top) / travelY, 0, 1) : placement.y,
  };
}

export function scalePet(placement: PetPlacement, viewport: Viewport, zoom: number, anchor: Point): PetPlacement {
  const old = projectPet(placement, viewport);
  const next = { ...placement, zoom: clampPetZoom(zoom) };
  const rect = projectPet(next, viewport);
  const ratio = old.height ? rect.height / old.height : 1;
  return placePet(next, viewport, {
    x: anchor.x - (anchor.x - old.x) * ratio,
    y: anchor.y - (anchor.y - old.y) * ratio,
  });
}

export function petPanelOffset(rect: Point & Size, panel: Size, viewport: Viewport): Point {
  const margin = 10;
  const left = viewport.left + margin, top = viewport.top + margin;
  const right = viewport.left + viewport.width - margin, bottom = viewport.top + viewport.height - margin;
  const preferLeft = rect.x + rect.width / 2 >= viewport.left + viewport.width / 2;
  const beside = preferLeft ? rect.x - margin - panel.width : rect.x + rect.width + margin;
  const fitsBeside = beside >= left && beside + panel.width <= right;
  const preferredY = fitsBeside ? rect.y + rect.height - panel.height : rect.y - panel.height - margin;
  const y = !fitsBeside && preferredY < top && rect.y + rect.height + margin + panel.height <= bottom
    ? rect.y + rect.height + margin : preferredY;
  return {
    x: clamp(beside, left, Math.max(left, right - panel.width)) - rect.x,
    y: clamp(y, top, Math.max(top, bottom - panel.height)) - rect.y,
  };
}
