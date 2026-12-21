import * as C from "cesium";
import type { MapBucket } from "@better-me/opportunities";
import type { AtlasPrototypeProps } from "../prototypes/types";
import { mappableCities, CITY_DETAIL_ZOOM, citySummary, groupCities, matchesCity } from "../city-distribution";

/** Screen-space references are never terrain picks or office billboards.
 * Only redraw on Cesium frames. Reuse elements, positions and deduplicated counts during drags. */
export function attachCityLayer(host: HTMLElement, scene: C.Scene, getProps: () => AtlasPrototypeProps,
  getZoom: () => number, choose: (cities: MapBucket[]) => void) {
  const layer = document.createElement("div");
  layer.className = "atlas-earth-cities";
  host.append(layer);
  const normal = new C.Cartesian3(), delta = new C.Cartesian3(), screen = new C.Cartesian2();
  let input: readonly MapBucket[] | undefined;
  let cities: MapBucket[] = [];
  const points = new Map<MapBucket, C.Cartesian3>();
  const nodes = new Map<MapBucket, { button: HTMLButtonElement; members: MapBucket[] }>();
  let previousSelection: string | undefined, previousJob: string | undefined;
  const active = new Set<MapBucket>();
  // Terrain and imagery may produce many frames with the same screen-space projection.
  const view = new C.Matrix4(), projection = new C.Matrix4();
  let lastWidth = -1, lastHeight = -1, picking = false;
  function draw() {
    const props = getProps();
    const job = props.highlightedJobId || props.selectedJobId;
    const changed = input !== props.cityReferences;
    if (changed) {
      input = props.cityReferences;
      cities = mappableCities(input);
      points.clear();
      for (const city of cities) points.set(city, C.Cartesian3.fromDegrees(city.longitude, city.latitude));
    }
    const selectionChanged = changed || previousSelection !== props.selectedCityId || previousJob !== job;
    if (selectionChanged) {
      previousJob = job; previousSelection = props.selectedCityId;
      active.clear();
      for (const city of cities) if (matchesCity(city, previousSelection, job)) active.add(city);
    }
    const width = host.clientWidth, height = host.clientHeight;
    const camera = scene.camera;
    const nextPicking = Boolean(props.commuteOverlay?.pickingMode);
    if (!changed && width === lastWidth && height === lastHeight && picking === nextPicking &&
        C.Matrix4.equals(view, camera.viewMatrix) && C.Matrix4.equals(projection, camera.frustum.projectionMatrix)) {
      if (selectionChanged) {
        for (const { button, members } of nodes.values()) {
          button.classList.toggle("is-selected", members.some(member => active.has(member)));
        }
      }
      return;
    }
    lastWidth = width; lastHeight = height; picking = nextPicking;
    C.Matrix4.clone(camera.viewMatrix, view);
    C.Matrix4.clone(camera.frustum.projectionMatrix, projection);
    const enabled = cities.length && !picking && getZoom() < CITY_DETAIL_ZOOM;
    const groups = enabled ? groupCities(cities, city => {
      const point = points.get(city)!;
      const direction = C.Cartesian3.subtract(scene.camera.positionWC, point, delta);
      if (C.Cartesian3.dot(direction, C.Ellipsoid.WGS84.geodeticSurfaceNormal(point, normal)) <= 0) return;
      const pixel = C.SceneTransforms.worldToWindowCoordinates(scene, point, screen);
      if (!pixel || pixel.x < 0 || pixel.x > width || pixel.y < 0 || pixel.y > height) return;
      return pixel;
    }) : [];
    const visible = new Set(groups.map(group => group.cities[0]!));
    for (const [city, node] of nodes) if (!visible.has(city)) {
      if (node.button.matches(":hover,:focus")) props.onPreviewCities?.();
      node.button.remove(); nodes.delete(city);
    }
    for (const { x, y, cities: members } of groups) {
      const city = members[0]!;
      let node = nodes.get(city);
      if (!node) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "atlas-earth-city";
        node = { button, members: [] };
        button.onmouseenter = button.onfocus = () => getProps().onPreviewCities?.(nodes.get(city)?.members);
        button.onmouseleave = button.onblur = () => getProps().onPreviewCities?.();
        button.onclick = () => {
          const current = nodes.get(city);
          if (current && input === getProps().cityReferences) choose(current.members);
        };
        nodes.set(city, node);
        layer.append(button);
      }
      const { button } = node;
      if (node.members.length !== members.length || members.some((member, i) => node!.members[i] !== member)) {
        node.members = members;
        const summary = citySummary(members);
        button.textContent = String(summary.count);
        button.dataset.caption = summary.label;
        button.dataset.group = String(members.length > 1);
        button.style.setProperty("--city-size", 2 * summary.radius + "px");
        button.setAttribute("aria-label", summary.label + " · " + summary.count + " 个岗位，城市参考");
      }
      button.classList.toggle("is-selected", members.some(member => active.has(member)));
      button.style.transform = "translate3d(" + Math.round(x) + "px," + Math.round(y) + "px,0) translate(-50%,-50%)";
    }
  }
  const remove = scene.postRender.addEventListener(draw);
  return () => { getProps().onPreviewCities?.(); remove(); nodes.clear(); layer.remove(); };
}
