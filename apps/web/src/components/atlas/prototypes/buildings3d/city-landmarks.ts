/**
 * Map anchors and part IDs checked on the OpenFreeMap OpenMapTiles building layer
 * (© OpenStreetMap contributors, ODbL, revision 20261214_190122_pt).
 * Each anchor is the tower axis, not the POI, gate or an office address.
 * Only a matching *component* of a known source feature may be replaced.
 */
function site(name: string, longitude: number, latitude: number, size: [number, number],
  height: number, parts: number[]) {
  return { name, longitude, latitude, size, height, parts };
}

export const LANDMARKS = [
  site("PingAn", 114.050355, 22.536640, [88, 88], 599.1,
    [5358605132, 14724660562, 14724660550, 14724660430, 14724660450, 14724660580, 14724660770, 14724660962]),
  site("KK100", 114.101582, 22.545733, [65, 53], 441.8, [7811665722]),
  site("SpringBamboo", 113.941610, 22.517785, [80, 80], 391.5,
    [5292724732, 12703100290, 12703100280, 12703101002]),
  site("CivicCenter", 114.054523, 22.546318, [512, 183], 90,
    [108379750, 85312083, 108379760, 108379773, 108379783, 2388255880, 7815369650, 7815369702,
      7815369692, 7815369760, 7815369770, 7815369830, 7835841600, 7835841610, 7835841590, 7835841650,
      7835841682, 6169885992, 6169886012]),
  site("ShanghaiTower", 121.501271, 31.235554, [119, 116], 632,
    [1657921232, 3760235542, 218242543, 15734124152, 15734124142, 15734382732, 15734124132,
      15734376712, 15734124122, 15734324652, 15734124112, 218243493, 15734238240, 15734238252,
      15734250092, 15734238262]),
  site("WorldFinancialCenter", 121.503041, 31.236578, [90, 90], 491.9,
    [106911002, 2799428960, 2799428930, 2799428922]),
  site("JinMao", 121.501406, 31.237251, [96, 96], 420.5, [3760759612, 1883774862, 3760163102, 3760163122]),
  site("OrientalPearl", 121.495261, 31.241891, [126, 126], 468,
    [129809230, 5209901940, 5241958330, 5241958340, 5241958350, 5241958360, 5241958370,
      5241958380, 5241958390, 5241958400, 5241958410, 5241958420, 5241958792, 5241958802,
      5241958812, 5241958822, 5241958832, 5241958842, 5241958852, 5241958882, 5241958932,
      5241958962, 5241958992, 5241959032, 5241959072, 5241959112, 5241959142, 5242706412,
      5242706422, 5242706432, 5242706442, 5242706452, 5256172182, 5256172192, 5256172202]),
  site("EmpireState", -73.985673, 40.748422, [150, 130], 443.2,
    [346338542, 108720540, 1374251312, 1374251332, 1374251282, 1374251272, 1374251292,
      1374251252, 1374251442, 1374251422, 2659326182, 1374251452]),
];
export type CityLandmark = (typeof LANDMARKS)[number];
const byPart = new Map(LANDMARKS.flatMap(asset => asset.parts.map(id => [id, asset] as const)));

export function landmarkForPolygon(id: string | number | undefined, ring: readonly number[][] | undefined) {
  const asset = byPart.get(Number(id));
  if (!asset || !ring || ring.length < 3) return;
  const lngRadius = (asset.size[0] / 2 + 4) / (111319 * Math.cos(asset.latitude * Math.PI / 180));
  const latRadius = (asset.size[1] / 2 + 4) / 111319;
  if (ring.every(([x, y]) => Math.abs(x! - asset.longitude) <= lngRadius && Math.abs(y! - asset.latitude) <= latRadius)) return asset;
}

/** Keep all pieces of a named landmark on the same pass, even if the crown or a strut is low. */
export const DISTRICT_HEIGHT = 36;
export const LANDMARK_PARTS = Array.from(byPart.keys());
export function inTowerPass(id: string | number | undefined, top: number) {
  return top >= DISTRICT_HEIGHT || byPart.has(Number(id));
}

export function landmarkMaterialSeed(asset: CityLandmark) {
  return 2 + LANDMARKS.indexOf(asset); // Ordinary facade seeds are in [0,1).
}
