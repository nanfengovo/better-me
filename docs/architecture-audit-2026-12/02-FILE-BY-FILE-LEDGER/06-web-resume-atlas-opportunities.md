# 06 — Web Domain Ledger: Resume Studio, 119-Template Adapter, Opportunities & 3D Job Atlas

> **Auditor**: `audit-web-domain` (`Gemini 4 Carbon High`)
> **Evaluation North Star**: Open-source-ready General Desktop Agent OS (clean vertical domain plugin/module isolation, zero hardcoded personal/geographic/Chinese-only single-user biases, strict `ownerId`/tenant isolation, WebGL/Cesium lifecycle & GPU memory safety, 119-template bundle-splitting & license compliance, deterministic `FactBase` ↔ IndexedDB ↔ SQLite state synchronization).
> **Assigned Shard**: `shards["audit-web-domain"]` (`435` files, `125,932` lines) + architectural/license/bundle-splitting audit of `apps/web/src/components/templates/` & `templates/` (`115` ported template files, `119` total templates).

---

## Batch 1 阶段总结：`components/atlas/prototypes/*`（WebGL / MapLibre / Three.js 空间渲染层与 3D 建筑场景）

### 1. 模块设计意图 vs 工程现实（架构倒置问题）
- **目录命名与职责严重倒置（Prototype-in-Production Inversion）**：`apps/web/src/components/atlas/prototypes/` 名义上是“渲染原型对比目录”，但实际上 **`MapLibrePrototype.tsx`（3,864 行）已成为生产环境唯一的连续 2D/2.5D/Globe 街道地图主引擎**（被 `AtlasMapViewport.tsx:9` 动态加载），而同目录下的 `basemaps.ts`、`types.ts`、`map-performance.ts`、`user-location.ts`、`commute-housing-layers.ts` 更被上层生产模块（`AtlasWorkspace.tsx`、`cesium-runtime.ts`、`AtlasCommuteHousingPanel.tsx`、`AtlasSettingsModalBody.tsx`、`client.ts`）反向依赖。相反，真正属于早期对比原型的 `ThreePrototype.tsx`、`three-geometry.ts`、`three-markers.ts` 在全仓生产与测试中 **零外部调用**，白白滞留 `three` 重型依赖与死代码。
- **契约膨胀（Interface Bloat）**：`types.ts:34-120` 的 `AtlasPrototypeProps` 从纯粹的 `MapBucket[]` 空间渲染契约膨胀为 87 行的大泥球 Props，混入了通勤等时圈（`commuteOverlay`）、租房候选点（`housingCandidates`）、买房/租房甜点区（`sweetSpots`）、周边企业雷达（`nearbyCompanies`）、行政区划高亮（`adminBoundary`）与街道逆地理编码交互，导致任何地图业务子功能的增删都必须侵入核心渲染组件。

### 2. WebGL / Worker 生命周期与内存泄漏隐患
- **模块顶层无条件预热 Web Worker 泄漏（`MapLibrePrototype.tsx:48-53`）**：模块加载时顶层直接执行 `setWorkerUrl`、`setWorkerCount` 与 `if (typeof window !== "undefined") prewarm?.()`，一旦 chunk 被导入即常驻派生 2–4 个 MapLibre Web Worker 线程，全仓从未调用 `clearPrewarmedResources()` 释放后台线程与内存。
- **WebGL Context Lost 恢复后自定义 3D 建筑与阴影永久静默失效（`building-3d-scene.ts:1635, 1754-1764, 1866-1879` + `MapLibrePrototype.tsx:2406`）**：当发生 GPU 上下文丢失并触发 `webglcontextrestored` 时，`MapLibrePrototype.tsx:2406` 仅调用 `ownedMap.triggerRepaint()`，但 `createBuilding3DController` 闭包内的 `programsReady`（`building-3d-scene.ts:1635, 1755`）与 `chunkUploaded`（`L1642, 1867`）仍保持 `true`，持有已失效旧 WebGL2 Context 的 `WebGLProgram` / `WebGLVertexArrayObject` / `WebGLBuffer` / `WebGLFramebuffer` 句柄跳过重建，导致上下文恢复后所有自定义 3D 楼宇与地面阴影永久停止渲染并产生 GL `INVALID_OPERATION`。
- **自定义 WebGL2 图层 FBO 绑定与 Viewport 污染（`building-3d-scene.ts:1848-1856, 2178-2226`）**：
  1. `prevFbo` 仅在 `map.getTerrain()` 为真时才调用 `gl.getParameter(gl.FRAMEBUFFER_BINDING)`（该调用在桌面浏览器会触发同步 CPU↔GPU 管线阻塞 Stall），其余情况硬编码回退绑定 `null`（默认屏幕缓冲区），若 MapLibre 处于 Globe 离屏缓冲或后处理 FBO 阶段会劫持渲染目标。
  2. `shadowLayer.prerender` 在恢复 FBO 时硬编码 `gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight)`（`L2226`），当 `terrainActive` 为真且 `prevFbo` 为尺寸不同的地形瓦片离屏纹理时，会直接篡改 MapLibre 地形渲染视口尺寸。
- **异步几何投影更新丢失（`MapLibrePrototype.tsx:3188-3193`）**：`prepareAtlasMapGeometry`（`map-performance.ts:137-148`）通过异步 `crypto.subtle.digest("SHA-256")` 计算 `AtlasMapGeometry`，但 `MapLibrePrototype.tsx:3188-3193` 同步地图数据的 `useEffect` 依赖数组**遗漏了 `props.geometry`**，导致 `buckets` 引用未变而异步 `geometry` 计算完成到达时不会触发 `handle.current?.update(...)`。

### 3. 开源通用 Desktop Agent OS 视角：合规性、硬编码地域偏见与私有 API 脆弱性
- **底图治理绕过与商业遥感图源署名/ToS 风险（`maplibre-styles.ts:31-33` + `MapLibrePrototype.tsx:199-227, 1934-1958`）**：`README.md` 声称所有在线图源均由 `basemaps.json` 治理并经 `basemaps.ts` 校验；实际代码在 `maplibre-styles.ts:31-33` 硬编码了未登记的 Esri World Imagery 卫星图与 AWS/Mapzen Terrarium 高程瓦片，且将 Esri 署名简化为 `"© Esri"`（未附带 Esri World Imagery 要求的完整上游数据提供方归属声明），同时对同一 Terrarium DEM URL 重复注册 `basemap:terrain` 与 `basemap:hillshade-dem` 两个 `raster-dem` 数据源造成双倍瓦片请求与显存占用。
- **强中国地理中心与全中文硬编码偏见**：`AtlasMode`（`types.ts:16`）将世界二分为 `"global" | "domestic"`，其中 `"domestic"` 硬编码绑定 `CHINA_BOUNDS`（`types.ts:132, 159`）；即便在 `"global"` 模式下，初始地球相机仍硬编码对准中国腹地 `[104, 26]` / `[105, 28]` / `(106, 23)`（`MapLibrePrototype.tsx:2208, 2517`、`ThreePrototype.tsx:101-102`），租房图层硬编码人民币符号 `¥.../月`（`commute-housing-layers.ts:404-405`），所有 HUD/无障碍文案均为纯中文硬编码，缺乏国际化与区域可配置性。
- **侵入式篡改 MapLibre 私有内部字段（`MapLibrePrototype.tsx:2221-2297`、`map-performance.ts:67-73`）**：直接读写 `scrollZoom._type`、`_timeout`、`_lastWheelEventTime` 及 `(scaleControl as ScaleControlLike)._onMove`，升级 `maplibre-gl` 次版本极易静默失效。

---

## Batch 1 逐文件台账（14 files, 9,089 lines）

### 1. `apps/web/src/components/atlas/prototypes/MapLibrePrototype.tsx`
- **行数**: `3,864`
- **职责**: 生产级连续 WGS84 空间地图主组件，集成了全球 Globe/国内省域挤出底图、OpenFreeMap 矢量图层动态改写、Esri 卫星与 Terrarium DEM 地形切换、自定义 WebGL2 3D 建筑控制器挂载、岗位聚合点/叠栈菜单、通勤等时圈与租房图层、浏览器/macOS/IP/手动标点混合定位、周边企业雷达卡片与自定义缩放 HUD。
- **真实使用状态**: `ACTIVE`（被 `apps/web/src/components/atlas/AtlasMapViewport.tsx:9` 动态 `import("./prototypes/MapLibrePrototype")` 作为核心生产渲染器加载；被 26 个测试及 `ui-lab/map-alignment.tsx` 引用）。
- **大文件拆分方案（>=600 行具象拆解，目标单文件 <=550 行）**:
  1. `atlas/engine/maplibre/MapLibreCanvasAdapter.tsx`（~480 行）：仅保留 MapLibre 实例生命周期、ResizeObserver、WebGL context 恢复、相机 `fit`/`focus`/`initialView` 与对外 `PrototypeHandle`。
  2. `atlas/engine/maplibre/openmaptiles-style-compiler.ts`（~520 行）：迁出 `bilingualTextField`、`refineBasemapLayer`、`buildOpenMapTilesSupplements`、`ensureWetlandHatchPatterns`、`DARK_BASEMAP_PAINT`（原 `L78-189, L555-1092, L1786-1932`）。
  3. `atlas/engine/maplibre/layer-mode-controller.ts`（~360 行）：迁出 `ensureSatelliteAndTerrain`、`syncTerrainForLayerState`、`syncNative3dExtrusionLayers`、`applyMapLayerMode`（原 `L191-553`）。
  4. `atlas/engine/maplibre/wheel-and-zoom-controller.ts`（~380 行）：迁出滚轮/触控板手势识别、`scrubZoom`、`nudgeZoom`、`flyToZoomPreset` 及底部 `<AtlasZoomHud />` 组件（原 `L1195-1275, L2221-2387, L3275-3377, L3810-3859`）。
  5. `atlas/features/geolocation/useMapUserLocationController.ts` + `<AtlasGeolocateBar />`（~520 行）：迁出定位状态机、逆地理编码防抖、街道搜索与定位提示条 JSX（原 `L1155-1180, L1289-1687, L3378-3426, L3650-3796`）。
  6. `atlas/features/picking/useMapPickingAndHover.ts` + `<AtlasMapOverlays />`（~450 行）：迁出点击/悬停命中排序、重叠地址选择菜单、周边企业选中卡片与办公地址抽屉（原 `L2785-3058, L3430-3649`）。
- **目录与命名评判**: 严重不当。明明是正式生产地图主引擎，却放在 `prototypes/` 下并命名为 `MapLibrePrototype.tsx`，应迁至 `apps/web/src/domains/atlas/engine/maplibre/AtlasMapLibreView.tsx`。
- **逻辑 / 内存 / 性能缺陷（精确 1-based 行号）**:
  - `L48-53`: 顶层模块副作用无条件执行 `prewarm()` 启动常驻 Worker 池，无对应清理入口。
  - `L199-227, L1934-1958`: 未经 `basemaps.json` 校验注入硬编码的 Esri 卫星源与重复的两份 Terrarium `raster-dem` 源（`basemap:terrain` 与 `basemap:hillshade-dem` 指向完全相同的瓦片模板），且 `"© Esri"` 署名不满足 ArcGIS World Imagery 完整归属要求。
  - `L1187`: 渲染函数体内同步调用 `parseAtlasBasemap(...)`，若外部传入畸形配置会直接抛异常导致整个工作台白屏，而非走组件内 `setFailure`/`onError` 降级分支。
  - `L2208, L2517, L2540`: 全球模式默认中心硬编码 `[104, 26]` / `[105, 28]`，将中国视角强行作为全球默认中心。
  - `L2221-2297`: 直接读写 MapLibre 私有属性 `scrollZoom._type`、`_timeout`、`_lastWheelEventTime`，并依赖魔数 `4.000244140625` 判断鼠标滚轮，跨浏览器/升级脆弱。
  - `L2393-2403`: `hasInlineSourceAttribution` 只要任一 source 含 `attribution`（如卫星模式下 `basemap:satellite` 的 `"© Esri"`）即置为 `true`，当 OpenFreeMap 远程样式加载失败降级但处于卫星开关态时，会错误抑制主底图 `customAttribution`。
  - `L2405-2407`: `webglcontextlost`/`webglcontextrestored` 在 `onMapReady` 之前注册到 canvas，但清理逻辑放在 `onMapReady` 内才赋值的 `handle.current.dispose`（`L2705-2721`）；若组件在样式加载完成前卸载，事件解绑会被跳过；且恢复时不通知 `building3dRef` 重建 GL 资源。
  - `L3188-3193`: 同步地图数据的 `useEffect` 依赖项漏掉了 `props.geometry`，导致异步生成的 `AtlasMapGeometry` 单独到达时不触发地图源更新。
- **更优替代方案**: 采用插件化图层注册表（`AtlasMapOverlayPlugin`）解耦通勤/租房/企业雷达图层；用标准公开 `map.scrollZoom` 包装器或自定义 Wheel Handler 替代篡改 `_type` 私有字段；将 `basemaps.json` 升级为涵盖矢量、栅格、卫星、DEM 四类图源的统一 Schema，支持用户自带 API Key / 自托管 PMTiles。

### 2. `apps/web/src/components/atlas/prototypes/README.md`
- **行数**: `73`
- **职责**: 说明 Atlas 渲染适配器契约、底图配置（OpenFreeMap / OSM / Natural Earth）与合规边界。
- **真实使用状态**: `ACTIVE`（架构说明文档）。
- **目录与命名评判**: 文档内容已滞后于代码现实——仍称 `MapLibrePrototype` 仅使用 `basemaps.json` 中的 OpenFreeMap / OSM（`L15-20, L45-52`），完全未记录后续塞入 `maplibre-styles.ts` 的 Esri World Imagery 卫星图、AWS Terrarium DEM 地形及自定义 WebGL2 建筑着色器。
- **逻辑 / 文档偏差（精确行号）**:
  - `L6-7`: 提及 `ThreePrototype` 作为对比适配器保留，但生产中已无任何切换入口。
  - `L45-58`: 图源合规清单遗漏了 `server.arcgisonline.com` 与 `s3.amazonaws.com/elevation-tiles-prod`。
- **更优替代方案**: 迁往 `domains/atlas/engine/README.md`，补齐 Esri/Terrarium 图源合规要求或改为可插拔 PMTiles 开源自托管方案说明。

### 3. `apps/web/src/components/atlas/prototypes/ThreePrototype.tsx`
- **行数**: `214`
- **职责**: 基于 Three.js 的独立三维地球与国内省域挤出几何体渲染原型（含大气层 Rim Shader、OrbitControls 与 InstancedMesh 标记点拾取）。
- **真实使用状态**: `UNUSED` / `LEGACY_PROTOTYPE`（经全仓 `grep` 核实：`apps/`、`packages/`、`tests/` 中外部生产引用 = `0`，测试引用 = `0`）。
- **目录与命名评判**: 历史演进遗留的死原型文件，保留在源码树中增加维护噪音与 `three` 类型/打包负担。
- **逻辑 / 内存 / 性能缺陷（精确 1-based 行号）**:
  - `L101-102`: 全球模式无 `bounds` 时硬编码默认经纬度 `106, 23`。
  - `L149-163`: `loadBoundary` 回调中创建的 `land` Group、省域 `MeshPhysicalMaterial` 及边界线 `LineSegments` 虽在卸载时由 `disposeTree(scene)` 清理，但 `L206` 的 `useEffect(() => { handle.current?.update(props); }, [props])` 以整个 `props` 对象作为依赖，父组件每次重绘都会执行 `update(props)`。
  - `L190`: `pointermove` 在每次鼠标移动时同步无节流执行 `raycaster.intersectObjects` 遍历全部国家/省域高模三角网（`globeGeometry` 细分后数万三角形），未做帧合并或 BVH 加速，主线程掉帧明显。
- **更优替代方案**: 连同 `three-geometry.ts`、`three-markers.ts` 一并归档删除（若其他模块也不再使用 `three`，可从 `apps/web/package.json` 移除 `three` 依赖，显著缩减安装体积）。

### 4. `apps/web/src/components/atlas/prototypes/basemaps.json`
- **行数**: `45`
- **职责**: 定义默认注册的公共底图列表（`openfreemap-positron`、`openfreemap-dark`、`osm-standard`）及其缩放上限、署名链接与服务条款 URL。
- **真实使用状态**: `ACTIVE`（被 `basemaps.ts:1` 直接导入，进而供 `MapLibrePrototype`、`cesium-runtime`、`AtlasWorkspace`、`AtlasSettingsModalBody` 使用）。
- **目录与命名评判**: 属于核心地图配置资产而非原型数据，应迁至 `domains/atlas/config/basemaps.json`。
- **缺陷与局限（精确行号）**:
  - `L7, L20, L33`: `name` 字段硬编码中文（`"OpenFreeMap · 浅色街道"` 等），缺少多语言键值或 locale 映射。
  - `L4-44`: 未纳入实际在用的卫星底图与高程 DEM 图源。
- **更优替代方案**: 改为支持 i18n label key + 支持 `pmtiles://` 本地离线包与自定义 TileJSON 的开放配置协议。

### 5. `apps/web/src/components/atlas/prototypes/basemaps.ts`
- **行数**: `34`
- **职责**: 校验 `basemaps.json` 与外部传入的底图配置（仅允许无凭据的 HTTPS 或本地回环 HTTP URL），生成转义后的 HTML 署名字符串。
- **真实使用状态**: `ACTIVE`（5 处生产模块直接导入：`MapLibrePrototype.tsx`、`cesium-runtime.ts`、`AtlasWorkspace.tsx`、`AtlasSettingsModalBody.tsx`、`types.ts`）。
- **目录与命名评判**: 生产级配置校验器被错放在 `prototypes/` 下，导致 `map3d/cesium-runtime.ts` 不得不跨目录写 `../prototypes/basemaps` 这种反直觉导入。
- **逻辑 / 扩展性问题（精确行号）**:
  - `L11`: `validUrl` 仅允许 `https:` 或 `http://localhost|127.0.0.1|[::1]`，若开源用户在局域网 NAS / Docker 内网（如 `http://192.168.x.x:8080` 或自定义 `pmtiles:` 协议）自托管瓦片服务会被直接拦截抛错。
- **更优替代方案**: 迁至 `domains/atlas/config/basemaps.ts`，使用 Zod schema 替代手写链式布尔判断，并支持显式授信的自托管内网瓦片源与 PMTiles 协议。

### 6. `apps/web/src/components/atlas/prototypes/building-3d-scene.ts`
- **行数**: `2,385`
- **职责**: 自定义 MapLibre WebGL2 3D 建筑程序化几何生成与渲染引擎，包含带孔多边形耳切三角化、女儿墙（parapet）与屋顶机房（penthouse/HVAC）程序化建模、双通道离屏 FBO 定向阴影 + 地面接触环境光遮蔽（Contact AO）合成，以及带昼夜灯火和玻璃反射的 PBR 风格建筑立面 GLSL 着色器。
- **真实使用状态**: `ACTIVE`（被 `MapLibrePrototype.tsx:10`、`building-3d-worker.ts:5` 及 `tests/atlas-building-3d-scene.test.ts` 引用）。
- **大文件拆分方案（>=600 行具象拆解，目标单文件 <=500 行）**:
  1. `atlas/engine/buildings3d/mercator-and-camera-math.ts`（~270 行）：迁出 Mercator 投影换算、太阳方位角向量、64 位局部 MVP 矩阵合成与逆矩阵相机位置提取（原 `L74-268`）。
  2. `atlas/engine/buildings3d/polygon-triangulator.ts`（~360 行）：迁出环方向规整、内接屋顶选址 `findInscribedRoofSite` 与带孔多边形三角化 `triangulatePolygonMeters`（原 `L284-703`）。
  3. `atlas/engine/buildings3d/architectural-chunk-builder.ts`（~430 行）：迁出 `Float32Builder`、`buildArchitecturalChunk` 主体墙面/女儿墙/屋顶机房/阴影体/AO 裙边网格构建逻辑（原 `L464-527, L711-1120`）——Worker 仅需导入此纯计算模块，避免将 WebGL Controller 与 GLSL 字符串打入 Worker Bundle！
  4. `atlas/engine/buildings3d/building-shaders.ts`（~390 行）：迁出光照预设 `ARCHITECTURAL_LIGHT_PRESETS`、5 段 GLSL 300 es 着色器源码与 `compileShader`/`linkProgram`（原 `L5-72, L1122-1503`）。
  5. `atlas/engine/buildings3d/building-3d-controller.ts`（~480 行）：保留特征指纹提取、Worker 调度及 MapLibre `CustomLayerInterface` 生命周期管理（原 `L1505-2385`）。
- **目录与命名评判**: 高复杂度生产 WebGL2 引擎不应置于 `prototypes/`；且当前 `building-3d-worker.ts` 直接导入整个 `building-3d-scene.ts`，导致 WebGL2 控制器代码与巨型 GLSL 源码也被一并打包进 Worker chunk。
- **逻辑 / 内存 / 性能缺陷（精确 1-based 行号）**:
  - `L650-702`: 手写耳切法 `triangulatePolygonMeters` 最坏时间复杂度为 $O(N^3)$（外层 `maxSteps = N^2 + 16`，内层 `L684` 遍历 `N` 个顶点检测包含性）；遇到复杂园区/退化自交多边形耗尽 `maxSteps` 时静默返回残缺 `indices`，屋顶破洞。
  - `L1635, L1754-1764, L1866-1879`: 缺少 WebGL Context Lost 感知；当 `gl.isContextLost()` 后恢复新上下文时，`programsReady` 与 `chunkUploaded` 未重置，旧上下文句柄导致后续绘制全部失败。
  - `L1848-1855, L2178-2185, L2225-2226`: 离屏 `shadowFbo` 切换时仅在 `terrainActive` 下调用高开销 `gl.getParameter(gl.FRAMEBUFFER_BINDING)`，否则强绑 `null`；且恢复时未保存原 `gl.PARAMETER(VIEWPORT)` 而是盲设 `drawingBufferWidth/Height`，与地形离屏缓冲尺寸不一致时会破坏地形贴图。
  - `L2077-2081`: 每次 `syncGeometry` 都在 `worker.onmessage = ...` 上直接覆写回调且仅接受最新 `workerRequestSeq`，虽避免了乱序提交，但当连续平移触发新请求时旧请求仍在 Worker 内跑完完整百栋建筑三角化，无法中途取消或合并特征切片。
- **更优替代方案**: 引入轻量级成熟库 `earcut`（Mapbox 出品，仅 ~3KB gzipped，$O(N \log N)$ 工业级稳健性，MapLibre 本身已内置）替代 `L547-703` 的手写耳切实现；监听 canvas `webglcontextlost` 重置 `programsReady = false; chunkUploaded = false`；将纯几何构建拆为独立无 GL 依赖文件供 Worker 导入。

### 7. `apps/web/src/components/atlas/prototypes/building-3d-worker.ts`
- **行数**: `34`
- **职责**: Web Worker 入口，在后台线程执行 `buildArchitecturalChunk` 并通过 `Transferable` 零拷贝移交 `solidVertices`、`shadowVertices`、`aoVertices` 三个 `ArrayBuffer`。
- **真实使用状态**: `ACTIVE`（被 `building-3d-scene.ts:1947` 通过 `new Worker(new URL("./building-3d-worker.ts", import.meta.url), { type: "module" })` 动态实例化）。
- **目录与命名评判**: 应随 3D 建筑引擎迁至 `domains/atlas/engine/buildings3d/building-3d.worker.ts`。
- **缺陷与性能隐患（精确行号）**:
  - `L1-5`: 从包含全部 WebGL2 渲染器与 GLSL 字符串的 `./building-3d-scene` 导入 `buildArchitecturalChunk`，增大 Worker 脚本体积。
  - `L25-34`: 未包裹 `try/catch` 回传结构化错误响应；一旦畸形 GeoJSON 触发未捕获异常，`building-3d-scene.ts:1948` 的 `worker.onerror` 会将 `workerUnavailable` 永久置为 `true` 并销毁 Worker，后续整场会话全部退化为主线程同步阻塞三角化！
- **更优替代方案**: 在 `onmessage` 内捕获单批次异常并返回 `{ requestId, error }`，避免单条脏建筑要素永久杀死后台 Worker 加速通道。

### 8. `apps/web/src/components/atlas/prototypes/commute-housing-layers.ts`
- **行数**: `716`
- **职责**: 将通勤路线分段（步行/地铁/公交/骑行/驾车）、个人锚点（住处/备选房/伴侣工作地）、甜点区测地线圆环与租房候选点转换为 GeoJSON `FeatureCollection` 及 MapLibre 图层定义。
- **真实使用状态**: `ACTIVE`（被 `MapLibrePrototype.tsx:41` 及 `tests/atlas-commute-housing-layers.test.ts` 引用）。
- **大文件拆分方案（>=600 行具象拆解）**:
  1. `atlas/features/commute-housing/commute-housing-geojson.ts`（~420 行）：保留类型定义、测地线圆环生成与 4 个 `build*GeoJson` 纯数据投影函数（原 `L1-418`）。
  2. `atlas/features/commute-housing/commute-housing-style-layers.ts`（~300 行）：保留 MapLibre 图层样式规约 `buildCommuteHousingMapLibreLayers` 与配色常量（原 `L146-174, L420-716`）。
- **目录与命名评判**: 属于通勤与安居业务特征层而非渲染原型，应移出 `prototypes/` 至 `domains/atlas/features/commute-housing/`。
- **逻辑 / 国际化 / 边界缺陷（精确 1-based 行号）**:
  - `L161-166, L364, L404-405`: 强耦合中文徽章文案（`"🏠 住处"`、`"💼 伴侣工作地"`）与人民币货币格式 `` `¥${item.monthlyRentCny}/月` ``，海外城市岗位/房源无法适配多币种与英文界面。
  - `L199-208`: `buildGeodesicRing` 跨越 $\pm 180^\circ$ 日界线时直接用 `Math.max(-180, Math.min(180, ...))` 截断经度，高纬度或太平洋岛屿附近圆环会变形为贴边直线。
- **更优替代方案**: 将币种格式化与标签文案抽离为基于 `Intl.NumberFormat(locale, { style: "currency", currency })` 的展示格式化参数，不在底层 GeoJSON 转换器里硬编码 `¥` 与中文词条。

### 9. `apps/web/src/components/atlas/prototypes/map-performance.ts`
- **行数**: `423`
- **职责**: Atlas 地图性能辅助模块，负责筛选可上图的真实办公坐标桶（排除城市级估算坐标）、构建精确坐标堆叠栈、直接修改 TextNode 规避全局 `:has()` 重排的 `writeFrameText`、比例尺节流、64px 屏幕网格 $O(1)$ 空间拾取索引 `createAtlasProjectionIndex` 以及 `requestAnimationFrame` 悬停合并器。
- **真实使用状态**: `ACTIVE`（被 `MapLibrePrototype.tsx`、`three-markers.ts`、`AtlasWorkspace.tsx`、`atlas/client.ts` 及 6 个测试文件广泛引用）。
- **目录与命名评判**: 核心空间索引与性能优化基础设施被放在 `prototypes/` 下，导致 `AtlasWorkspace.tsx` 与 `atlas/client.ts` 反向依赖 `prototypes/map-performance`；应上提至 `domains/atlas/engine/spatial-index.ts`。
- **逻辑 / 性能缺陷（精确 1-based 行号）**:
  - `L8-20`: `mapBucketPrecisionLabel` 硬编码全中文精度说明。
  - `L67-73`: `settleScaleControlUpdates` 强依赖 MapLibre `ScaleControl` 内部私有方法名 `_onMove`，若上游重命名则静默退化为空操作且无告警。
  - `L137-148`: `prepareAtlasMapGeometry` 宣称避免 UI 线程开销，实则仍在主线程对整棵膨胀后的 `BucketGeoJSON`（每个桶展开为 1 个 core + N 个 category 特征）执行 `JSON.stringify(data)` + `TextEncoder().encode(...)` + 异步 `crypto.subtle.digest("SHA-256")`。当存在数千办公点时产生数 MB 临时字符串分配，且异步返回诱发了 `MapLibrePrototype.tsx:3193` 的依赖遗漏问题。
  - `L169, L185`: 注释写“defaults to a 44px target”，实际默认参数 `maxDistancePx = 22`（半径 22px = 直径 44px），命名与注释易混淆。
- **更优替代方案**: 将 `prepareAtlasMapGeometry` 的签名计算改为对排序后输入桶字段做线性 $O(N)$ 同步 FNV-1a / xxHash32 增量哈希（零 JSON 序列化、零异步延迟），或将整个桶投影移入 Atlas Compute Worker。

### 10. `apps/web/src/components/atlas/prototypes/maplibre-styles.ts`
- **行数**: `207`
- **职责**: 定义缩放预设档位（全景/城市/街道/楼宇）、POI/建筑高度与土地利用 MapLibre 样式表达式、昼夜/卫星天光大气雾参数（`setLight`/`setSky`）以及道路/水系配色表。
- **真实使用状态**: `ACTIVE`（被 `MapLibrePrototype.tsx:131` 及 `tests/atlas-map-renderer.test.tsx:1270` 引用）。
- **目录与命名评判**: 应迁至 `domains/atlas/engine/maplibre/style-presets.ts`。
- **逻辑 / 合规缺陷（精确 1-based 行号）**:
  - `L4-22`: 缩放层级名称与提示语（`"全景"`、`"3D 建筑与门牌"` 等）全部硬编码中文。
  - `L31-33`: 硬编码外部商业/公共瓦片端点 `SATELLITE_IMAGERY_TILES`（`server.arcgisonline.com`）与 `TERRAIN_DEM_TILES`（`s3.amazonaws.com/elevation-tiles-prod`），脱离 `basemaps.json` 策略管控与离线模式（`basemap: null` 时虽由 `supportsRealImagery` 门控，但在线模式下用户无法在设置中替换或审计这两个第三方域名）。
- **更优替代方案**: 将卫星与地形瓦片端点纳入 `basemaps.json` 统一配置与 CSP/隐私白名单披露，支持自托管高程与影像源。

### 11. `apps/web/src/components/atlas/prototypes/three-geometry.ts`
- **行数**: `85`
- **职责**: 为 `ThreePrototype` 提供国内墨卡托平面坐标投影、省域 `ExtrudeGeometry` 挤出网格、球面自适应细分三角网 `globeGeometry` 与边界轮廓线生成。
- **真实使用状态**: `UNUSED` / `LEGACY_PROTOTYPE`（仅被无主死文件 `ThreePrototype.tsx` 与 `three-markers.ts` 内部引用，全仓无任何活跃生产或测试入口）。
- **目录与命名评判**: 死原型配套模块，建议随 `ThreePrototype.tsx` 一并清理。
- **逻辑 / 性能缺陷（精确 1-based 行号）**:
  - `L42-46`: `globeGeometry` 的 `write` 辅助函数在最内层细分循环中每写一个三角形就执行 6 次 `Vector3.clone()` 临时对象分配，构建全球 110m 陆地网格时瞬时产生数万个短命对象触发 GC 抖动。
- **更优替代方案**: 删除归档。

### 12. `apps/web/src/components/atlas/prototypes/three-markers.ts`
- **行数**: `64`
- **职责**: 为 `ThreePrototype` 构建基于 `InstancedMesh` 的岗位分布球体核心、透明拾取代理球与自定义分段圆环 Shader 标记层。
- **真实使用状态**: `UNUSED` / `LEGACY_PROTOTYPE`（仅被死文件 `ThreePrototype.tsx:6` 导入，全仓生产与测试零活跃引用）。
- **目录与命名评判**: 死原型配套模块，建议随 `ThreePrototype.tsx` 一并清理。
- **逻辑 / 内存缺陷（精确 1-based 行号）**:
  - `L11, L17, L38`: 当 `buckets.length === 0` 时创建 count 为 `0` 的 `InstancedMesh` 与空属性缓冲区，部分旧驱动会产生 WebGL 告警；且 `L57` 的选中光环 `halo` 网格使用 `RingGeometry` 在 `select` 时直接拷贝带球体缩放的 `markerMatrices[index]`，未按球面曲率贴合。
- **更优替代方案**: 删除归档。

### 13. `apps/web/src/components/atlas/prototypes/types.ts`
- **行数**: `179`
- **职责**: 定义 Atlas 空间渲染器的共享 Props 契约（`AtlasPrototypeProps`）、边界 GeoJSON 类型、默认色彩与布局内联样式，以及本地 Natural Earth 边界资产异步加载缓存 `loadBoundary`。
- **真实使用状态**: `ACTIVE`（被 `MapLibrePrototype.tsx`、`ThreePrototype.tsx`、`map-performance.ts`、`three-geometry.ts`、`three-markers.ts`、`AtlasMapViewport.tsx`、`AtlasWorkspace.tsx` 等多处核心模块导入）。
- **目录与命名评判**: 作为整个 Atlas 地图视口与工作台之间的核心契约文件，放在 `prototypes/types.ts` 属于典型历史遗留错位，应迁至 `domains/atlas/contracts/map-renderer.ts`。
- **逻辑 / 架构 / 内存缺陷（精确 1-based 行号）**:
  - `L16, L132, L159`: `AtlasMode = "global" | "domestic"` 将 `"domestic"` 硬编码绑定为中国边界 `CHINA_BOUNDS` 与 `china-provinces-10m.geojson`，限制了全球多区域开源用户将本国设为区域视图的能力。
  - `L21-120`: `AtlasPrototypeProps` 职责过载，将 5 个独立业务域（岗位桶、城市参考、行政边界、用户定位+周边公司雷达、通勤+租房叠加层）全部平铺进单一 Props 接口。
  - `L148, L173`: 模块级 `boundaryCache = new Map<string, BoundaryCollection>()` 永久持有反序列化后的完整世界/省界多边形对象，无 LRU 容量上限或显式释放钩子。
- **更优替代方案**: 将 `AtlasMode` 泛化为 `{ scope: "global" } | { scope: "region"; regionPackId: string; bounds: BBox }`；将 `AtlasPrototypeProps` 拆分为精简相机/底图主契约 + 类型安全的 `layers: AtlasDataLayer[]` 组合模式。

### 14. `apps/web/src/components/atlas/prototypes/user-location.ts`
- **行数**: `766`
- **职责**: 定位与周边地理服务客户端及 GeoJSON 构建器，包含 WGS84 精度圈多边形生成、Haversine 球面距离计算、两阶段浏览器定位降级、宿主网络定位回退（`/api/network/geolocate`）、逆地理编码（`/api/network/reverse-geocode`）、街道搜索（`/api/network/search-location`）、周边企业探测（`/api/network/nearby-companies`）及定位 DOM Marker 工厂。
- **真实使用状态**: `ACTIVE`（被 `MapLibrePrototype.tsx`、`cesium-runtime.ts`、`AtlasCommuteHousingPanel.tsx`、`AtlasWorkspace.tsx`、`commute-housing-layers.ts` 及 `tests/atlas-user-location.test.ts` 等 18 处测试引用）。
- **大文件拆分方案（>=600 行具象拆解）**:
  1. `atlas/services/location-math-and-geojson.ts`（~230 行）：迁出 `isValidLngLat`、`haversineDistanceMeters`、`buildAccuracyCircleRing`、`buildUserLocationGeoJson`、`buildNearbyCompaniesGeoJson` 与距离/精度格式化纯函数（原 `L1-198, L669-711`）。
  2. `atlas/services/geolocation-client.ts`（~360 行）：迁出浏览器两阶段定位 `requestBrowserGeolocation` 及 4 个 `/api/network/*` HTTP 客户端（原 `L200-667`）。
  3. `atlas/features/geolocation/user-location-marker.ts`（~90 行）：保留 DOM 元素构建函数 `createUserLocationMarker`（原 `L713-766`）。
- **目录与命名评判**: 该文件混合了纯几何计算、后端 API 客户端、周边企业业务实体（`NearbyCompanyHit`）与 DOM 操作，且被 `AtlasCommuteHousingPanel` 等非地图原型组件直接导入，绝不应留在 `prototypes/` 下。
- **逻辑 / 隐私 / 跨平台缺陷（精确 1-based 行号）**:
  - `L34, L427-428, L467-484`: 定位源类型硬编码 `"macos"` 与 `coreLocationStatus`（macOS 专属 Wi-Fi CoreLocation 逻辑泄露到通用前端模型），Windows / Linux Desktop Agent OS 宿主缺少平台中立抽象（如 `"os-native"`）。
  - `L443, L520, L564, L620`: 硬编码根相对路径 `/api/network/*`，在独立前端部署、自定义网关前缀或 Electron 自定义协议下缺少统一 API Base URL 注入机制。
  - `L151-174, L223-239, L723-763`: 所有精度描述、错误引导文案与 ARIA 标签均为纯中文硬编码。
- **更优替代方案**: 拆分为平台中立的 `LocationServiceClient`（将 `"macos"` 抽象为 `"native-os"`）、纯空间几何工具模块与支持 i18n 的 UI 标记渲染层。


---

## Batch 2A 阶段总结：Atlas 服务端插件、主工作台 `AtlasWorkspace`、UI 组件群、Cesium 3D 引擎与地理边界资产（84 文件，22,931 行）

### 一、子模块架构与关键发现总览
1. **P0 真实性红线违背与上海地域硬编码渗透（Grounding & Personal Geo Bias）**:
   - **企业情报反查伪造美资控股与上海默认偏置**：`apps/web/server/company-intelligence.ts` 在 **7 处**（`L204, L224, L225, L252, L256, L336, L338`）将缺省城市回退硬编码为 `"上海市"` / `"上海"`，甚至以伪装 Chrome 131 UA 抓取 `cn.bing.com` HTML（`L131-155`）；当搜索摘要出现“中外合资”却未匹配到外方国别时，**`L268` 硬编码 `jurisdictionCode: matchedForeign?.code ?? "US"`** 并捏造 `` `${input.companyName}（外方合资股东）` `` 与 `"联网公开企业信息检索核实"`（`L273`），直接违背 `CONTEXT.md` 与 `AtlasWorkspace.tsx:3665`“绝不按品牌或办公地猜测控股方”的核心铁律。
   - **UI 层全方位个人画像与上海地标写死**：`AtlasSettingsModalBody.tsx:11-18` 的 `HOME_PRESETS` 100% 为上海地标（人民广场、张江高科、徐家汇、陆家嘴、虹桥枢纽、临港新片区）；`AtlasCommuteHousingPanel.tsx:122-142, 294, 821, 1459` 硬编码四大城市且默认选中 `"上海"`、占位符写死 `"徐汇合租房 / 伴侣张江公司"`、`"田林新村"` 与人民币汇率；`AtlasResumeDiscovery.tsx:323-336` 与 `SourceCatalogPanel.tsx:41` 写死作者个人技术栈（`"C#, .NET"`、`"小而美外企"`）；`atlas-assets.ts:27` 硬编码作者私人仓库 `https://github.com/nanfengovo/better-me`。
2. **WebGL / Cesium 3D 生命周期与显存泄漏（`components/atlas/map3d/*`）**:
   - **Cesium `Material` GPU 纹理解析器泄漏**：`cesium-runtime.ts:252, 373` 在每次通勤路线或等时圈更新时调用 `commutePolylines.removeAll()` / `isochronePolylines.removeAll()` 后循环执行 `C.Material.fromType("Color", ...)` 创建新 WebGL 材质对象；Cesium 的 `PolylineCollection.removeAll()` 不会自动 `destroy()` 关联 `Material`，高频调整滑块或悬停通勤方案时持续泄漏 GPU 着色器材质句柄。
   - **React 父级重绘穿透 3D Runtime**：`CesiumAtlas.tsx:56` 使用 `useEffect(() => { runtime.current?.update(props); }, [props])`，因父组件每次渲染都会生成新 `props` 对象引用，导致 `AtlasWorkspace` 的每帧采集进度或 60 秒时钟都会触发 `cesium-runtime.update()` 全量重算广告牌与折线集合。
   - **2D/3D 地图选点逆地理编码行为分裂**：`cesium-runtime.ts:485-502` 点击地球选点仅派发 `isEnrichment: false`，未像 `MapLibrePrototype.tsx:2822-2835` 那样请求逆地理编码回填 `streetLabel`/`district`。
3. **主工作台 `AtlasWorkspace.tsx`（3,792 行）并发队列 Bug 与多租户串号**:
   - **延迟队列槽位重命名导致取消失效（P0 竞态 Bug）**：`AtlasWorkspace.tsx:565-585` 的 `flushDeferredQueue` 在用户中途交互地图打断队列排空时（`L571`），将剩余任务以 **`deferred-resume-0`、`deferred-resume-1` 合成键名**重新塞回 `deferredTasks` Map（`L572-574`），彻底丢失原有的 `"queryResult"`、`"connectSnapshot"`、`"publishLiveSnapshot"` 语义键！后续 `L1690`（`deferredTasks.delete("queryResult")`）或 `L1893-1895`（断开连接清空槽位）均无法命中被改名的陈旧闭包，导致已取消或过期的快照在地图静止后反向覆盖最新状态。
   - **账号切换（`ownerId`）状态泄漏与未隔离存储**：`AtlasWorkspace.tsx:885-905` 仅在组件首次挂载的 `useState` 惰性初始化中读取 `privateStorage` 家庭坐标，运行时切换 `resumeIdentity`/`ownerId` 不会重置或重读 `anchor`，导致用户 A 的家庭住址坐标泄漏至用户 B 会话；此外 `AtlasWorkspace.tsx:664`、`AtlasPrimarySearchBar.tsx:260`、`AtlasSettingsModalBody.tsx:193`、`AtlasWorkbench.tsx:172, 221` 直接读写无命名空间的全局 `localStorage`，`job-atlas-paths.ts:14-32` 与 `company-intelligence.ts:75-119` 使用全进程单租户磁盘目录。
4. **地理资产开源许可证合规阻断（DataV 边界文件无重分发授权）**:
   - `apps/web/src/components/atlas/geo/` 下仅 `world-countries-110m.geojson`、`china-provinces-10m.geojson`、`world-land-dots.geojson` 来自 Public Domain 的 Natural Earth；其余 **9 个省市区细化 `.geojson` 文件**（如 `shanghai-official-boundary.geojson` 等）均源自阿里云 DataV / 高德 `areas_v3/bound`（GCJ-02），正如 `NOTICE.md:101-103` 自述“其历史重分发许可来源未记录”，直接作为开源桌面 OS 静态资产分发存在明确的商业测绘数据版权合规风险。
5. **跨包边界破坏与死代码冗余**:
   - `atlas-dev-index.ts:1`、`AtlasWorkspace.tsx:15`、`AtlasBaselineStatus.tsx:1`、`AtlasPrimarySearchBar.tsx:4` 直接用 `../../../job-service/src/...` 跨应用相对路径穿透导入后端源码；`RecoverableModule.tsx` 作为全局通用 ErrorBoundary 却寄居在 `components/atlas/` 下并写死简历恢复文案；`PlatformAuthHub.tsx`（465 行）已被 `RecruitmentAccountsPanel.tsx` 完全取代（生产 0 引用）。

---

## Batch 2A 逐文件审计台账（Files 15–98 of 435）

### 15. `apps/web/server/atlas-assets.ts`
- **行数**: `115`
- **职责**: Vite 构建与静态发布插件辅助模块，校验 `components/atlas/geo/` 下的 Natural Earth 边界与声明文件完整性，并在构建产物中拷贝资产及生成 `/legal/geography/index.html` 合规索引页。
- **真实使用状态**: `ACTIVE`（被 `apps/web/vite.config.ts` 及分布校验脚本调用）。
- **目录与命名评判**: 位于 `apps/web/server/` 合理，但职责仅限构建期静态合规打包，建议命名为 `atlas-geography-legal-bundle.ts`。
- **逻辑 / 开源合规缺陷（精确 1-based 行号）**:
  - `L27`: 在生成的法律声明 HTML 中硬编码个人 GitHub 仓库地址 `https://github.com/nanfengovo/better-me`，开源 fork 或企业私有化部署时产生指向原作者私仓的错误归属链接。
  - `L6-16, L20-27`: `ATLAS_PUBLIC_GEOGRAPHY_FILES` 仅登记了 Natural Earth 的 3 个 GeoJSON，未涵盖同目录打包进前端 chunk 的 9 个 DataV 行政边界文件，也未披露 `MapLibrePrototype` 在线加载的 Esri World Imagery / AWS Terrarium 高程源；页面语言固定为 `lang="zh-CN"`。
- **更优替代方案**: 从 `package.json` `repository.url` 或环境变量注入仓库地址，补全所有随包分发及在线请求的地理数据源许可清单，并提供中英双语合规页。

### 16. `apps/web/server/atlas-dev-index.ts`
- **行数**: `307`
- **职责**: Vite 开发服务器中间件，按需拉起本地 `job-service` 子进程、注入短期随机 Bearer Token，并通过 `/__better-me/dev/local-job-index` 向本机前端页面下发连接凭据。
- **真实使用状态**: `ACTIVE`（被 `apps/web/vite.config.ts` 及 `tests/atlas-dev-index.test.ts`、`tests/atlas-preview.test.ts` 引用）。
- **目录与命名评判**: 位于 `apps/web/server/` 合理。
- **逻辑 / 边界缺陷（精确 1-based 行号）**:
  - `L1`: 跨应用源码穿透导入 `../../job-service/src/runtime-defaults.js`，破坏 monorepo 包隔离。
  - `L19, L59, L119`: 硬编码 `ATLAS_DEV_PAGE_ORIGINS = ["http://localhost:5173", "http://127.0.0.1:5173", ...5193]`；当本机 `5173` 端口被占用、Vite 自动顺延至 `5174` 时，前端请求 `job-service` 会因 CORS Origin 白名单不匹配直接报 403 连接失败。
  - `L265`: 仅允许 `GET` / `HEAD` 访问 `/__better-me/dev/local-job-index`，而 `atlas-preview.ts:8` 却要求 `POST`，开发态与预览态同路径 HTTP 方法契约分裂。
- **更优替代方案**: 将共享运行时常量抽入 `@better-me/shared-runtime` 包；从 Vite `server.httpServer.address()` 动态读取实际监听端口注入 `allowedOrigins`；统一 bootstrap 端点的方法契约（统一使用带自定义同源 Header 的 `POST`）。

### 17. `apps/web/server/atlas-preview.ts`
- **行数**: `33`
- **职责**: 校验 Vite Preview 模式或受控环境下本地岗位索引引导请求（`POST /__better-me/dev/local-job-index`）的 Loopback IP、Sec-Fetch 头与自定义同源请求头。
- **真实使用状态**: `ACTIVE`（被 `apps/web/server/atlas-dev-index.ts`、`apps/web/server/jd-search-api.ts` 及 `tests/atlas-preview.test.ts` 引用）。
- **目录与命名评判**: 职责清晰，命名合理。
- **逻辑 / 配置缺陷（精确 1-based 行号）**:
  - `L8, L18`: 强制要求 `req.method === "POST"`，与 `atlas-dev-index.ts:265` 的 `GET`/`HEAD` 分支形成互斥契约。
  - `L14-15, L21, L26`: 默认回退硬编码 `5173` 与 `http://127.0.0.1:5178`，端口冲突时需多处同步修改。
- **更优替代方案**: 统一由共享端口发现配置提供默认 Origin 与服务端口，并收敛开发/预览引导协议。

### 18. `apps/web/server/company-intelligence.ts`
- **行数**: `411`
- **职责**: 服务端企业情报补全模块，结合内置知识库（`resolveEmployerKnowledge`）、Photon 地理编码与必应中国网页搜索抓取，推断企业街道办公坐标与外企/合资/国企/民企控股属性并写入本机磁盘缓存。
- **真实使用状态**: `ACTIVE`（被 `apps/web/server/jd-search-api.ts`、`harvest-pipeline.ts`、`nearby-companies.ts` 及 2 个测试文件调用）。
- **目录与命名评判**: 放在 Web 端 Vite Server 层承载重度外部爬虫与企业归属推断职责越界，应下沉至 `apps/job-service` 或独立受审计的 Enrichment Adapter。
- **逻辑 / 真实性 / 隐私与合规缺陷（精确 1-based 行号）**:
  - `L204, L224, L225, L252, L256, L336, L338`（**P0 个人地域偏置**）: 全文件 7 处将无 `cityHint` 的企业默认回退至 `"上海市"` / `"上海"`，并优先读取 `base.knownShanghaiAddress`，导致非上海岗位在缺失城市提示时被错误编码至上海街道。
  - `L131-155, L254-324`（**P0 捏造控股证据与违反反爬合规**）: `fetchWebSnippets` 伪造桌面 Chrome 131 UA 抓取 `https://cn.bing.com/search` HTML 并用简陋正则剥离标签；更严重的是 `L265-275` 在摘要命中 `/中外合资|合资企业|合资公司/` 且未识别外方国家时，**`L268` 硬编码默认国家为 `"US"`（美国）**，凭空构造 `controllerName: "${companyName}（外方合资股东）"` 且标记 `ownershipConfidence: "verified"`（调用方展示为已核实证据），严重违反 `CONTEXT.md` 真实性原则。
  - `L75-119, L358-369`: 全局单例 `memoryCache` 与 `company-intelligence-cache.json` 无缓存过期时间（TTL）、无容量上限、无 `ownerId` 租户隔离，一旦某次 Bing 搜索被验证码污染或误判即永久固化在本地磁盘。
- **更优替代方案**: 彻底移除正则抓取 Bing SERP 猜国籍与 `"US"` / `"上海市"` 默认兜底；未匹配权威工商/官方披露源时严格返回 `ownershipType: "unknown"`；缓存增加 `schemaVersion`、`expiresAt` 与工作区隔离。

### 19. `apps/web/server/job-atlas-paths.ts`
- **行数**: `36`
- **职责**: 解析本机操作系统级 Job Atlas 私有持久化目录（macOS `~/Library/Application Support/BetterMe/job-atlas`、Windows `%LOCALAPPDATA%`、Linux `$XDG_DATA_HOME`）。
- **真实使用状态**: `ACTIVE`（被 `apps/web/server/` 下 6 个服务端模块及 2 个测试文件引用）。
- **目录与命名评判**: 位于 `apps/web/server/` 合理，但与 `apps/job-service` 的数据目录解析逻辑存在重复定义。
- **逻辑 / 多租户隔离缺陷（精确 1-based 行号）**:
  - `L14-32`: 仅按 OS 当前登录用户返回单一全局目录，不支持按 Agent OS Profile / `ownerId` 划分子目录，多用户切换简历身份时共享同一份高德 Key、企业情报缓存与周边设施缓存。
- **更优替代方案**: 将路径解析收敛至共享宿主配置包，支持 `resolveJobAtlasDataDir({ profileId })` 级别目录隔离。

### 20. `apps/web/src/components/AtlasWorkspace.tsx`
- **行数**: `3792`
- **职责**: Job Atlas 顶层工作台超级容器组件，统管本机岗位服务连接与自动引导、多源并发采集与平台实时流式抓取、全球/国内省市区多维过滤、共享离线/在线查询分页、虚拟化岗位列表、2D MapLibre / 3D Cesium 视口联动、周边企业雷达、通勤租房沙盘、反查富化及设置弹窗。
- **真实使用状态**: `ACTIVE`（被 `apps/web/src/App.tsx`、`app-shell/workspace-preload.ts` 及 10 个测试文件引用）。
- **大文件拆分方案（>=600 行具象拆解）**:
  1. `domains/atlas/AtlasWorkspace.tsx`（~420 行）：仅保留顶层布局编排、`AtlasWorkbench` 三栏插槽组装与延迟挂载边界。
  2. `domains/atlas/hooks/useAtlasConnectionSession.ts`（~380 行）：抽离 `deferredTasks` 队列、`connectToService`、开发态自动重连与基线预览同步（原 `L548-609, L872-884, L1742-1917`）。
  3. `domains/atlas/hooks/useAtlasHarvestController.ts`（~480 行）：抽离配置源聚合搜索、商业平台 SSE 流式采集、增量入库与错误横幅状态（原 `L610-694, L1918-2320`）。
  4. `domains/atlas/hooks/useAtlasFilterAndQuery.ts`（~520 行）：抽离外企视角、省市区级联、薪资/距离/信号筛选条件及 `queryAtlasDataset` 异步分页调度（原 `L695-869, L1225-1739`）。
  5. `domains/atlas/hooks/useAtlasSelectionAndMapSync.ts`（~420 行）：抽离岗位选中、地图桶联动、坐标拾取逆地理编码与办公地址确认回调（原 `L2321-2579`）。
  6. `domains/atlas/hooks/useAtlasNearbyRadar.ts`（~260 行）：抽离用户定位、视野企业探测、半径切换与按该公司采集中控（原 `L1025-1042, L1322-1353, L2580-2760`）。
  7. `domains/atlas/components/AtlasVirtualizedJobList.tsx`（~320 行）：抽离虚拟滚动列表测量与卡片行渲染组件（原 `L176-480, L3260-3520`）。
- **目录与命名评判**: 作为 3,792 行领域根组件直接平铺在 `apps/web/src/components/AtlasWorkspace.tsx`，未与其他工作台（Resume、Opportunities）一样建立独立的 `domains/atlas/` 插件目录边界。
- **逻辑 / 竞态 / 内存与多租户缺陷（精确 1-based 行号）**:
  - `L565-585, L1690, L1893-1895`（**P0 延迟空闲队列键名篡改导致取消失效 Bug**）: `runWhenMapIdle(slot, task)` 依靠语义键名（`"queryResult"`、`"publishLiveSnapshot"`、`"baselinePreview"`、`"connectSnapshot"`）去重并在新查询或断开连接时 `delete(slot)`；但 `flushDeferredQueue` 在中途被地图拖动打断时（`L571`），`L572-574` 将剩余未执行的闭包改名为 **`deferred-resume-${index}`** 重新入队！此后 `L1690` 的 `deferredTasks.delete("queryResult")` 与 `L1893-1895` 的 `cancelConnection` 均无法清除已改名任务，地图停稳后会执行过期回调冲掉新查询结果或已断开状态。
  - `L664, L885-912`（**多租户切换串号**）: `anchor`、`latitude`、`longitude` 仅在 `useState` 初次挂载时从 `privateStorage` 读取（`L885-905`），未监听 `resumeIdentity` / `ownerId` 变更进行重置或重新加载，切换账号后沿用上一账号的家庭住址锚点；`L664` 直接调用未隔离的全局 `localStorage.getItem("better-me:atlas-concurrency")`。
  - `L15`: 跨应用相对路径导入 `../../../job-service/src/dataset-baseline-contract`。
  - `L1141-1145, L2041-2042, L2181-2182`: 顶层组件持有 75+ 个 `useState`/`useMemo`/`useEffect`，每分钟 `publicationNow` 定时器与流式采集每条进度事件都会触发整棵 3,792 行组件树重渲染。
- **更优替代方案**: 将 `deferredTasks` 改为保持原始 `[slot, task]` 元组的有序 Map（重入队时保留原 `slot` 键名，绝不生成 `deferred-resume-*`）；引入按 `ownerId` 作用域化的外部精细订阅 Store（Zustand / `useSyncExternalStore`），隔离流式采集进度与列表/地图渲染树。

### 21. `apps/web/src/components/atlas/AtlasActivityRail.tsx`
- **行数**: `103`
- **职责**: 渲染工作台侧边工具切换栏（岗位浏览、通勤与租房沙盘、招聘账号、来源配置、查重归并等快捷入口及角标计数）。
- **真实使用状态**: `ACTIVE`（被 `AtlasWorkspace.tsx` 引用）。
- **目录与命名评判**: 位于 `components/atlas/` 合理。
- **逻辑 / i18n 缺陷（精确 1-based 行号）**:
  - `L38-98`: 工具提示与按钮名称（如 `"岗位浏览"`、`"通勤租房"` 等）多处直接写死中文或局部混用翻译函数，缺少键盘上下方向键 Roving Tabindex 导航支持。
- **更优替代方案**: 抽离声明式工具栏注册表以支持插件式扩展子面板，并补齐 ARIA Toolbar 键盘导航与完整 i18n 词条。

### 22. `apps/web/src/components/atlas/AtlasAddressEnrichment.tsx`
- **行数**: `687`
- **职责**: 面向缺少精确楼宇坐标的待定位岗位提供批量办公地址富化面板，支持读取服务端富化计划、分批调用企业办公点反查、一键批量确认高置信坐标及写入恢复检查点。
- **真实使用状态**: `ACTIVE`（被 `AtlasJobDetailPane.tsx` 及 `tests/atlas-address-enrichment.test.tsx` 引用）。
- **大文件拆分方案（>=600 行具象拆解）**:
  1. `atlas/enrichment/AtlasAddressEnrichment.tsx`（~260 行）：保留单条地址富化计划读取、手工检查点提交与主容器编排（原 `L43-262, L665-687`）。
  2. `atlas/enrichment/useBatchReverseOfficeLookup.ts`（~250 行）：抽离分块并发反查状态机、中止控制与批量确认回执同步 Hook（原 `L263-493`）。
  3. `atlas/enrichment/AtlasReverseBatchSection.tsx`（~180 行）：抽离批量反查进度条、候选卡片列表与证据跳转子组件（原 `L535-664`）。
- **目录与命名评判**: 应归入 `domains/atlas/features/enrichment/` 子目录。
- **逻辑 / 崩溃 / 内存与安全缺陷（精确 1-based 行号）**:
  - `L680`（**同步渲染崩溃风险**）: 在 JSX 渲染路径中无 `try/catch` 直接执行 `new URL(url).hostname`；一旦候选链接包含非标准或相对 URL，立即抛出 `TypeError: Invalid URL` 击穿整块详情区。
  - `L38, L46`: 模块顶层静态 `const recovery = new Map<string, RecoveryEntry>()` 以包含明文 `token` 的 `JSON.stringify([endpoint, token, ...])` 为键无限缓存挂起写入状态与快照，既无容量淘汰也无退出登录清理机制，导致 Bearer Token 与历史岗位对象常驻 JS 堆。
- **更优替代方案**: 使用统一 `safeHostname(url)` 辅助函数包裹 `URL` 解析；将写入恢复状态移入绑定会话生命周期且不拼接明文 Token 的内存/IndexedDB 事务表中。

### 23. `apps/web/src/components/atlas/AtlasBackgroundEnrichmentStatus.tsx`
- **行数**: `33`
- **职责**: 在地图或列表顶部展示静默后台办公地址反查进度胶囊条（已完成/总数及暂停状态）。
- **真实使用状态**: `ACTIVE`（被 `AtlasWorkspace.tsx` 引用）。
- **目录与命名评判**: 轻量纯展示组件，位置合理。
- **逻辑 / i18n 缺陷（精确 1-based 行号）**:
  - `L16-31`: 状态文案全部硬编码中文（`"后台补全精确办公点"` 等），未接入 `useUiPreferences` 双语上下文。
- **更优替代方案**: 接入 `t()` 国际化字典。

### 24. `apps/web/src/components/atlas/AtlasBaselineStatus.tsx`
- **行数**: `11`
- **职责**: 展示本机岗位索引初次基线构建未完成时的进度提示条与“重试读取”按钮。
- **真实使用状态**: `ACTIVE`（被 `AtlasPrimarySearchBar.tsx:5, 326` 引用）。
- **目录与命名评判**: 极小组件，可内联或归入连接状态组件族。
- **逻辑 / 边界缺陷（精确 1-based 行号）**:
  - `L1`: 跨应用相对路径导入 `../../../../job-service/src/dataset-baseline-contract`，破坏前后端包边界；`L6-10` 文案纯中文硬编码。
- **更优替代方案**: 将 `BaselineProgress` 契约移入 `@better-me/opportunities` 共享契约包。

### 25. `apps/web/src/components/atlas/AtlasCommuteHousingPanel.tsx`
- **行数**: `1753`
- **职责**: 通勤与租房决策沙盘巨型面板，集成多家庭锚点管理、公交/地铁/骑行/驾车等时圈控制、多岗位共同通勤甜点区（Sweet Spot）排序、租房房源文本剪藏解析、看房避坑清单及“薪资减房租与通勤成本”净到手经济账矩阵。
- **真实使用状态**: `ACTIVE`（被 `AtlasWorkspace.tsx` 及 `tests/atlas-commute-housing-ui.test.tsx` 引用）。
- **大文件拆分方案（>=600 行具象拆解）**:
  1. `atlas/commute-housing/AtlasCommuteHousingPanel.tsx`（~220 行）：保留顶层 Tab 透镜切换（通勤/甜点区/房源/经济账）与折叠壳层。
  2. `atlas/commute-housing/CommuteLensSection.tsx`（~480 行）：抽离锚点增删抽屉、出行方式/等时圈阈值控制及分步换乘路线卡片（原 `L113-176, L499-531, L737-1108`），并将地标预设外置为区域配置 JSON。
  3. `atlas/commute-housing/SweetSpotSubPanel.tsx`（~260 行）：抽离多目标岗位勾选器与综合通勤甜点街区评分卡片（原 `L604-610, L1144-1309`）。
  4. `atlas/commute-housing/HousingShortlistAndEconomics.tsx`（~560 行）：抽离房源粘贴解析表单、看房核查清单与 `N×M` 净收入经济账对比表（原 `L178-211, L533-602, L612-681, L1312-1748`）。
- **目录与命名评判**: 1,753 行横跨地图交互、房产剪藏与财务测算四大子域，单文件堆叠严重，必须拆分为 `features/commute-housing/` 模块。
- **逻辑 / 地域偏置 / 国际化缺陷（精确 1-based 行号）**:
  - `L122-142, L294`: 硬编码 `HUB_CITIES = ["上海", "北京", "深圳", "杭州"]` 且 `anchorCityTab` 初始值写死 `"上海"`，海外或其他国内二线城市用户打开即面对上海商圈预设。
  - `L821, L1459`: 输入框 placeholder 硬编码个人生活场景（`"例如：徐汇合租房 / 伴侣张江公司"`、`"例如：田林新村 精装一室户..."`）。
  - `L669-676, L1685-1735`: 经济账计算写死人民币符号 `¥`、默认单程地铁费 `transitCostCny ?? 4` 元及每月 `21.75` 工作日制度，未考虑多币种岗位（如 USD/SGD/EUR）直接与人民币房租相减导致的跨币种算术失真！
- **更优替代方案**: 按当前地图视野或岗位所在国家动态加载城市枢纽预设；经济账引入岗位币种检测（币种不一致时显式提示汇率换算或禁止直接裸减）。

### 26. `apps/web/src/components/atlas/AtlasDetailLocations.tsx`
- **行数**: `197`
- **职责**: 在岗位详情页逐条展示工作地点记录、精度徽章、行政区划核对入口、办公地址人工确认入口及单点反查触发按钮。
- **真实使用状态**: `ACTIVE`（被 `AtlasJobDetailPane.tsx` 及 `tests/atlas-detail-locations.test.tsx` 引用）。
- **目录与命名评判**: 位于 `components/atlas/` 合理。
- **逻辑 / 内存与安全缺陷（精确 1-based 行号）**:
  - `L26, L74`: 与 `AtlasAddressEnrichment.tsx` 类似，模块级静态 `recoverableWrites = new Map<string, RecoverableWrite>()` 以含 `token` 的序列化字符串为键无限累积未清理条目，存在跨会话敏感凭据驻留问题。
- **更优替代方案**: 抽出共享的有界带 TTL 会话级幂等回执存储，并在连接断开时统一 `clear()`。

### 27. `apps/web/src/components/atlas/AtlasDiscoveredSourceReview.tsx`
- **行数**: `97`
- **职责**: 渲染自动发现的企业招聘源候选确认卡片，展示候选域名、适配器类型、核验警告并提供“启用并加入本机来源”操作。
- **真实使用状态**: `ACTIVE`（被 `BackgroundJobWatch.tsx` 与 `AtlasResumeDiscovery.tsx` 引用）。
- **目录与命名评判**: 位于 `components/atlas/` 合理，但因同时被非 Atlas 顶层组件 `BackgroundJobWatch.tsx` 引用，更适合下沉至共享 `domains/sources/`。
- **逻辑 / 崩溃风险缺陷（精确 1-based 行号）**:
  - `L86`: JSX 渲染内无保护直接调用 `new URL(url).hostname`；若上游候选返回脏 URL 字符串将导致整个发现弹窗白屏崩溃。
- **更优替代方案**: 改用带异常捕获的 `safeHostname(url)` 辅助函数并校验证据链接协议。

### 28. `apps/web/src/components/atlas/AtlasEmptyJobList.tsx`
- **行数**: `93`
- **职责**: 当岗位列表为空（未连接、索引为空或当前筛选零命中）时，分场景渲染引导插画与快捷恢复操作（连接服务、开始采集、清空筛选）。
- **真实使用状态**: `ACTIVE`（被 `AtlasWorkspace.tsx` 引用）。
- **目录与命名评判**: 职责单一清晰。
- **逻辑 / i18n 缺陷（精确 1-based 行号）**:
  - `L35-89`: 部分分场景引导说明硬编码中文，与传入的 `t` 翻译混用。
- **更优替代方案**: 统一通过 `t()` 输出双语文案。

### 29. `apps/web/src/components/atlas/AtlasHarvestAdvisor.tsx`
- **行数**: `74`
- **职责**: 在流式采集面板中根据当前阻塞平台（如需要登录或触发验证码）给出针对性的恢复建议与快捷打开“招聘账号”按钮。
- **真实使用状态**: `ACTIVE`（被 `AtlasHarvestProgress.tsx` 引用）。
- **目录与命名评判**: 职责清晰，命名贴切。
- **逻辑 / i18n 缺陷（精确 1-based 行号）**:
  - `L22-70`: 平台故障诊断提示硬编码中文且耦合国内商业平台文案。
- **更优替代方案**: 将平台恢复策略元数据外置至平台注册表并支持双语。

### 30. `apps/web/src/components/atlas/AtlasHarvestProgress.tsx`
- **行数**: `231`
- **职责**: 展示多平台实时采集任务总进度、各平台状态胶囊（运行中/已完成/需登录/需验证/失败）、实时入库计数及取消/重试控制栏。
- **真实使用状态**: `ACTIVE`（被 `AtlasWorkspace.tsx` 引用）。
- **目录与命名评判**: 与 `AtlasSearchProgress.tsx`（配置源采集进度）存在视觉与状态模型高度重叠，建议统一归入 `atlas/acquisition/`。
- **逻辑 / 性能缺陷（精确 1-based 行号）**:
  - `L46-58`: 组件内部自行维护每秒刷新的计时器 `elapsedSec`，与 `AtlasSearchProgress.tsx:79-85` 重复实现同类秒表逻辑；若两路采集并发开启，会产生双重每秒重绘。
- **更优替代方案**: 与 `AtlasSearchProgress` 抽象共享的 `<AcquisitionProgressShell>` 与秒表叶节点组件（将每秒 tick 限制在最小 `<ElapsedTimer>` 节点内，避免重绘整个来源状态列表）。

### 31. `apps/web/src/components/atlas/AtlasIllustration.tsx`
- **行数**: `63`
- **职责**: 渲染带鼠标悬停微倾角视差（3D Tilt）效果的轻量 SVG 矢量空状态插画。
- **真实使用状态**: `ACTIVE`（被 `AtlasWorkspace.tsx`、`AtlasLivePlatformQuickSearch.tsx`、`AtlasEmptyJobList.tsx` 引用）。
- **目录与命名评判**: 合理。
- **逻辑 / 交互缺陷（精确 1-based 行号）**:
  - `L44`: `bounds.current ??= event.currentTarget.getBoundingClientRect()` 在首次 `pointermove` 时缓存包围盒，仅在 `pointerleave` 清空；若鼠标停留在插画内时列表发生滚动或面板宽度变化，后续视差角度计算将基于陈旧坐标产生偏移。
- **更优替代方案**: 在窗口/容器 `scroll` 或 `ResizeObserver` 时失效 `bounds.current`。

### 32. `apps/web/src/components/atlas/AtlasJobCardContent.tsx`
- **行数**: `129`
- **职责**: 渲染虚拟化岗位列表单行卡片内部结构（职位名、核验企业名与外企/国企徽章、地点精度标签、薪资文本、距家距离及来源发布时间徽章）。
- **真实使用状态**: `ACTIVE`（被 `AtlasWorkspace.tsx` 引用）。
- **目录与命名评判**: 合理，使用 `memo` 优化列表项重绘。
- **逻辑 / 性能缺陷（精确 1-based 行号）**:
  - `L36, L95`: `memo` 包装虽在，但父组件若传入每次新建的 `presentations` 数组或每分钟变化的 `now` 时间戳，仍会导致全量可见卡片同步重绘。
- **更优替代方案**: 保持 `presentations` 在查询结果层预计算稳定引用，并用粗粒度分钟桶降低时间戳变动频率。

### 33. `apps/web/src/components/atlas/AtlasJobDetail.tsx`
- **行数**: `377`
- **职责**: 渲染单个规范化岗位（`CanonicalJob`）的完整详情视图，包含控股方证据披露、多来源链接对比、薪资与地点明细、工作制度原文摘录、周边生活配套卡片（`AtlasLivingEnvCard`）及“发起 JD 匹配 / 加入机会库”动作栏。
- **真实使用状态**: `ACTIVE`（被 `AtlasJobDetailPane.tsx` 与 `AtlasWorkspace.tsx` 引用）。
- **目录与命名评判**: 合理。
- **逻辑 / DOM 规范缺陷（精确 1-based 行号）**:
  - `L239`: 根节点硬编码固定 `id="atlas-job-detail"`，同时 `AtlasJobDetailPane.tsx:146, 198` 在空态与实时卡片态也复用了同一 `id="atlas-job-detail"`；虽当前条件分支互斥，但在窄屏抽屉动画过渡或双视图并存测试中易引发重复 DOM ID 冲突。
- **更优替代方案**: 使用 `useId()` 或由外层容器唯一持有锚点 `id`。

### 34. `apps/web/src/components/atlas/AtlasJobDetailPane.tsx`
- **行数**: `381`
- **职责**: 工作台右侧详情栏状态协调容器，分派展示空状态、流式采集临时卡片详情、正式索引岗位详情（`AtlasJobDetail`）以及内嵌子面板（地点列表、行政核对、办公地址确认、单点反查、批量富化）。
- **真实使用状态**: `ACTIVE`（被 `AtlasWorkspace.tsx` 引用）。
- **目录与命名评判**: 合理。
- **逻辑 / 架构耦合缺陷（精确 1-based 行号）**:
  - `L35-76`: `AtlasJobDetailPaneProps` 包含 **41 个扁平 Props**，充当从 `AtlasWorkspace` 到孙级核对面板的巨型 Prop-Drilling 管道，任一回调引用波动即破坏 `memo` 屏障。
  - `L146, L198`: 与 `AtlasJobDetail.tsx:239` 重复硬编码 `id="atlas-job-detail"`。
- **更优替代方案**: 通过领域级 `AtlasSelectionContext` / Store 提供连接凭据与快照刷新动作，将 Props 精简至 10 个以内。

### 35. `apps/web/src/components/atlas/AtlasLiveHarvestResults.tsx`
- **行数**: `189`
- **职责**: 在商业平台流式采集尚未归并入正式索引期间，渲染实时到达的平台原始岗位卡片列表，支持一键入库、查看原文及收藏至机会管道。
- **真实使用状态**: `ACTIVE`（被 `AtlasWorkspace.tsx` 引用）。
- **目录与命名评判**: 合理。
- **逻辑 / 安全缺陷（精确 1-based 行号）**:
  - `L140`: `<a href={card.url}>` 直接绑定采集卡片的 `url` 而未经过 `safeHref` / `HttpUrlSchema` 校验，若平台 DOM 解析器被异常页面注入 `javascript:` 链接存在潜在点击风险。
- **更优替代方案**: 所有外部采集 `card.url` 统一经 `safeHref(card.url)` 过滤后再渲染 `<a>`。

### 36. `apps/web/src/components/atlas/AtlasLivePlatformQuickSearch.tsx`
- **行数**: `219`
- **职责**: 当本地索引尚无匹配结果时展示全网商业招聘平台（BOSS/猎聘/51job/LinkedIn 等）一键外跳检索卡片与真实 Chrome 批量打开入口。
- **真实使用状态**: `ACTIVE`（被 `AtlasWorkspace.tsx` 引用）。
- **目录与命名评判**: 与 `PlatformSearchLinks.tsx` 功能重叠度高（均负责构建多平台搜索跳转与调起真实 Chrome），建议合并收敛。
- **逻辑 / 定时器泄漏缺陷（精确 1-based 行号）**:
  - `L67, L87`: 点击打开平台后直接调用裸 `setTimeout(() => setOpenedNotice(null), 5000)`，既未在组件卸载时 `clearTimeout`，也未在 5 秒内再次点击其他平台时清除上一次定时器，导致前一次定时器提前清空新提示（竞态闪烁）。
- **更优替代方案**: 用 `useRef<ReturnType<typeof setTimeout>>` 管理单一通知定时器并在 `useEffect` 卸载清理。

### 37. `apps/web/src/components/atlas/AtlasLivingEnvCard.tsx`
- **行数**: `268`
- **职责**: 针对具备精确办公坐标的岗位，调用 `/api/network/living-amenities` 探测并展示办公点周边餐饮、地铁站、公园、健身房与便利店配套评分卡。
- **真实使用状态**: `ACTIVE`（被 `AtlasJobDetail.tsx` 与 `AtlasCommuteHousingPanel.tsx` 引用）。
- **目录与命名评判**: 合理。
- **逻辑 / 性能与国际化缺陷（精确 1-based 行号）**:
  - `L55`: 模块级前端缓存 `amenityCache = new Map<string, LivingAmenitiesResult>()` 无最大条目上限（漫游浏览大量岗位详情时单调增长）。
  - `L118-264`: 设施分类名称与环境简评全部硬编码中文。
- **更优替代方案**: 为 `amenityCache` 增加 200 条 FIFO/LRU 容量上限，并补齐双语文案。

### 38. `apps/web/src/components/atlas/AtlasLocationConfirmation.tsx`
- **行数**: `127`
- **职责**: 人工核对并修正岗位来源地点的行政归属范围（国家/省州/城市/区县）或撤销既有行政确认，明确遵守“确认行政区划绝不伪造精确办公坐标”的不变量。
- **真实使用状态**: `ACTIVE`（被 `AtlasJobDetailPane.tsx` 与 `AtlasReviewedCardImport.tsx` 引用）。
- **目录与命名评判**: 合理。
- **逻辑 / 边界与 i18n 缺陷（精确 1-based 行号）**:
  - `L6`: 使用 5 层深相对路径 `../../../../../config/geography/countries.json` 越过包边界读取仓库根配置文件。
  - `L24`: 模块顶层硬编码 `new Intl.DisplayNames(["zh"], { type: "region" })`，英文界面下国家下拉框仍强制显示中文国名。
- **更优替代方案**: 通过 `@better-me/opportunities` 导出标准国家表，并根据当前 `locale` 动态实例化 `Intl.DisplayNames`。

### 39. `apps/web/src/components/atlas/AtlasMapToolbar.tsx`
- **行数**: `35`
- **职责**: 地图顶部悬浮工具条，承载“全球 / 国内”范围切换、2D/3D 呈现切换（`AtlasViewControls`）、重置视角与全球自动旋转开关。
- **真实使用状态**: `ACTIVE`（被 `AtlasWorkspace.tsx` 引用）。
- **目录与命名评判**: 轻量清晰。
- **逻辑 / i18n 缺陷（精确 1-based 行号）**:
  - `L18-32`: `aria-label`、`title` 与 `"暂停旋转"` / `"自动旋转"` 硬编码中文，尽管 `globalLabel`/`domesticLabel` 支持传参，其余按钮未国际化。
- **更优替代方案**: 统一接收 `t` 或读取 `useUiPreferences()`。

### 40. `apps/web/src/components/atlas/AtlasMapViewport.tsx`
- **行数**: `196`
- **职责**: 地图渲染引擎切换视口容器，根据用户选择在 2D/2.5D MapLibre 渲染器（`MapLibrePrototype`）与 3D Cesium 数字地球（`CesiumAtlas`）之间按需懒加载切换，并管理 Google Photorealistic 3D Tiles API Key 会话输入。
- **真实使用状态**: `ACTIVE`（被 `AtlasWorkspace.tsx` 与 `app-shell/workspace-preload.ts` 引用）。
- **目录与命名评判**: 合理，但内部直接依赖 `./prototypes/MapLibrePrototype` 暴露了原型目录未收正的问题。
- **逻辑 / 地域偏置缺陷（精确 1-based 行号）**:
  - `L177`: UI 提示语硬编码上海地域偏置：`"需启用计费；上海等国内街区的实景覆盖尚未验证。"`。
- **更优替代方案**: 改为中立客观的全球覆盖说明（说明 Google 3D Tiles 在中国大陆等部分司法辖区无覆盖，支持切换 OSM 建筑白模或自定义 3D Tileset）。

### 41. `apps/web/src/components/atlas/AtlasNearbyRadar.tsx`
- **行数**: `245`
- **职责**: 渲染地图周边企业求职雷达条，支持切换 1.5km/2.5km/5km 探测半径、展示附近已入库办公点胶囊、高亮周边公开登记企业性质并一键过滤或发起该公司岗位采集。
- **真实使用状态**: `ACTIVE`（被 `AtlasWorkspace.tsx` 引用）。
- **目录与命名评判**: 合理，但 `L3` 从 `./prototypes/user-location` 导入生产类型。
- **逻辑 / i18n 缺陷（精确 1-based 行号）**:
  - `L74-235`: 全部交互文案与 `aria-label` 均为中文硬编码。
- **更优替代方案**: 迁出 `user-location` 至正式服务层并接入 `useUiPreferences` 双语支持。

### 42. `apps/web/src/components/atlas/AtlasOfficeAddressConfirmation.tsx`
- **行数**: `196`
- **职责**: 人工核对并写入岗位精确办公楼宇/园区 WGS84 坐标与来源证据链接（带版本乐观锁 `expectedRevision`、预览指纹校验、幂等键重试与撤销回滚）。
- **真实使用状态**: `ACTIVE`（被 `AtlasDetailLocations.tsx`、`AtlasAddressEnrichment.tsx`、`AtlasJobDetailPane.tsx` 引用）。
- **目录与命名评判**: 合理，幂等与乐观锁状态机设计扎实。
- **逻辑 / 安全与边界缺陷（精确 1-based 行号）**:
  - `L8`: 5 层相对路径穿透导入 `../../../../../config/geography/countries.json`。
  - `L19`: 模块顶层硬编码 `new Intl.DisplayNames(["zh"], { type: "region" })`。
  - `L161`: 候选列表 `<a href={candidate.evidenceUrl}>` 未做 `HttpUrlSchema` 校验（对比 `L177` 对 `draft.evidenceUrl` 做了严格 `HttpUrlSchema.safeParse` 校验，此处存在校验遗漏）。
- **更优替代方案**: 对 `candidate.evidenceUrl` 同样执行 `safeHref` / `HttpUrlSchema` 校验，消除深层相对路径导入。

### 43. `apps/web/src/components/atlas/AtlasPrecisionStrip.tsx`
- **行数**: `56`
- **职责**: 计算并展示当前岗位集合的最高办公定位精度分布条（楼宇级/街道级/地址级/待定位）及按精度筛选按钮组。
- **真实使用状态**: `ACTIVE`（被 `AtlasWorkspace.tsx` 引用）。
- **目录与命名评判**: 精炼清晰。
- **逻辑 / 算法微瑕（精确 1-based 行号）**:
  - `L17-18`: `counts.unresolved = Math.max(0, (total ?? 0) - grades.size)` 假设 `grades` Map 中所有 `jobId` 都是当前过滤结果 `total` 的子集；若传入的 `buckets` 与 `total` 在分页或异步切换瞬间短暂不同步，`grades.size` 可能大于 `total` 被截断为 `0`，而各分段宽度百分比之和可能超过 `100%`（`L32` 每个非零段还强制 `Math.max(3, ...)`）。
- **更优替代方案**: 使用 `flex-grow` 比例或归一化分母替代固定 `Math.max(3, percent)%` 宽度累加，确保进度条永不溢出。

### 44. `apps/web/src/components/atlas/AtlasPrimarySearchBar.tsx`
- **行数**: `407`
- **职责**: Atlas 顶部主搜索与采集控制台，包含关键词框、全球/中国省市区筛选器、采集新岗位确认弹窗、采集并发与深度下拉菜单、连接异常告警及逐源状态折叠横幅。
- **真实使用状态**: `ACTIVE`（被 `AtlasWorkspace.tsx` 引用）。
- **目录与命名评判**: 合理，但承担了主搜索栏 + 采集确认模态框 + 错误横幅三重职责。
- **逻辑 / 边界 / 性能与多租户缺陷（精确 1-based 行号）**:
  - `L4`: 跨应用相对路径导入 `../../../../job-service/src/dataset-baseline-contract`。
  - `L21-82, L118`: 组件虽使用 `memo` 包装，但 Props 高达 **60 项** 且包含父级渲染生成的 JSX 节点 `countryOptions: ReactNode`（`L33`）及内联回调，`memo` 浅比较几乎每次都失效。
  - `L260`: 直接写入无用户隔离的全局 `localStorage.setItem("better-me:atlas-concurrency", String(val))`。
- **更优替代方案**: 将采集确认弹窗（`L280-312`）与来源错误横幅（`L328-401`）拆为独立兄弟组件；将 `countryOptions` 改为稳定数据列表传入并在内部 `useMemo` 渲染；使用 `privateStorage` 持久化用户偏好。

### 45. `apps/web/src/components/atlas/AtlasQuickFilters.tsx`
- **行数**: `447`
- **职责**: 多维岗位快捷筛选芯片面板（外企视角与控股国分组、企业性质、正编/排外包/混合办公/英文环境/研发中心信号、招聘平台、薪资区间、距家距离、发布时间及关键词规则穿透开关）。
- **真实使用状态**: `ACTIVE`（被 `AtlasWorkspace.tsx` 引用）。
- **目录与命名评判**: 合理。
- **逻辑 / 地域偏置与 i18n 缺陷（精确 1-based 行号）**:
  - `L147-200, L246-270`: 顶层筛选视觉重心强绑定中国大陆求职语境（`"外企视角"`、`"央企 / 国企"`、`"民营 / 私企"`），且 `L246, 320, 337, 354, 392` 多处行标题未经过 `t()` 翻译，英文模式下出现中英混排。
- **更优替代方案**: 将地区特色企业性质筛选抽象为可按区域市场（Region Pack）配置的 Facet Schema，并补全 100% 双语词条。

### 46. `apps/web/src/components/atlas/AtlasReconciliationPanel.tsx`
- **行数**: `166`
- **职责**: 跨来源重复岗位人工查重与归并面板，支持读取疑似重复候选对、左右对比岗位字段冲突、确认合并/拒绝合并以及历史归并决定的影响预览与撤销。
- **真实使用状态**: `ACTIVE`（被 `AtlasWorkspace.tsx` 及 `tests/atlas-reconciliation-panel.test.tsx` 引用）。
- **目录与命名评判**: 合理。
- **逻辑 / 严重性能退化缺陷（精确 1-based 行号）**:
  - `L52, L58, L126, L128`（**大数据集主线程卡死风险**）: `jobs` 对全量 `snapshot.jobs` 执行 `localeCompare(..., "zh")` 排序，随后 `jobOptions` 将全库每一条岗位渲染为 `<option>` 并同时挂载到目标岗位（`L126`）与来源岗位（`L128`）两个原生 `<select>` 中！当深度采集积累 `10,000+` 岗位时，打开面板瞬间同步创建 `20,000+` 个 DOM `<option>` 节点，导致主线程严重卡顿。
- **更优替代方案**: 将全量 `<select>` 替换为带关键词过滤与最多展示前 50 条的轻量异步/本地搜索 Combobox。

### 47. `apps/web/src/components/atlas/AtlasResumeDiscovery.tsx`
- **行数**: `591`
- **职责**: “按简历发现企业官网在招岗位”主交互面板，从当前简历事实库（`FactBase`）提取目标岗位与技能词，调用服务端多引擎官方 ATS 寻岗，提供匹配企业追踪（`BoutiqueWatchlistPanel`）与一键批量收录至地图索引。
- **真实使用状态**: `ACTIVE`（被 `ResumeJobDiscoveryDialog.tsx`、`AtlasWorkspace.tsx` 及 `tests/atlas-resume-discovery.test.tsx` 引用）。
- **目录与命名评判**: 横跨 Resume 与 Atlas 两个领域，当前达到 591 行（逼近 600 行阈值），建议迁入 `domains/atlas/features/official-discovery/` 并将结果卡片列表拆出。
- **逻辑 / 崩溃 / 个人画像硬编码缺陷（精确 1-based 行号）**:
  - `L587`（**同步渲染崩溃风险**）: 在渲染外部线索列表时无 `try/catch` 直接执行 `new URL(lead.url).hostname`，脏 URL 将直接导致整个寻岗弹窗崩溃；且 `L586` `<a href={lead.url}>` 未经 `safeHref` 协议过滤。
  - `L323-336`: 输入框占位符直接写死作者个人简历画像（`"例如：上海"`、`"例如：C#, .NET"`、`"例如：Python, Vue, React"`），偏好复选框硬编码中国外企特定筛选（`"小而美外企"`、`"优先学历友好"`、`"偏好少出差"`），且 `L191, L380` 将“全国”硬编码映射为 `"中国"`。
- **更优替代方案**: 移除个人技术栈与国别硬编码占位符（改为通用角色示例并根据用户当前界面语言/所在国家映射“全国”范围）；使用 `safeHref` 与安全域名解析器处理 `lead.url`。

### 48. `apps/web/src/components/atlas/AtlasReverseOfficePanel.tsx`
- **行数**: `283`
- **职责**: 单岗位办公地址多级反查抽屉面板（JD 正文提取 → 地图 POI 检索 → 公开网页线索），支持在面板内配置/清除本机高德 Web 服务 Key 并将核对通过的候选坐标一键写入岗位索引。
- **真实使用状态**: `ACTIVE`（被 `AtlasAddressEnrichment.tsx` 与 `AtlasJobDetailPane.tsx` 引用）。
- **目录与命名评判**: 合理。
- **逻辑 / 安全缺陷（精确 1-based 行号）**:
  - `L92-93`: `useEffect` 依赖数组仅含 `[job.id, location.id]` 并手动禁用 `react-hooks/exhaustive-deps`；若同一岗位地点在外部完成编辑或切换 `endpoint`/`data` 快照引用，不会重新触发匹配当前快照的反查。
  - `L241, L261`: `candidate.evidenceUrl` 与 `lead.evidenceUrl` 直接渲染进 `<a href=...>`，缺少 `safeHref` / `HttpUrlSchema` 校验。
- **更优替代方案**: 用 `safeHref` 校验反查来源 URL，并将 `endpoint` 纳入重查条件。

### 49. `apps/web/src/components/atlas/AtlasReviewedCardImport.tsx`
- **行数**: `135`
- **职责**: 对浏览器会话采集到的岗位摘要卡片执行人工审阅、预览入库差异、幂等回执核对写入，并在入库后衔接逐岗行政地区核对（懒加载 `AtlasLocationConfirmation`）。
- **真实使用状态**: `ACTIVE`（被 `AtlasWorkspace.tsx` 及 `tests/atlas-reviewed-card-import.test.tsx` 引用）。
- **目录与命名评判**: 合理，幂等写入与回执恢复逻辑严谨。
- **逻辑 / 安全缺陷（精确 1-based 行号）**:
  - `L108, L111, L113`: `<a href={card.url}>`、`<a href={skipped.url}>`、`<a href={conflict.url}>` 未经过 `HttpUrlSchema` / `safeHref` 校验（对比 `AtlasSourceCandidateReview.tsx:123` 对同类外部 URL 做了显式 `HttpUrlSchema.safeParse`）。
- **更优替代方案**: 统一使用 `safeHref` 校验卡片与冲突链接。

### 50. `apps/web/src/components/atlas/AtlasSearchProgress.tsx`
- **行数**: `121`
- **职责**: 展示已配置岗位来源的聚合同步真实进度、已耗时秒表、各来源真实回执统计（原始条数/新增/更新/待核对）及限流或未知结果告警。
- **真实使用状态**: `ACTIVE`（被 `AtlasWorkspace.tsx` 引用）。
- **目录与命名评判**: 合理。
- **逻辑 / 性能微瑕（精确 1-based 行号）**:
  - `L79-85`: `clock` 状态放在 `AtlasSearchProgress` 顶层每秒递增，导致展开逐源明细（`SourceRow` 列表未包裹 `memo`）时整个来源列表每秒重渲染一次。
- **更优替代方案**: 为 `SourceRow` 添加 `memo` 或将每秒刷新的 `clock` 下沉为独立 `<ElapsedSeconds busy={busy} />` 子组件。

### 51. `apps/web/src/components/atlas/AtlasSettingsDialog.tsx`
- **行数**: `88`
- **职责**: 基于原生 `<dialog>` `showModal()` 的通用模态对话框包装器，实现打开焦点接管、关闭时安全恢复触发器焦点（跳过已隐藏或存在其他模态框的场景）、ESC 拦截冒泡及背景遮罩点击关闭。
- **真实使用状态**: `ACTIVE`（被 `AtlasWorkspace.tsx`、`AtlasPrimarySearchBar.tsx`、`AtlasWorkbench.tsx`、`JobSearchConversation.tsx`、`ResumeJobDiscoveryDialog.tsx` 引用）。
- **目录与命名评判**: 已演变为跨领域（Opportunities 对话寻岗、Resume 寻岗弹窗均在使用）的基础 UI Dialog 原语，继续放在 `components/atlas/` 并命名为 `AtlasSettingsDialog` 造成领域反向依赖，应提升至 `components/ui/ModalDialog.tsx`。
- **逻辑 / 原生 DOM 异常风险（精确 1-based 行号）**:
  - `L34`: 直接调用 `dialog.showModal()` 而未前置判断 `if (!dialog.open)`；若外部环境或异常恢复流程中 `<dialog>` 已处于打开态，浏览器会同步抛出 `InvalidStateError: Failed to execute 'showModal' on 'HTMLDialogElement'`。
- **更优替代方案**: 改为 `if (!dialog.open) dialog.showModal()` 并抽入全局共享 UI 基础层。

### 52. `apps/web/src/components/atlas/AtlasSettingsModalBody.tsx`
- **行数**: `199`
- **职责**: 渲染 Atlas 设置对话框的四个分页内容（底图来源切换、本机服务连接凭据、家庭位置参照点设置、企业控股方颜色规则自定义）。
- **真实使用状态**: `ACTIVE`（被 `AtlasWorkspace.tsx` 引用）。
- **目录与命名评判**: 合理。
- **逻辑 / 地域硬编码 / 多租户缺陷（精确 1-based 行号）**:
  - `L11-18, L157-158`（**强上海地域硬编码**）: `HOME_PRESETS` 全部写死上海市内 6 个地标（人民广场、张江高科、徐家汇、陆家嘴、虹桥枢纽、临港新片区），经纬度示例亦写死上海坐标 `31.2304, 121.4737`，对非上海用户毫无用处且暴露个人定制痕迹。
  - `L193-194`: 保存与恢复配色按钮缺少显式 `type="button"`，且直接使用全局未按用户隔离的 `localStorage.setItem(COLOR_KEY, ...)`。
- **更优替代方案**: 将快捷地标改为基于当前选中城市或用户历史搜索地的动态地址搜索框；配色存储接入按 `ownerId` 隔离的 `privateStorage` 并补齐 `type="button"`。

### 53. `apps/web/src/components/atlas/AtlasSourceCandidateReview.tsx`
- **行数**: `144`
- **职责**: 对单个配置来源执行不落库的单页实时预览，按本地过滤范围对记录分类（命中/待核对/已排除），并支持核对后将单岗预填至机会库草稿。
- **真实使用状态**: `ACTIVE`（被 `AtlasWorkspace.tsx` 及 `tests/atlas-source-candidate-review.test.tsx` 引用；注：`AtlasReviewedCardImport.tsx:7` 仅复用了其同名 CSS）。
- **目录与命名评判**: 合理，具备完整的双语 `t()` 支持与 `HttpUrlSchema` 链接校验，代码质量较高。
- **逻辑 / React Key 小瑕疵（精确 1-based 行号）**:
  - `L124`: 过滤后的卡片列表使用原始数组下标 `key={index}`，切换分类筛选时虽能区分，但优先使用 `${record.sourceRecordId ?? record.url}:${index}` 更稳健。
- **更优替代方案**: 使用稳定业务主键组合作为列表 `key`。

### 54. `apps/web/src/components/atlas/AtlasSourcesPanel.tsx`
- **行数**: `312`
- **职责**: 岗位来源全生命周期管理工作台，整合企业官网发现（`CompanyCareersPanel`）、内置来源目录安装（`SourceCatalogPanel`）、单源启停/预览/手动同步、自定义来源 JSON 校验注册及 GitHub 仓库来源发现与抽样提案。
- **真实使用状态**: `ACTIVE`（被 `AtlasWorkspace.tsx` 及 `tests/atlas-sources-panel.test.tsx` 引用）。
- **目录与命名评判**: 合理，但内部集成了 4 个折叠子工作流，后续可按折叠区拆分为子组件。
- **逻辑 / 性能退化与安全缺陷（精确 1-based 行号）**:
  - `L121-145`（**N×4 串行网络请求风暴**）: `installCatalogSources` 在批量安装来源包（如“在华外企精选”20+ 个来源）时，在 `for` 循环体内对**每一个来源**串行执行 `browseSnapshot` → `register` → `loadCatalog` → `browseSnapshot` 并调用 `onSnapshot(snapshot)` 触发整张地图与列表重算！安装 25 个来源会产生 **100 次串行 HTTP 往返与 25 次全量数据集重查询**。
  - `L217, L255, L289, L299`: 直接将 `source.entryUrl`、`record.url`、`candidate.homeUrl`、`sample.url` 放入 `<a href=...>`，未像 `CompanyCareersPanel.tsx` 那样经过 `safeHref` 协议白名单过滤。
- **更优替代方案**: 循环内仅顺序提交 `register`（复用最新返回的 `receipt.revision` 作为下一条的 `expectedRevision`），待整包全部注册完毕后仅在循环外执行 **1 次** `loadCatalog` + `browseSnapshot`；所有外部链接统一经 `safeHref` 过滤。

### 55. `apps/web/src/components/atlas/AtlasToolbarMenu.tsx`
- **行数**: `105`
- **职责**: 基于原生 `<details>`/`<summary>` 与 `useAnimatedPresence` 的带退场动画工具栏下拉披露容器，支持点击外部自动收起、ESC 恢复焦点及 `[data-close-menu]` 委托关闭。
- **真实使用状态**: `ACTIVE`（被 `AtlasWorkspace.tsx` 与 `AtlasPrimarySearchBar.tsx` 引用）。
- **目录与命名评判**: 通用披露 UI 原语，可提升至 `components/ui/DisclosurePopover.tsx` 并与 `AtlasWorkbench.tsx` 内的重复实现合并。
- **逻辑 / 嵌套交互微瑕（精确 1-based 行号）**:
  - `L28-37`: 每个打开的 `AtlasToolbarMenu` 独立在 `document` 注册 `pointerdown` 监听；在 `AtlasPrimarySearchBar.tsx:236-237` 中存在两层 `AtlasToolbarMenu` 嵌套，点击外层空白处时内外监听同时触发状态翻转，虽结果收敛但与 `AtlasWorkbench.tsx:17-138` 的 `WorkbenchPaneMenu` 存在 ~85% 代码重复。
- **更优替代方案**: 抽离统一的 `<AnimatedDetailsMenu>` 基础组件消除重复代码。

### 56. `apps/web/src/components/atlas/AtlasViewControls.tsx`
- **行数**: `28`
- **职责**: 2D 平面视角与 3D 空间视角的分段切换按钮组，利用 DOM `dataset.motion` 区分指针点击动画与键盘瞬时切换以避免额外 React 重渲染。
- **真实使用状态**: `ACTIVE`（被 `AtlasMapToolbar.tsx` 与 `AtlasWorkspace.tsx` 引用）。
- **目录与命名评判**: 精简高效。
- **逻辑 / i18n 缺陷（精确 1-based 行号）**:
  - `L18-24`: `aria-label` 与 `title` 硬编码中文。
- **更优替代方案**: 接入双语翻译参数。

### 57. `apps/web/src/components/atlas/AtlasWorkbench.tsx`
- **行数**: `534`
- **职责**: 三栏自适应可拖拽工作区布局引擎（地图 / 岗位列表 / JD 详情），支持指针拖拽列宽分隔条、行高调整、面板拖拽换位、键盘无障碍微调、预设比例切换及窄屏移动端模态抽屉适配。
- **真实使用状态**: `ACTIVE`（被 `AtlasWorkspace.tsx` 及 `tests/atlas-workbench.test.tsx` 引用）。
- **目录与命名评判**: 交互细节（Pointer Capture、ResizeObserver 防抖、无障碍 ARIA Separator）打磨扎实；作为通用多栏工作台容器可复用于其他 Agent OS 领域模块。
- **逻辑 / 代码重复与多租户缺陷（精确 1-based 行号）**:
  - `L17-138`: 内联定义的 `WorkbenchPaneMenu` 与 `AtlasToolbarMenu.tsx` 重复实现了整套 `<details>` + `useAnimatedPresence` + `pointerdown` 外部关闭逻辑。
  - `L172, L221`: 直接读写未按 `ownerId` 隔离的全局 `localStorage`（`WORKBENCH_LAYOUT_KEY`）。
  - `L203-208`: 窄屏激活时在 `document.body` 上挂载 `{ subtree: true, childList: true, attributes: true }` 的全文档树 `MutationObserver`，每次页面任意 DOM 节点增删都会同步执行 `document.querySelector("dialog[open]:not(.atlas-mobile-detail)")`。
- **更优替代方案**: 复用 `AtlasToolbarMenu`；用轻量全局模态框计数 Context 替代全 `document.body` `subtree` `MutationObserver`；布局偏好接入工作区存储抽象。

### 58. `apps/web/src/components/atlas/AtlasWorkingConditions.tsx`
- **行数**: `21`
- **职责**: 从岗位正文或卡片摘录中提取并披露工时、双休、加班与远程办公原文证据句。
- **真实使用状态**: `ACTIVE`（被 `AtlasJobDetail.tsx` 与 `AtlasLiveHarvestResults.tsx` 引用）。
- **目录与命名评判**: 轻量清晰。
- **逻辑 / 安全与 i18n 缺陷（精确 1-based 行号）**:
  - `L19`: `<a href={sourceUrl} target="_blank" rel="noreferrer">` 未经 `safeHref` 校验且缺少 `noopener`；全组件文案硬编码中文。
- **更优替代方案**: 使用 `safeHref(sourceUrl)` 校验并补齐 `rel="noopener noreferrer"` 与双语文案。

### 59. `apps/web/src/components/atlas/BoutiqueWatchlistPanel.tsx`
- **行数**: `425`
- **职责**: 汇总本轮简历寻岗真实命中的在招企业列表，支持一键将对应 ATS 招聘板加入本机持续关注并实时预览命中数，同时提供手动输入目标企业名或粘贴 Greenhouse/Ashby/Lever/SmartRecruiters 链接实时探测招聘入口。
- **真实使用状态**: `ACTIVE`（被 `AtlasResumeDiscovery.tsx` 引用）。
- **目录与命名评判**: 命名中的 `Boutique` 历史色彩较重（实际已汇总所有官方核验企业而非仅 boutique 小团队），建议重命名为 `MatchedEmployerWatchlistPanel.tsx`。
- **逻辑 / 崩溃与安全缺陷（精确 1-based 行号）**:
  - `L71`（**同步 `useMemo` 崩溃风险**）: `new URL(item.url).hostname` 在 `useMemo` 内无 `try/catch` 直接执行；当候选记录无 `sourceProposal` 且非预设 ATS 链接时，若 `item.url` 格式异常会直接抛错阻断渲染。
  - `L118-169, L179-239`: `registerAndPreviewSource` 与 `probeOrConnectCompany` 发起多步异步网络请求未绑定组件卸载 `AbortController`，关闭弹窗后异步回调仍继续写状态。
  - `L306, L404`: 外部链接 `entry.sampleUrl` 与 `proposal.source.attribution.homepageUrl` 未经 `safeHref` 过滤。
- **更优替代方案**: 引入 `safeHostname` 与 `safeHref`，并为关注/探测请求接入统一的卸载 `AbortController`。

### 60. `apps/web/src/components/atlas/CompanyCareersPanel.tsx`
- **行数**: `123`
- **职责**: 在来源管理面板中按企业名称与可选官网地址发现企业官方招聘入口，先检查网页搜索能力配置，再返回已登记来源匹配或禁用态新来源提案供人工审阅。
- **真实使用状态**: `ACTIVE`（被 `AtlasSourcesPanel.tsx` 及 `tests/company-careers-panel.test.tsx` 引用）。
- **目录与命名评判**: 合理，正确使用了 `safeHref`（`L108, 113, 115`）与会话 `key` 隔离（`L10`），安全实践明显优于同目录早期组件。
- **逻辑 / i18n 缺陷（精确 1-based 行号）**:
  - `L43-121`: 全部状态与表单标签硬编码中文，嵌套在已国际化的父组件 `AtlasSourcesPanel.tsx` 中导致英文模式下语言割裂。
- **更优替代方案**: 接入 `useUiPreferences()` 的 `t()` 保持与 `AtlasSourcesPanel` 一致的双语体验。

### 61. `apps/web/src/components/atlas/HarvestVisualConsent.tsx`
- **行数**: `22`
- **职责**: 采集前检查本机 AI 视觉兜底（Computer Use + 本地 OCR）可用状态，并渲染仅限本轮生效的用户显式勾选授权框。
- **真实使用状态**: `ACTIVE`（被 `AtlasPrimarySearchBar.tsx` 与 `AtlasWorkspace.tsx` 引用）。
- **目录与命名评判**: 合理。
- **逻辑 / 平台与供应商耦合缺陷（精确 1-based 行号）**:
  - `L17, L19, L20`: UI 文本硬编码 `"发送工具搜索页截图至 OpenAI"`、`"当前需要 macOS Vision 和 Swift"` 及具体内部模型名 `"gpt-6.1-sol"`，既将开源桌面 Agent OS 锁死在单一云厂商与 macOS 平台说明上，又在后端切换多模态模型时造成前端披露失实。
- **更优替代方案**: 由 `readHarvestVisualStatus` 接口动态返回当前配置的模型提供方名称、模型 ID、OCR 引擎能力描述与配额上限，前端按服务端真实元数据诚实披露。

### 62. `apps/web/src/components/atlas/JobSourceBadges.tsx`
- **行数**: `90`
- **职责**: 渲染岗位来源平台彩色徽章与独立发布时间披露徽章（严格区分来源发布时间与采集/核验时间，校验安全十六进制色值与安全外链）。
- **真实使用状态**: `ACTIVE`（被 `AtlasJobCardContent.tsx`、`AtlasJobDetail.tsx`、`OpportunityCard3D.tsx`、`OpportunityWorkspace.tsx`、`JdMatchModal.tsx` 等跨领域广泛引用）。
- **目录与命名评判**: 已被 Opportunities 与 JD Match 模块重度依赖，放在 `components/atlas/` 造成跨领域反向耦合，应提升至共享 `components/jobs/JobSourceBadges.tsx` 或 `@better-me/opportunities` UI 层。
- **逻辑 / 脆弱国际化反模式（精确 1-based 行号）**:
  - `L29-46`: `publicationLabel(publication, english: true)` 不是基于结构化时间差生成英文，而是用字符串前缀与正则**反向解析中文文案**（`publication.label.startsWith("今天")`、`publication.label.includes("小时")`、`/^(\d+)/.exec(publication.label)`）拼凑英文翻译！一旦底层 `formatAtlasPublication` 微调中文措辞，英文翻译即静默失效回退为中文。
- **更优替代方案**: 在 `formatAtlasPublication` 中直接接受 `locale` 参数或返回结构化字段 `{ kind: "hoursAgo" | "daysAgo" | "today" | ..., count?: number }` 由视图层格式化。

### 63. `apps/web/src/components/atlas/PlatformAuthHub.tsx`
- **行数**: `465`
- **职责**: 早期版本的招聘平台 Cookie 手工粘贴导入与真实浏览器登录引导面板。
- **真实使用状态**: `UNUSED` / `LEGACY_DUPLICATE`（全仓生产代码 **0 引用**；仅 `tests/platform-auth-hub.test.tsx` 单独挂载测试，生产环境已完全由 `RecruitmentAccountsPanel.tsx` 替代）。
- **目录与命名评判**: 典型已废弃历史重复组件，连同配套死样式在仓库内残留了 465 行维护负担。
- **逻辑 / 定时器泄漏缺陷（精确 1-based 行号）**:
  - `L111-113, L133`: 多处 `setTimeout` 未在卸载时清理；`L420-421` 在 `<textarea>` 上同时绑定相同的 `onChange` 与 `onInput` 导致每次输入双倍触发状态更新。
- **更优替代方案**: 核对 `platform-auth-hub.test.tsx` 覆盖场景已迁移至 `recruitment-accounts-panel.test.tsx` 后，彻底删除 `PlatformAuthHub.tsx` 及其专属测试。

### 64. `apps/web/src/components/atlas/PlatformSearchLinks.tsx`
- **行数**: `162`
- **职责**: 根据当前关键词与省市区筛选生成 8 大商业招聘平台（51job/BOSS/猎聘/智联/LinkedIn/Seek/Indeed/GradConnection）搜索链接、真实 Chrome 打开入口，并嵌入 `PlatformSearchSessionPanel` 单页读取器。
- **真实使用状态**: `ACTIVE`（被 `AtlasWorkspace.tsx` 及 `tests/platform-search-links.test.tsx` 引用）。
- **目录与命名评判**: 合理。
- **逻辑 / 浏览器拦截缺陷（精确 1-based 行号）**:
  - `L66-72, L106`: `openAllSearches` 在单个点击事件循环中对全部可用平台连续同步调用 `window.open(url, "_blank")`（多达 8 次），现代浏览器弹窗拦截器会在打开第 1 个标签页后静默拦截后续全部窗口，且界面无任何被拦截提示。
- **更优替代方案**: 检查 `window.open` 返回值是否为 `null`，若被浏览器拦截则给出明确提示引导用户允许弹窗或优先使用宿主级 `openUrlsInRealChrome`。

### 65. `apps/web/src/components/atlas/PlatformSearchSessionPanel.tsx`
- **行数**: `271`
- **职责**: 操控本机专用受管浏览器会话打开单个招聘平台搜索结果页，支持登录/滑块验证熔断提示、页面加载与网络资源故障诊断（`inspectJdBrowserSession`）以及当前可见卡片（最多 50 张）提取入库。
- **真实使用状态**: `ACTIVE`（被 `PlatformSearchLinks.tsx` 及 `tests/platform-search-session-panel.test.tsx` 引用）。
- **目录与命名评判**: 合理，生命周期取消与人机验证交由用户人工处理的边界（不绕过验证码）严格合规。
- **逻辑 / 安全与状态微瑕（精确 1-based 行号）**:
  - `L55`: 初始默认平台硬编码为 `"liepin"`（猎聘），国际化或海外地区场景下回退逻辑虽有 `requests[0]` 兜底，但每次当 `requests` 包含 `liepin` 时均偏向猎聘。
  - `L262`: `<a href={card.url}>` 未经过 `safeHref` 校验（尽管同行的 `SourcePublicationBadges` 内部做了 `HttpUrlSchema` 校验，此处 `<a>` 直接裸绑 `card.url`）。
- **更优替代方案**: 默认选中 `requests[0]?.provider ?? ""`；对 `L262` 的 `card.url` 同样使用 `safeHref` 守护。

### 66. `apps/web/src/components/atlas/RealChromeLaunchBar.tsx`
- **行数**: `223`
- **职责**: 检测、一键拉起、置顶或重启带独立持久化 Profile 的本机真实 Chrome 调试实例（CDP 接管栏），支持紧凑态与完整态展示。
- **真实使用状态**: `ACTIVE`（被 `PlatformSearchLinks.tsx` 引用）。
- **目录与命名评判**: 合理，但属于跨模块浏览器接管基础设施，适合放在 `components/browser/`。
- **逻辑 / 测试启发式污染生产与异步泄漏缺陷（精确 1-based 行号）**:
  - `L34-38`（**生产环境误判缺陷**）: 挂载时通过 `host.includes("test")` 判断是否为测试环境并直接跳过状态探针！若用户在包含 `"test"` 子串的局域网主机名、内网域名（如 `test.local`、`contest-dev`）下访问，真实 Chrome 状态栏将永久静默失效不刷新。
  - `L43-53, L67, L95`: `pollUntilReady` 循环执行最多 15 次 `setTimeout(450)` + `getRealChromeStatus()`（长达 6.75 秒），无 `AbortSignal` 或卸载标记检查，面板关闭后后台轮询仍持续发起请求并向已卸载组件 `setStatus`。
- **更优替代方案**: 改用显式注入的构建环境常量（如 `import.meta.env.MODE === "test"`）替代脆弱的 `hostname.includes("test")`；为 `pollUntilReady` 传入挂载信号在卸载时立即终止轮询。

### 67. `apps/web/src/components/atlas/RecoverableModule.tsx`
- **行数**: `559`
- **职责**: 全局通用 React ErrorBoundary 与 chunk 加载失败自愈降级外壳，提供故障分类（动态模块网络中断/存储异常/渲染崩溃）、自动重试加载、安全重置局部视图及返回健康工作区引导。
- **真实使用状态**: `ACTIVE`（被 `apps/web/src/App.tsx`、`apps/web/src/main.tsx` 及 `vite.config.ts` 核心入口引用）。
- **目录与命名评判**: **严重目录错位**——作为整个 Desktop Agent OS 的根级容错基础设施（包裹 `App.tsx` 与所有顶层工作区），却放在垂直领域子目录 `components/atlas/RecoverableModule.tsx` 中！
- **逻辑 / 领域文案硬编码污染（精确 1-based 行号）**:
  - `L268, L372, L384`: 通用容错外壳内部硬编码求职/简历专属业务话术（`"核验本机简历与草稿完整性"`、`"返回机会列表"`），当未来挂载非求职类的通用 Agent OS 插件崩溃时会出现文不对题的恢复提示。
- **更优替代方案**: 迁移至 `apps/web/src/app-shell/RecoverableModule.tsx`，将恢复动作与文案改为由宿主通过 Props 注入的插件中立契约。

### 68. `apps/web/src/components/atlas/RecruitmentAccountsPanel.tsx`
- **行数**: `331`
- **职责**: 生产态招聘平台账号会话中心，管理受管浏览器各招聘平台（BOSS/猎聘/智联/51job/LinkedIn 等）的本地持久化登录会话检查、打开交互登录窗口、人工验证恢复及单平台会话清除。
- **真实使用状态**: `ACTIVE`（被 `AtlasWorkspace.tsx` 及 `tests/recruitment-accounts-panel.test.tsx` 引用）。
- **目录与命名评判**: 合理，已完整替代旧版 `PlatformAuthHub.tsx`。
- **逻辑 / 多租户隔离缺陷（精确 1-based 行号）**:
  - `L62-120`: 调用 `/api/recruitment-accounts/*` 管理宿主侧持久化浏览器 Profile 时未携带当前工作区 `ownerId` 上下文，本机切换不同简历主人身份时共用同一套招聘网站 Cookie 登录态，存在账号串用风险。
- **更优替代方案**: 将 `ownerId` 透传至受管浏览器 Profile 隔离层（为不同 Agent OS 用户分配独立 `userDataDir`）。

### 69. `apps/web/src/components/atlas/SourceCatalogPanel.tsx`
- **行数**: `51`
- **职责**: 展示内置已核验公开企业招聘板目录与“在华外企精选（China MNC Pack）”一键整包安装面板。
- **真实使用状态**: `ACTIVE`（被 `AtlasSourcesPanel.tsx` 引用）。
- **目录与命名评判**: 简洁清晰。
- **逻辑 / 个人技术栈偏置与安全微瑕（精确 1-based 行号）**:
  - `L41`: 搜索框 placeholder 硬编码作者个人技术栈 `"例如 C#、.NET、远程、官网…"` / `"For example C#, .NET, remote, official…"`。
  - `L46`: `<a href={entry.evidenceUrls[0]}>` 未处理 `evidenceUrls` 为空数组时的空链接渲染，且未套用 `safeHref`。
- **更优替代方案**: 改用中立行业示例词，并用 `safeHref(entry.evidenceUrls[0])` 条件渲染链接。

### 70. `apps/web/src/components/atlas/geo/.gitattributes`
- **行数**: `6`
- **职责**: 固定 `*.geojson`、`manifest.json`、`build-assets.py` 的 LF 行尾与 `NATURAL-EARTH-LICENSE.md` 的原始字节，保证跨 Windows/POSIX 检出时 SHA-256 哈希可复现。
- **真实使用状态**: `ACTIVE`（Git 检出属性配置，配合 `build-assets.py --verify` 字节校验）。
- **目录与命名评判**: 合理。
- **逻辑 / 工程缺陷（精确 1-based 行号）**:
  - `L2-4`: 未将同目录新增的 `dots-manifest.json` 与 `build-dots.py` 显式列入 `eol=lf` 保护规则（`dots-manifest.json` 同样记录了字节数与 SHA-256）。
- **更优替代方案**: 补充 `dots-manifest.json text eol=lf` 与 `build-dots.py text eol=lf`。

### 71. `apps/web/src/components/atlas/geo/COORDTRANSFORM-LICENSE.md`
- **行数**: `21`
- **职责**: 保留 `wandergis/coordtransform`（GCJ-02 转 WGS84 近似转换算法）的上游 MIT 许可证原文。
- **真实使用状态**: `ACTIVE`（被 `boundary-geometry-normalization.ts` 与 `NOTICE.md:88` 归属引用）。
- **目录与命名评判**: 合理，开源归属清晰。
- **逻辑 / 合规缺陷**: 无代码逻辑缺陷；需随 `atlas-assets.ts` 一并拷贝至构建产物 `/legal/geography/` 目录（当前 `atlas-assets.ts:6-16` 遗漏拷贝该许可证文件！）。
- **更优替代方案**: 将 `COORDTRANSFORM-LICENSE.md` 加入 `ATLAS_PUBLIC_GEOGRAPHY_FILES` 发布白名单。

### 72. `apps/web/src/components/atlas/geo/NATURAL-EARTH-LICENSE.md`
- **行数**: `75`
- **职责**: 保留上游 Natural Earth 向量地图数据集的 Public Domain 原始许可声明文件（由 `build-assets.py` 校验精确 SHA-256）。
- **真实使用状态**: `ACTIVE`（被 `atlas-assets.ts`、`manifest.json:30`、`dots-manifest.json:7` 引用）。
- **目录与命名评判**: 合理。
- **逻辑 / 安全细节（精确 1-based 行号）**:
  - `L3, 19-33, 37, 39`: 上游原始文件内含明文 `http://www.naturalearthdata.com/...` 图片与链接（因 `build-assets.py:274` 强校验原始 SHA-256 不可改动字节），在静态合规页直接渲染 Markdown 时需注意 CSP `img-src` 混合内容拦截。
- **更优替代方案**: 保持原文件只读以通过上游哈希核验，在 HTML 预览层仅以纯文本 `<pre>` 呈现。

### 73. `apps/web/src/components/atlas/geo/NOTICE.md`
- **行数**: `135`
- **职责**: 披露 Atlas 本地地理边界数据的上游来源、拓扑简化误差、显示分组非主权/非雇主归属声明，以及 9 个 DataV 细化行政边界文件的 GCJ-02 归一化说明。
- **真实使用状态**: `ACTIVE`（被 `atlas-assets.ts` 打包进 `/legal/geography/NOTICE.md`）。
- **目录与命名评判**: 文档严谨诚实，明确划定了地理边界不作为雇主归属或办公点坐标的边界。
- **逻辑 / 开源合规核心风险披露（精确 1-based 行号）**:
  - `L50-65, L101-103`: 文档自身明确承认同目录 9 个 DataV 行政边界文件不受 Natural Earth 公有领域许可覆盖，且 **“Their historical redistribution/license provenance remains unrecorded and needs an independent source audit before redistributing them as a boundary dataset”**——在正式开源发布前构成直接的商业地图版权阻断项。
- **更优替代方案**: 用具备明确开放许可（如 OpenStreetMap ODbL + 完整 ODbL 署名，或运行时由用户自配合规行政区划源）的数据替换 9 个无重分发授权的 DataV 静态快照，并同步更新 `NOTICE.md`。

### 74. `apps/web/src/components/atlas/geo/README.md`
- **行数**: `85`
- **职责**: 说明 Natural Earth 两个概略边界文件的体积、Vite `?url` 按需加载方式以及离线构建复现命令。
- **真实使用状态**: `ACTIVE`（被 `atlas-assets.ts` 发布并在构建/分发校验脚本中核查）。
- **目录与命名评判**: 合理。
- **逻辑 / 跨平台文档缺陷（精确 1-based 行号）**:
  - `L58-73`: 构建复现示例仅提供 Windows PowerShell 语法（`$geoTools = ...`、反引号换行），macOS / Linux 开发者无法直接在 `zsh`/`bash` 下复制执行，且缓存路径指向 `.agent-memory/.tmp/`。
- **更优替代方案**: 提供 POSIX shell（macOS/Linux）标准命令或跨平台 npm/Makefile 脚本入口，并将临时构建缓存移至 `node_modules/.cache/` 或系统临时目录。

### 75. `apps/web/src/components/atlas/geo/RENDERER-NOTES.md`
- **行数**: `209`
- **职责**: 早期渲染器选型调研与原型交接文档（对比 `MapLibrePrototype` 与 `ThreePrototype`、记录依赖版本与球面几何校验指标）。
- **真实使用状态**: `LEGACY_PROTOTYPE`（随 `atlas-assets.ts` 被一并打入生产 `/legal/geography/RENDERER-NOTES.md` 静态产物！）。
- **目录与命名评判**: **工程文档混入生产法律合规包**——内部技术选型笔记与代码片段不应放在 `src/components/atlas/geo/` 并随客户端构建发布到线上 `/legal/geography/`。
- **逻辑 / 文档过期缺陷（精确 1-based 行号）**:
  - `L5-16`: 仍将已废弃零引用的 `ThreePrototype.tsx` 描述为并列活跃渲染方案，且完全未提及后来实际落地的第三套引擎 `map3d/CesiumAtlas.tsx`。
- **更优替代方案**: 将架构选型记录迁入仓库 `docs/adr/`，并从 `atlas-assets.ts` 的生产发布文件列表中移除。

### 76. `apps/web/src/components/atlas/geo/beijing-districts.geojson`
- **行数**: `1`（单行压缩 JSON，约 `98.7 KB`，16 个 `MultiPolygon` 区级要素）
- **职责**: 北京市 16 个市辖区细化边界数据（源自阿里云 DataV `110000_full.json`，原始坐标为 GCJ-02，运行时经 `admin-boundary-service.ts` 归一化至 WGS84）。
- **真实使用状态**: `ACTIVE`（被 `admin-boundary-service.ts:165-166` 动态 `?url` 引用及 `tests/admin-boundary-alignment.test.ts:34` 校验）。
- **目录与命名评判**: 仅硬编码内置京沪粤苏浙少数省市，目录混杂公有领域全球数据与局部商业快照。
- **逻辑 / 开源合规缺陷（精确 1-based 行号）**:
  - `L1`: 原始坐标为加密偏移坐标系 GCJ-02（若脱离 `admin-boundary-service` 直接消费会产生约 300–500 米偏移），且无上游开源重分发许可证（见 `NOTICE.md:101-103`）。
- **更优替代方案**: 抽离为可选的外部区域地图扩展包（Region Boundary Pack）或改用明确开放许可的 WGS84 边界源。

### 77. `apps/web/src/components/atlas/geo/beijing-official-boundary.geojson`
- **行数**: `1`（单行压缩 JSON，约 `31.0 KB`，1 个 `MultiPolygon` 市域外轮廓要素）
- **职责**: 北京市市级外轮廓边界（源自阿里云 DataV `110000.json`，GCJ-02）。
- **真实使用状态**: `ACTIVE`（被 `admin-boundary-service.ts:88-89` 与 `tests/admin-boundary-alignment.test.ts:30` 引用）。
- **目录与命名评判**: 文件名含 `official` 易产生“官方标准测绘认证地图”误导（连 `NOTICE.md:51-52` 都不得不专门辟谣文件名中的 `official` 不代表官方认证）。
- **逻辑 / 开源合规缺陷（精确 1-based 行号）**:
  - `L1`: 同属无重分发许可记录的 DataV GCJ-02 快照，且与 `beijing-districts.geojson` 外轮廓存在静态冗余。
- **更优替代方案**: 移除误导性的 `official` 命名，统一由开放许可的 WGS84 拓扑数据源按需派生外轮廓。

### 78. `apps/web/src/components/atlas/geo/build-assets.py`
- **行数**: `315`
- **职责**: 确定性地理边界构建与离线校验脚本，从固定 commit 的 Natural Earth 原始文件生成 `world-countries-110m.geojson`、`china-provinces-10m.geojson` 与 `manifest.json`，强制验证环闭合、逆时针/顺时针绕序、GEOS 拓扑合法性及 SHA-256。
- **真实使用状态**: `ACTIVE`（离线资产构建器，且被 `atlas-assets.ts` 作为可复现审计证据随包发布）。
- **目录与命名评判**: 构建脚本直接放在前端 `src/` 组件树内（并被拷贝至前端构建产物 `dist/legal/geography/build-assets.py`），建议迁至 `scripts/geo/build-assets.py`。
- **逻辑 / 可复现性锁死过严缺陷（精确 1-based 行号）**:
  - `L50-54`: `versions()` 硬编码精确锁死 `{"numpy": "2.2.6", "shapely": "2.1.2", "geos": "3.13.1"}`，哪怕小补丁升级（如 `numpy 2.2.7` 或不同 Linux 发行版自带 `geos 3.13.2`）也会在 `--verify` 只读哈希校验阶段直接抛 `ValueError` 中止！
- **更优替代方案**: `--verify` 模式仅做 SHA-256 与纯 Python 环闭合校验，不强制要求与构建期完全一致的 C 扩展小版本号；仅在重生成 `--check`/构建模式锁定工具链版本。

### 79. `apps/web/src/components/atlas/geo/build-dots.py`
- **行数**: `56`
- **职责**: 纯标准库构建脚本，对 `world-countries-110m.geojson` 按纬度自适应经度步长执行射线法点在多边形内采样，生成装饰性地球陆地点阵 `world-land-dots.geojson` 与 `dots-manifest.json`。
- **真实使用状态**: `ACTIVE`（离线资产构建脚本，被 `atlas-assets.ts` 引用）。
- **目录与命名评判**: 建议迁至 `scripts/geo/build-dots.py`。
- **逻辑 / 几何边界微瑕（精确 1-based 行号）**:
  - `L16-25, L44`: 平面射线法 `contains` 未处理跨 ±180° 反子午线（Antimeridian）闭合边与极点退化情形（虽 `L38` 将纬度裁剪在 `[-56, 83]` 规避了南极洲，但紧贴 180° 经线的斐济/楚科奇半岛区域易出现边界列采样漏点）；且未像 `build-assets.py` 那样提供 `--check` 无写入校验参数（运行即直接覆写工作区文件 `L49, 51`）。
- **更优替代方案**: 增加 `--check` / `--verify` 只读校验模式，避免审计脚本直接改写源码树。

### 80. `apps/web/src/components/atlas/geo/china-provinces-10m.geojson`
- **行数**: `1`（单行压缩 JSON，约 `571.3 KB`，34 个省/特区显示分组要素，25,465 个坐标点）
- **职责**: 国内视图离线省域概略边界与 3D 省界底板数据源（派生自 Natural Earth 1:10m Public Domain 数据，WGS84）。
- **真实使用状态**: `ACTIVE`（被 `prototypes/types.ts:159`、`admin-boundary-service.ts`、`atlas-assets.ts` 引用）。
- **目录与命名评判**: 合理，通过 `?url` 异步加载未打入首屏主 JS 包。
- **逻辑 / 体积优化空间（精确 1-based 行号）**:
  - `L1`: 原始文本 GeoJSON 达 `571 KB`，坐标保留完整双精度小数位（如 `15–16` 位有效数字），远超 1:10m 概略图与 `0.02°` 简化容差的实际物理精度（6 位小数已达 `0.11` 米级），多占用了约 35% 静态体积与 JSON 解析耗时。
- **更优替代方案**: 在 `build-assets.py` 中将输出坐标量化至小数点后 6 位（或采用 TopoJSON / FlatGeobuf 二进制编码），体积可缩减约 40%–65%。

### 81. `apps/web/src/components/atlas/geo/chongqing-official-boundary.geojson`
- **行数**: `1`（单行压缩 JSON，约 `43.1 KB`，1 个 `MultiPolygon` 要素）
- **职责**: 重庆市市域细化边界（源自阿里云 DataV `500000.json`，GCJ-02）。
- **真实使用状态**: `ACTIVE`（被 `admin-boundary-service.ts:106-107` 与 `tests/admin-boundary-alignment.test.ts:32` 引用）。
- **目录与命名评判**: 命名含误导性 `official`，且仅覆盖 4 个直辖市而缺失其余省会城市。
- **逻辑 / 开源合规缺陷（精确 1-based 行号）**:
  - `L1`: 无开源重分发授权的 DataV GCJ-02 快照（见 `NOTICE.md:59, 101-103`）。
- **更优替代方案**: 替换为具备明确开放许可的 WGS84 边界包或按需在线服务。

### 82. `apps/web/src/components/atlas/geo/dots-manifest.json`
- **行数**: `20`
- **职责**: 记录 `world-land-dots.geojson` 的上游源哈希、采样网格参数、点数（9,016 点）与输出文件 SHA-256。
- **真实使用状态**: `ACTIVE`（被 `atlas-assets.ts`、`scripts/check-atlas-distribution.mjs`、`scripts/check-docker.mjs` 校验引用）。
- **目录与命名评判**: 合理。
- **逻辑 / 一致性微瑕（精确 1-based 行号）**:
  - `L1-20`: 与同目录 `manifest.json` 分裂为两套独立清单格式，未记录生成脚本 `build-dots.py` 自身的 `scriptSha256`。
- **更优替代方案**: 合并入统一的 `manifest.json` `assets[]` 列表统一校验。

### 83. `apps/web/src/components/atlas/geo/guangdong-cities.geojson`
- **行数**: `1`（单行压缩 JSON，约 `188.4 KB`，21 个地级市 `MultiPolygon` 要素）
- **职责**: 广东省 21 个地级市行政边界（源自阿里云 DataV `440000_full.json`，GCJ-02）。
- **真实使用状态**: `ACTIVE`（被 `admin-boundary-service.ts:174-175` 与 `tests/admin-boundary-alignment.test.ts:35` 引用）。
- **目录与命名评判**: 选择性硬编码江浙粤京沪津渝局部省市，缺乏全国/全球一致性。
- **逻辑 / 开源合规缺陷（精确 1-based 行号）**:
  - `L1`: 无开源重分发许可证的 DataV GCJ-02 商业派生数据（见 `NOTICE.md:62, 101-103`）。
- **更优替代方案**: 剥离出核心开源仓库，改由可插拔区域边界数据源提供。

### 84. `apps/web/src/components/atlas/geo/jiangsu-cities.geojson`
- **行数**: `1`（单行压缩 JSON，约 `95.3 KB`，13 个地级市 `MultiPolygon` 要素）
- **职责**: 江苏省 13 个地级市行政边界（源自阿里云 DataV `320000_full.json`，GCJ-02）。
- **真实使用状态**: `ACTIVE`（被 `admin-boundary-service.ts:183-184` 与 `tests/admin-boundary-alignment.test.ts:36` 引用）。
- **目录与命名评判**: 同属局部硬编码省市静态快照。
- **逻辑 / 开源合规缺陷（精确 1-based 行号）**:
  - `L1`: 无开源重分发许可证的 DataV GCJ-02 数据（见 `NOTICE.md:63, 101-103`）。
- **更优替代方案**: 剥离出核心开源仓库，统一走开放许可边界源。

### 85. `apps/web/src/components/atlas/geo/manifest.json`
- **行数**: `332`
- **职责**: Natural Earth 离线概略边界（全球 110m 与中国省域 10m）的可复现构建审计清单，记录上游 commit、SHA-256、USA/SDN 自相交修复详情及各省简化面积相对变化率。
- **真实使用状态**: `ACTIVE`（被 `atlas-assets.ts`、`runtime-gateway.ts`、`jd-managed-browser-proxy.ts` 及构建校验脚本引用）。
- **目录与命名评判**: 审计元数据详尽规范。
- **逻辑 / 覆盖盲区缺陷（精确 1-based 行号）**:
  - `L49-331`: `assets` 数组仅纳管了 2 个 Natural Earth 文件，同目录下另外 10 个实际随前端打包分发的 `.geojson` 文件（`world-land-dots` + 9 个 DataV 省市区文件）完全游离于 `manifest.json` 的哈希与几何拓扑校验之外。
- **更优替代方案**: 将所有保留在仓库内的静态地理资产统一纳入单一 `manifest.json` 哈希与许可证门禁核验。

### 86. `apps/web/src/components/atlas/geo/requirements-build.txt`
- **行数**: `3`
- **职责**: 声明离线地理边界构建脚本所需的 Python 构建期依赖版本（`numpy==2.2.6`、`shapely==2.1.2`）。
- **真实使用状态**: `ACTIVE`（离线重建依赖声明，且被 `atlas-assets.ts` 拷贝发布）。
- **目录与命名评判**: 不应随 Web 静态产物发布至客户端 `/legal/geography/requirements-build.txt`，建议随 `build-assets.py` 迁至 `scripts/geo/`。
- **逻辑 / 供应链固定细节（精确 1-based 行号）**:
  - `L2-3`: 未使用 `--require-hashes` 锁定 wheel SHA-256。
- **更优替代方案**: 迁至 `scripts/geo/` 并补充锁哈希文件。

### 87. `apps/web/src/components/atlas/geo/shanghai-districts.geojson`
- **行数**: `1`（单行压缩 JSON，约 `81.3 KB`，16 个市辖区 `MultiPolygon` 要素）
- **职责**: 上海市 16 个市辖区细化边界（源自阿里云 DataV `310000_full.json`，GCJ-02）。
- **真实使用状态**: `ACTIVE`（被 `admin-boundary-service.ts:156-157` 与 `tests/admin-boundary-alignment.test.ts:33, 70` 引用）。
- **目录与命名评判**: 局部城市硬编码资产。
- **逻辑 / 开源合规缺陷（精确 1-based 行号）**:
  - `L1`: 无开源重分发授权的 DataV GCJ-02 快照（见 `NOTICE.md:60, 101-103`）。
- **更优替代方案**: 改用开放许可 WGS84 数据源或外部按需边界包。

### 88. `apps/web/src/components/atlas/geo/shanghai-official-boundary.geojson`
- **行数**: `3277`（约 `69.1 KB`，1 个上海市外轮廓 `MultiPolygon` 要素，807 个顶点）
- **职责**: 上海市市域外轮廓边界数据（源自阿里云 DataV `310000.json`，GCJ-02，供 `admin-boundary-service.ts` 在选中上海时高亮外边界）。
- **真实使用状态**: `ACTIVE`（被 `admin-boundary-service.ts:79-80`、`tests/admin-boundary-alignment.test.ts:29`、`tests/ui-lab/map-alignment.tsx:7` 引用）。
- **大文件拆分与外置瘦身方案（>=600 行具象治理方案）**:
  1. **开源合规剥离与按需外置**：将该文件连同其余 8 个无重分发许可的 DataV 边界快照从 `apps/web/src/` 核心源码树中移出，替换为构建于开放许可数据源（如 OpenStreetMap ODbL）的独立可选包 `@better-me/geo-pack-cn-cities` 或运行时按需远程瓦片/GeoJSON 服务。
  2. **序列化格式统一与去重**：若作为开放许可替换件保留，应与同目录其他 `.geojson` 一致采用单行紧凑序列化（从 `3,277` 行缩减为 `1` 行，体积减少约 42% 缩进空白字节），或直接运行时对 `shanghai-districts.geojson` 外环合并派生，消除同一城市维护两份独立边界文件的冗余（`L1-3277`）。
- **目录与命名评判**: 同目录 12 个 `.geojson` 中唯独上海这一份被缩进格式化为 3,277 行且末尾缺少换行符（`L3277`），再次印证仓库早期围绕上海手工打补丁的痕迹，且 `official` 命名具有误导性。
- **逻辑 / 开源合规与格式缺陷（精确 1-based 行号）**:
  - `L1-3277`: 原始坐标为未转换的 GCJ-02（如首顶点 `L32-33` `[121.153743, 31.276646]` 相对 WGS84 偏移约 482 米），且缺失开源重分发授权（`NOTICE.md:56, 69-72, 101-103`）；文件末尾无换行符违背 `.gitattributes` 规范。
- **更优替代方案**: 用开放许可的紧凑 WGS84/TopoJSON 资产替换并移出前端组件源码目录。

### 89. `apps/web/src/components/atlas/geo/tianjin-official-boundary.geojson`
- **行数**: `1`（单行压缩 JSON，约 `27.4 KB`，1 个 `Polygon` 要素）
- **职责**: 天津市市域外轮廓边界（源自阿里云 DataV `120000.json`，GCJ-02）。
- **真实使用状态**: `ACTIVE`（被 `admin-boundary-service.ts:97-98` 与 `tests/admin-boundary-alignment.test.ts:31` 引用）。
- **目录与命名评判**: 命名含误导性 `official`。
- **逻辑 / 开源合规缺陷（精确 1-based 行号）**:
  - `L1`: 无开源重分发授权的 DataV GCJ-02 快照（见 `NOTICE.md:58, 101-103`）。
- **更优替代方案**: 替换为具备明确开放许可的 WGS84 边界源。

### 90. `apps/web/src/components/atlas/geo/world-countries-110m.geojson`
- **行数**: `1`（单行压缩 JSON，约 `270.1 KB`，177 个国家/地区要素，10,659 个坐标点）
- **职责**: 全球视图离线陆地与国界概略底图资产（派生自 Natural Earth 1:110m Public Domain 数据，WGS84）。
- **真实使用状态**: `ACTIVE`（被 `prototypes/types.ts:158`、`atlas-assets.ts`、`build-dots.py:12` 引用）。
- **目录与命名评判**: 合理，许可合规（Public Domain）且通过动态 `?url` 按需加载。
- **逻辑 / 体积优化空间（精确 1-based 行号）**:
  - `L1`: 1:110m 宏观概略图保留了 15 位双精度浮点小数文本，量化至 5 位小数或转为 TopoJSON 可在不损失任何肉眼可见精度的前提下缩减约 45% 体积。
- **更优替代方案**: 在 `build-assets.py` 输出时量化坐标精度至 5–6 位小数。

### 91. `apps/web/src/components/atlas/geo/world-land-dots.geojson`
- **行数**: `1`（单行压缩 JSON，约 `154.2 KB`，单要素 `MultiPoint` 含 9,016 个装饰陆地采样点）
- **职责**: 为 `MapLibrePrototype` 全球球面视图提供装饰性点阵陆地遮罩（Public Domain 派生，WGS84）。
- **真实使用状态**: `ACTIVE`（被 `MapLibrePrototype.tsx`、`atlas-assets.ts`、`dots-manifest.json` 引用）。
- **目录与命名评判**: 合理。
- **逻辑 / 传输效率优化空间（精确 1-based 行号）**:
  - `L1`: 9,016 个纯二维 `[lon, lat]` 坐标以冗长 JSON 文本存储占用了 `154.2 KB`；若编码为紧凑 `Float32Array` 二进制资产或在前端 Web Worker 内由已加载的 `world-countries-110m.geojson` 派生，仅需 `72 KB`（压缩后 <25 KB）甚至零额外下载。
- **更优替代方案**: 由已在客户端加载的 `world-countries-110m.geojson` 在 Worker 中按需生成或转为紧凑二进制坐标流。

### 92. `apps/web/src/components/atlas/geo/zhejiang-cities.geojson`
- **行数**: `1`（单行压缩 JSON，约 `117.6 KB`，11 个地级市 `MultiPolygon` 要素）
- **职责**: 浙江省 11 个地级市行政边界（源自阿里云 DataV `330000_full.json`，GCJ-02）。
- **真实使用状态**: `ACTIVE`（被 `admin-boundary-service.ts:192-193` 与 `tests/admin-boundary-alignment.test.ts:37` 引用）。
- **目录与命名评判**: 同属长三角/珠三角局部硬编码快照。
- **逻辑 / 开源合规缺陷（精确 1-based 行号）**:
  - `L1`: 无开源重分发许可证的 DataV GCJ-02 数据（见 `NOTICE.md:64, 101-103`）。
- **更优替代方案**: 剥离出核心仓库，接入开放许可边界扩展机制。

### 93. `apps/web/src/components/atlas/map3d/CesiumAtlas.tsx`
- **行数**: `120`
- **职责**: Cesium 3D 数字地球的 React 包装器组件，挂载容器 DOM、异步初始化 `createCesiumAtlasRuntime`、渲染画质档位（节电/均衡/高画质）与实景 3D Tiles 表面模式切换控件，并在卸载时销毁 WebGL Viewer。
- **真实使用状态**: `ACTIVE`（被 `AtlasMapViewport.tsx` 动态 `lazy` 导入及 `tests/cesium-atlas.test.tsx` 引用）。
- **目录与命名评判**: 位于 `components/atlas/map3d/` 结构清晰。
- **逻辑 / 高频全量同步性能缺陷（精确 1-based 行号）**:
  - `L56`（**无差别全量重同步**）: `useEffect(() => { runtime.current?.update(props); }, [props])` 将整个组件参数解构对象 `props` 作为依赖；父组件 `AtlasMapViewport` / `AtlasWorkspace` 任意无关状态更新（如输入搜索框、采集秒表跳动）都会产生新 `props` 引用，导致每次 React 渲染都调用 `runtime.update(props)` 全量遍历重建广告牌与图层。
  - `L64-116`: 3D 表面与画质控制条文案全部硬编码中文。
- **更优替代方案**: 将 `runtime.update` 按稳定切片（`buckets`、`selectedJobId`、`commuteOverlay`、`userLocation`、`quality`）拆分为独立细粒度 `useEffect`，并接入双语翻译。

### 94. `apps/web/src/components/atlas/map3d/boundary-lines.ts`
- **行数**: `12`
- **职责**: 将 GeoJSON `Polygon` / `MultiPolygon` 坐标环提取扁平化为供 Cesium 折线集合渲染的闭合经纬度环数组。
- **真实使用状态**: `ACTIVE`（被 `cesium-runtime.ts:7` 引用）。
- **目录与命名评判**: 纯几何转换小工具，合理。
- **逻辑 / 健壮性微瑕（精确 1-based 行号）**:
  - `L4-10`: 未过滤单点或少于 2 个合法有限数值顶点的退化环，若传入异常边界坐标会导致下游 `Cesium.Cartesian3.fromDegreesArray` 抛错。
- **更优替代方案**: 增加 `ring.length >= 2` 与 `Number.isFinite` 顶点守护。

### 95. `apps/web/src/components/atlas/map3d/cesium-runtime.ts`
- **行数**: `783`
- **职责**: Cesium 3D 地球核心命令式运行时，管理 `Viewer` 创建与销毁、按需渲染帧率与分辨率缩放、Google Photorealistic 3D Tiles / OSM 白模加载、岗位桶广告牌与标签集合、周边企业/用户定位点、通勤路线与等时圈折线集合、行政边界高亮及相机飞行与点击拾取。
- **真实使用状态**: `ACTIVE`（被 `CesiumAtlas.tsx`、`AtlasMapViewport.tsx` 及 `tests/cesium-runtime.test.ts` 引用）。
- **大文件拆分方案（>=600 行具象拆解）**:
  1. `atlas/map3d/cesium-viewer-lifecycle.ts`（~310 行）：保留 Cesium `Viewer` 初始化、画质档位自适应、3D Tiles/OSM 表面切换、相机飞行控制与安全 `destroy()`（原 `L60-159, L400-480, L529-783`）。
  2. `atlas/map3d/cesium-data-primitives.ts`（~310 行）：抽离岗位桶图标纹理生成、`BillboardCollection` / `LabelCollection`、用户定位、周边企业及通勤/等时圈/房源折线图元同步与显式材质释放（原 `L16-58, L160-398`）。
  3. `atlas/map3d/cesium-boundary-and-picking.ts`（~165 行）：抽离全球/省市区边界线构建、`ScreenSpaceEventHandler` 点击拾取与逆地理联动（原 `L481-528, L581-618`）。
- **目录与命名评判**: 位于 `map3d/` 合理，但单个闭包函数 `createCesiumAtlasRuntime` 长达 720 行，内部可变状态过多，需按生命周期、数据图元与拾取拆解。
- **逻辑 / WebGL 显存泄漏 / 行为不一致缺陷（精确 1-based 行号）**:
  - `L252, L373`（**P1 WebGL `Cesium.Material` 显存泄漏**）: `syncCommuteAndHousing` 每次执行先调用 `commutePolylines.removeAll()`（`L214`）与 `isochronePolylines.removeAll()`（`L347`），随后在循环中反复调用 `C.Material.fromType("Color", { color: ... })` 创建全新 WebGL 材质实例。在 Cesium 引擎中，`PolylineCollection.removeAll()` **不会销毁（destroy）**折线挂载的 `Material` 对象，导致每次切换岗位、拖动等时圈或父级重绘都会在 WebGL 上下文中残留未释放的着色器材质与纹理资源！
  - `L485-502`（**2D/3D 地图选点行为不一致**）: 3D 模式下点击地球选点仅调用 `onPickMapCoordinate({ longitude, latitude, isEnrichment: false })` 并退出，未像 2D `MapLibrePrototype.tsx:2822-2835` 那样发起 `requestReverseGeocode` 回传 `isEnrichment: true` 的街道/行政区名称，导致在 3D 地球上手工点选的家庭锚点永远缺失街道名标签。
  - `L479, L628`: 全球默认相机回退经纬度硬编码为 `(105, 28)`（中国中心视角）。
- **更优替代方案**: 在调用 `removeAll()` 前遍历集合显式调用 `polyline.material?.destroy()`（或按色值复用缓存的 `Material` 实例并在 `viewer.destroy()` 时统一销毁）；抽取 2D/3D 共享的选点逆地理编码包装器；全球视图初始相机支持按用户时区/上次视野自适应。

### 96. `apps/web/src/components/atlas/map3d/config.ts`
- **行数**: `46`
- **职责**: 定义 Cesium 静态资源根路径常量 `CESIUM_STATIC_BASE_URL`、画质档位参数（分辨率缩放比、MSAA、最大屏幕空间误差）及 Google 3D Tiles 端点校验配置。
- **真实使用状态**: `ACTIVE`（被 `vite.config.ts`、`CesiumAtlas.tsx`、`cesium-runtime.ts`、`AtlasSkillConstellation.tsx`、`CareerPrivacyLocalPanel.tsx` 引用）。
- **目录与命名评判**: 因同时被技能星图 `AtlasSkillConstellation` 与隐私面板引用，更适合作为通用 `lib/cesium/config.ts`。
- **逻辑 / 配置细节（精确 1-based 行号）**:
  - `L8`: `CESIUM_STATIC_BASE_URL = "/__better-me/cesium"` 使用根绝对路径，若应用部署在非根子路径（如 GitHub Pages `/better-me/`）且未同步改写 `import.meta.env.BASE_URL` 前缀，会导致 Cesium Worker/Assets 404。
- **更优替代方案**: 在浏览器侧拼接 `import.meta.env.BASE_URL` 构造静态资源基准路径。

### 97. `apps/web/src/components/atlas/map3d/map3d.css`
- **行数**: `554`
- **职责**: 定义 Cesium 3D 视口容器、顶部表面/画质胶囊浮层、3D Tiles API Key 配置抽屉、地球加载骨架及无 WebGL 降级横幅样式。
- **真实使用状态**: `ACTIVE`（被 `AtlasMapViewport.tsx`、`AtlasSkillConstellation.tsx`、`lib/skill-constellation/cesium-scene.ts` 引用）。
- **目录与命名评判**: 跨 Job Atlas 与 Skill Constellation 复用的 Cesium 样式表，建议将共享控件与星图专用样式解耦。
- **逻辑 / 样式细节（精确 1-based 行号）**:
  - `L14-38, L210-265`: 部分浮层使用固定高层级 `z-index` 与硬编码深色玻璃背景色值，浅色主题下与局部亮底地图叠加时边缘对比度偏弱。
- **更优替代方案**: 统一绑定工作区设计系统的 `--atlas-surface-*` 语义玻璃令牌与统一层叠上下文变量。

### 98. `apps/web/src/components/atlas/map3d/scene-model.ts`
- **行数**: `114`
- **职责**: 将 `MapBucket[]` 纯函数映射为 Cesium 3D 场景所需的标记视图模型（`CesiumBucketMarker`），计算对数缩放像素尺寸、控股方主色、选中态高亮与相机包络矩形。
- **真实使用状态**: `ACTIVE`（被 `cesium-runtime.ts`、`CesiumAtlas.tsx` 及 `tests/cesium-scene-model.test.ts` 引用）。
- **目录与命名评判**: 纯数据变换层与命令式 WebGL 运行时分离良好，设计干净。
- **逻辑 / 国际日期变更线边界缺陷（精确 1-based 行号）**:
  - `L88-108`: `computeCameraBounds` 直接对所有点经度取算术 `Math.min(west, lon)` 与 `Math.max(east, lon)`；当跨太平洋岗位同时分布在东经（如东京 `139°E`）与西经（如旧金山 `-122°W`）时，包围盒会反向横跨整个欧亚非大陆（`-122°` 至 `+139°`）而非最短太平洋弧段。
- **更优替代方案**: 计算经度最大空白间隔（Antimeridian-aware minimal longitudinal span）以生成跨日界线最优相机包络框。


---

## Batch 3 阶段总结：Opportunities 机会管道、JD 匹配双轨组件、来源预填与 `opportunities.css`（15 文件，11,672 行）

### 一、子模块架构与关键发现总览
1. **`FactBase` ↔ `localStorage` ↔ `SQLite` 三套存储割裂与 `localStorage` 4MB 单体瓶颈**:
   - 机会管道（`apps/web/src/lib/opportunities.ts`）将最多 `2,000` 个岗位、每个岗位最多 `30` 份完整简历 Markdown 快照与 `1,200` 份历史 JD 快照全部序列化进**单个同步 `window.localStorage` 键值**（`betterme.opportunities.v1`，上限设为 `4 MB` `L136`）。主流浏览器同源 `localStorage` 总配额仅约 `5 MB`（UTF-16 约 250 万字符），且每次修改跟进备注或切换阶段都会在主线程执行全库校验 `parseLibrary` + `structuredClone` + `JSON.stringify(..., null, 2)`（`L603-621`），与 Resume 域的 IndexedDB/SQLite 文档库及 Atlas 域的 `job-service` SQLite 索引形成**三套互无外键事务约束的孤岛存储**。
   - **多租户跨标签页伪冲突锁死**：`OpportunityWorkspace.tsx:374-379` 监听 `window.addEventListener("storage")` 时仅判断 `event.key?.includes("opportunit")`，未校验是否属于当前 `ownerId` 的 `privateKey(OPPORTUNITY_STORAGE_KEY)`；同浏览器另一标签页的不同账号保存机会库时，会误将当前账号工作区锁死为 `conflict = true`。
2. **P0 虚拟滚动类名拼写错位导致 >30 岗位严重裁切/重叠 Bug**:
   - `OpportunityWorkspace.tsx:107` 测量卡片真实高度时查询 `listEl.querySelector(".opportunity-card-3d, [data-opportunity-card]")`；然而 `OpportunityCard3D.tsx:198` 实际渲染的类名是 **`.opportunity-3d-card`**（词序颠倒，且无 `data-opportunity-card` 属性）！这导致 `sampleCard` **永远为 `null`**，虚拟列表行步长永远回退至硬编码 `248px`（`L111`），而 `opportunities.css:718, 812, 835` 定义的卡片最小高度为 **`336px` + `18px` 间距 = `354px`**——当机会数超过 30 条激活虚拟化时，每行产生 **106px 累积偏移误差**，引发严重的滚动条跳变与卡片截断。
3. **P0 生产源码泄漏作者私人教育/项目履历与双语合并丢数据 Bug**:
   - `ImportSourceReview.tsx:79, 119` 在生产组件注释与解析分支旁直接写死作者真实院校专业（`"江苏电子信息职业学院 大专 电子信息工程技术 2020-2023"`）与个人项目名（`"面向工业现场的开源 AI Agent 工作台"`、`"AI Decision Intelligence Platform（InvestBrain）"`）；`JdMatchModal.tsx:104-115` 的 `SAMPLE_JD` 写死作者目标的 `.NET / C# RCS/WCS AGV 工业软件研发` 岗位。
   - `ImportSourceReview.tsx:26-35` 合并 PDF 断行时仅拼接 `text.zh` 并直接丢弃第二行的英文 `claim.text.en`；`L150-185, 204` 将所有未识别行一律塞入硬编码起始日 `"2024-01"` 的 `"补充项目经历"` 后直接清空 `unparsedLines: []`，造成不可逆的导入信息误归类与丢失。
4. **JD 匹配双轨分裂（`JdMatchDrawer.tsx` 1,935 行 vs `JdMatchModal.tsx` 1,288 行）与暗色模式破相**:
   - 仓库并存两套重度重叠（合计 **3,223 行**）的 JD 匹配组件：`JdMatchModal` 走统一内核任务客户端 `defaultJdMatchTaskClient.report`，而 `JdMatchDrawer` 却混用旧版 `startJdMatch` 与绕过统一路由记账的 `sendAgentChat`（`L369`，与自身顶部 `L509` 声称“模型请求仍只走统一任务”自相矛盾），还在 `L1745` 硬编码不知所云的内部文案 `"⚡️ vork Metal 光追"`，且内部大量写死 `bg-white text-slate-900` 导致暗色主题全面失配。
5. **强制东八区（`Asia/Shanghai` / 北京时间）时间解释破坏全球化桌面产品基准**:
   - `opportunities.ts:177-217`、`OpportunityWorkspace.tsx:280, 741-742`、`OpportunityEventReview.tsx:134`、`JdMatchModal.tsx:1050` 将所有 `<input type="datetime-local">` 无时区输入强制拼接 `+08:00` 按北京时间解析。非东八区用户录入本地面试/跟进时间会产生数小时至半天的静默时差错位。
6. **`opportunities.css`（4,202 行）选择器特异性军备竞赛与规则自相矛盾**:
   - 为覆盖遗留全局 `theme.css`，全文件十余处堆砌 `html[data-theme] .opportunity-workspace.opportunity-workspace ...` 与 `!important`；`L186-188` 的 `button:disabled { opacity: 1 !important }` 直接废掉了同文件 `L3533-3537` 的 `opacity: 0.48`，且 `L3550-3751` 与 `L4110-4129` 重复定义了两套减弱动态效果规则。

---

## Batch 3 逐文件审计台账（Files 99–113 of 435）

### 99. `apps/web/server/opportunity-sources.ts`
- **行数**: `295`
- **职责**: Vite 开发与预览服务器中间件（`POST /api/opportunities/source`），代理拉取 Greenhouse、Lever 与腾讯招聘官网公开职位列表并转换为前端 `OpportunityInput[]`。
- **真实使用状态**: `ACTIVE`（被 `apps/web/vite.config.ts` 挂载及 `tests/opportunity-sources.test.ts` 引用）。
- **目录与命名评判**: 在 `apps/job-service` 与 `@better-me/source-adapters` 已具备完整多源适配器体系的前提下，仍在 Vite 前端服务器保留独立的 `/api/opportunities/source` 三源直连端点，属于双轨架构残留。
- **逻辑 / 架构耦合缺陷（精确 1-based 行号）**:
  - `L13, L17, L32-36, L166-200`: 在通用 ATS（Greenhouse / Lever）之外硬编码耦合单一国内大厂 `"tencent"`（腾讯招聘），缺乏通用扩展性。
  - `L269-276`: 同源校验在反向代理或端口转发场景下要求 `origin.host === request.headers.host` 且协议严格一致，容器/隧道映射下易误报 403。
- **更优替代方案**: 退役独立 Vite `/api/opportunities/source` 中间件，统一复用 `job-service` 标准已注册来源预览接口（`client.preview`）。

### 100. `apps/web/src/components/ImportSourceReview.tsx`
- **行数**: `307`
- **职责**: 在简历编辑器顶部展示导入文件原文核对条，检测未解析段落、PDF 断行与待确认量化指标，提供一键补录断行修复、批量确认指标及下载导入原文 `.txt`。
- **真实使用状态**: `ACTIVE`（被 `FactEditor.tsx` 及导入审阅测试引用）。
- **目录与命名评判**: 包含超过 200 行复杂的简历文本启发式合并与正则解析领域逻辑（`supplementFactBaseFromImportSource` `L45-207`），不应混写在视图层 React 组件文件中，应下沉至 `@better-me/core` 的导入解析管线。
- **逻辑 / 数据丢失 / 个人隐私痕迹缺陷（精确 1-based 行号）**:
  - `L79, L119`（**生产代码残留作者个人履历信息**）: 注释直接写死作者真实学历（`"江苏电子信息职业学院 大专 电子信息工程技术 2020-2023"`）与个人项目标题（`"面向工业现场的开源 AI Agent 工作台"`、`"AI Decision Intelligence Platform（InvestBrain）"`）。
  - `L26-35`（**双语合并丢数据 Bug**）: `mergeBrokenClaimsInExperiences` 仅判断 `prev.text.zh` 与 `claim.text.zh`，合并时保留 `...prev.text` 并覆盖 `zh`，**直接丢弃被合并项原有的 `claim.text.en` 英文翻译与 `tags`**；且纯英文简历导入因 `zh` 为空导致断行检测完全失效（`L12`）。
  - `L69, L150-185, L204`（**未识别原文误归类与不可逆清空**）: 将所有非教育、非个人元数据的未解析行全部兜底归入硬编码起始日 `"2024-01"` 的 `"补充项目经历"`（`type: "opensource"`），并在 `L204` 直接将 `unparsedLines` 置空 `[]`；若原文为荣誉奖项、证书或自我评价，一键补录即污染开源项目经历且丢失待核对队列。
  - `L222`: 每次组件渲染都在函数体顶层无 `useMemo` 同步重跑 `mergeBrokenClaimsInExperiences(factBase.experiences)`。
- **更优替代方案**: 将断行合并移入 `@better-me/core` 双语感知解析器（同时拼接中英文及合并 `tags`）；对无法分类的 `unparsedLines` 提供逐段选择目标模块（工作/项目/教育/奖项/忽略）的人工归类交互，并清除源码中的个人真实学校/项目注释。

### 101. `apps/web/src/components/JdMatchDrawer.tsx`
- **行数**: `1935`
- **职责**: 右侧滑出式分屏 AI 岗位匹配与求职副驾驶抽屉，包含目标岗位设定表单、本地确定性 JD 拆解与简历对齐、外企可过率与直投破局自荐信生成、Human-in-the-Loop 提案逐条采纳/微调、JD 原句分类拆解、面试攻防提纲与模拟对练跳转、以及内嵌 Agent 对话面板。
- **真实使用状态**: `ACTIVE`（被 `App.tsx` 主壳层及 JD 抽屉相关测试引用）。
- **大文件拆分方案（>=600 行具象拆解）**:
  1. `domains/jd-match/JdMatchDrawerShell.tsx`（~280 行）：保留抽屉外框、可恢复工作区状态绑定、顶栏与底部采纳汇总栏（原 `L104-274, L478-573, L1868-1935`）。
  2. `domains/jd-match/JdTargetJobHeaderCard.tsx`（~340 行）：抽离岗位编辑表单、匹配概览条及直投破局自荐信卡片 `BoutiqueOutreachSection`（原 `L574-947`）。
  3. `domains/jd-match/tabs/ProposalsReviewTab.tsx`（~260 行）：抽离提案逐条采纳/微调/左侧编辑器高亮定位列表（原 `L305-350, L1025-1227`）。
  4. `domains/jd-match/tabs/JdDecompositionTab.tsx`（~160 行）：抽离硬性门槛、核心职责、加分项与技术栈原句保真拆解视图（原 `L1229-1375`）。
  5. `domains/jd-match/tabs/InterviewDefenseTab.tsx`（~160 行）：抽离高/中风险面试追问卡片与跳转模拟面试逻辑（原 `L1377-1523`）。
  6. `domains/jd-match/tabs/JdCopilotChatTab.tsx`（~360 行）：抽离内嵌对话流、交互式动作卡片（企业卡/简历提案卡/攻防卡）与快捷指令栏（原 `L351-407, L1525-1866`）。
- **目录与命名评判**: 1,935 行巨型复合工作台直接平铺在 `src/components/`，且与 `JdMatchModal.tsx` 形成双轨重复实现。
- **逻辑 / 架构违背 / 主题破相与泄漏缺陷（精确 1-based 行号）**:
  - `L369-393, L509, L555`（**架构路由自相矛盾**）: 顶栏 `L509` 明确向用户承诺“模型请求仍只走统一任务，不会浏览器直连或自动切换 API”，但内嵌聊天 `handleSendMessage`（`L369`）却绕过 `useAgentRouting` 统一内核任务账本，直接调用旧版 `sendAgentChat({ llmConfig })`，且 `L555` 仅判断 `!llmConfig.apiKey?.trim()`，在用户已配置统一 Agent Runtime 但未填旧 `llmConfig.apiKey` 时误报黄色缺 Key 警告！
  - `L575, 578, 684, 762, 821, 950, 1062, 1241, 1412, 1869`（**暗色主题严重破相**）: 抽屉根容器虽使用 `var(--ui-surface)`（`L489`），但内部几乎所有卡片、工具栏与底栏全部硬编码亮色 Tailwind 类 `bg-white` / `bg-slate-50` / `text-slate-900` / `border-slate-200`，在暗色模式下出现刺眼白底色块与局部文字对比度失效。
  - `L258-266`: 在 `isOpen === false` 时仍常驻挂载全局 `window` `keydown` Escape 监听，且未检查 `e.defaultPrevented`、`e.isComposing` 或内部子浮层状态，在抽屉内按 Esc 关闭下拉菜单时会误把整个抽屉关掉。
  - `L412, L932, L1449`: 三处复制反馈 `setTimeout` 未在卸载时清理。
  - `L1745`: 3D 架构徽章动作卡硬编码不明内部代号 `"⚡️ vork Metal 光追"`。
- **更优替代方案**: 将 `JdMatchDrawer` 与 `JdMatchModal` 收敛为单一套模块化 `domains/jd-match/` 组件族，聊天与匹配统一走 `agent-host` 任务内核路由，全部硬编码 `bg-white`/`slate-*` 替换为 `--ui-surface*` 语义设计令牌。

### 102. `apps/web/src/components/JdMatchModal.tsx`
- **行数**: `1288`
- **职责**: 模态框形态的目标岗位采集与匹配报告工作台，主打三通道 JD 采集（粘贴正文、分享链接静态/受管专用浏览器读取与加载诊断、多图粘贴/拖拽截图视觉 OCR 任务恢复）及基于统一任务的匹配参考报告生成。
- **真实使用状态**: `ACTIVE`（被 `App.tsx` 及 `tests/jd-match-modal.test.tsx` 等多处采集与匹配测试引用）。
- **大文件拆分方案（>=600 行具象拆解）**:
  1. `domains/jd-match/acquisition/JdCapturePanel.tsx`（~480 行）：抽离三通道采集器（文本草稿防丢持久化、分享链接提取、受管专用浏览器会话生命周期与加载网络诊断面板 `L356-604, L785-858, L939-1010`）。
  2. `domains/jd-match/acquisition/JdScreenshotOcrPanel.tsx`（~220 行）：抽离截图批次读取、OCR 内核任务启停与历史原图恢复视图（原 `L605-685, L1012-1034`）。
  3. `domains/jd-match/JdMatchModal.tsx`（~360 行）：保留就绪度门禁、成长计划需求挂接与匹配参考报告展示面板（原 `L117-317, L691-784, L860-938, L1036-1288`），并与 `JdMatchDrawer` 共享底层展示卡片。
- **目录与命名评判**: 将极为厚重的“受管浏览器单岗抓取 + 截图 OCR 状态机”与“简历匹配报告展示”耦合在同一 1,288 行模态框中，导致其他需要单岗抓取的入口只能打开整个匹配弹窗。
- **逻辑 / 个人画像硬编码 / 时区与主题缺陷（精确 1-based 行号）**:
  - `L104-115`（**个人求职画像硬编码**）: `SAMPLE_JD` 直接硬编码作者个人目标的 `.NET / C# 半导体/新能源 RCS/WCS AGV 工业软件研发工程师` 岗位全文。
  - `L1050`: 采集时间展示强制硬编码 `timeZone: "Asia/Shanghai"` 与 `"(Beijing time)"`。
  - `L705-709`: Legacy 分支仅针对 `llmConfig.provider === "gemini"` 拦截空 `apiKey`，对其他需要 API Key 的云端 Provider 未做同等前置校验。
  - `L874, 926, 960, 1012, 1137-1282`: 大量混用硬编码亮色类（`bg-white`、`bg-[#faf9f5]`、`text-slate-900`），暗色模式下与头部 `var(--ui-surface-raised)`（`L868`）割裂；`L775` 复制定时器未清理。
- **更优替代方案**: 将三通道 JD 采集器抽离为独立可复用的 `<JobPostingImporter />` 组件（同时服务机会库录入与 JD 匹配），用用户本地时区格式化时间戳，并移除个人专属行业演示文本。

### 103. `apps/web/src/components/JobSearchConversation.tsx`
- **行数**: `695`
- **职责**: 对话式企业官网寻岗模态框，维护多寻岗方向会话历史与版本回退（`v0..vN`）、解析自然语言求职意图与必须/排除/偏好规则、调用官网发现与本批原文规则核对、支持沙箱临时排序比较及按序号收藏入库。
- **真实使用状态**: `ACTIVE`（被 `App.tsx` 及 `tests/job-search-conversation.test.tsx` 引用）。
- **大文件拆分方案（>=600 行具象拆解）**:
  1. `domains/job-search/job-search-session-store.ts`（~160 行）：抽离 Zod 会话持久化 Schema、SHA-256 岗位原文证明 `postingProof`、收藏回执对账恢复逻辑与自然语言意图触发正则（原 `L36-140, L194-212, L359-398`）。
  2. `domains/job-search/IntentEditorForm.tsx`（~90 行）：抽离结构化条件与规则增删表单 `IntentEditor`（原 `L656-695`）。
  3. `domains/job-search/JobSearchConversation.tsx`（~390 行）：保留方向切换外壳、对话消息流、沙箱临时比较面板与分级结果卡片渲染（原 `L142-192, L214-358, L399-654`）。
- **目录与命名评判**: 应归入 `domains/atlas/` 或独立 `domains/job-search/`，且当前越层复用了 `./atlas/AtlasSettingsDialog` 与 `./atlas/service-client`。
- **逻辑 / 国际化缺失 / 存储膨胀缺陷（精确 1-based 行号）**:
  - `L164-183, L194-205, L402-456, L513-694`（**100% 纯中文锁死，英文模式完全不可用**）: 不仅全部 UI 标签硬编码中文（完全未接入 `useUiPreferences`），连核心交互意图分发器（`searchRequest`、`asksForComparison`、`actionOnly`、`watchRequest`、`saveRequest`、`restore` 等十余条正则）也仅识别中文句式！英文用户输入 `"search now"` 或 `"save #2"` 无法触发任何操作；`L513-517` 快捷示例亦写死 `"上海后端研发"`、`"北京 AI Agent"`、`"深圳全栈"`。
  - `L36-48, L242-243`: 将整批 `OfficialJobDiscoveryResultSchema`（含全部候选岗位完整 JD 正文 `description`）直接 `JSON.stringify` 存入 `localStorage`（每个寻岗方向一份完整副本），开启多个寻岗方向极易撑爆浏览器 5MB `localStorage` 配额。
- **更优替代方案**: 将大体积候选批次快照移至 IndexedDB（`localStorage` 仅存轻量方向索引与结构化 `intent`）；将正则指令分发扩展为中英双语命令语法并全面接入 `t()`。

### 104. `apps/web/src/components/OpportunityCard3D.tsx`
- **行数**: `285`
- **职责**: 渲染带鼠标跟随光泽反射（Specular Sheen）、透视微倾角（rAF 阻尼插值）与正反面 180° 翻转的 3D 机会卡片（支持紧凑列表降级与 `prefers-reduced-motion` 无动画切换）。
- **真实使用状态**: `ACTIVE`（被 `OpportunityWorkspace.tsx` 及卡片交互测试引用）。
- **目录与命名评判**: 动效细节（`inert` 背面焦点隔离、触摸屏跳过倾斜、`cancelAnimationFrame` 卸载清理）实现规范；建议随机会域迁入 `domains/opportunities/`。
- **逻辑 / 契约错位与国际化微瑕（精确 1-based 行号）**:
  - `L198`（**与父级虚拟滚动选择器失配**）: 根元素类名为 `opportunity-row opportunity-3d-card`，而父组件 `OpportunityWorkspace.tsx:107` 却查询 `.opportunity-card-3d, [data-opportunity-card]`，导致虚拟列表高度采样恒定失败！
  - `L266`: 卡片背面顶栏显示 `{stageLabel} · {job.application.stage}`，在中文界面下直接拼接暴露内部英文枚举值（如 `"待评估 · evaluating"`）。
- **更优替代方案**: 增加 `data-opportunity-card="true"` 属性与父级虚拟测量契约对齐；背面阶段徽章仅展示已本地化的 `{stageLabel}`（或从 `stageOptions` 查找对应显示名）。

### 105. `apps/web/src/components/OpportunityEventReview.tsx`
- **行数**: `164`
- **职责**: 在岗位详情弹窗内提供“行动建议生成 → 实际行动记录 → 对方明确反馈/个人推测复盘 → 本地匿名评审样本授权导出”闭环面板。
- **真实使用状态**: `ACTIVE`（被 `OpportunityWorkspace.tsx` 及复盘测试引用）。
- **目录与命名评判**: 职责内聚，证据真实性区分（严格区分 `reported` 对方明确反馈与 `interpretation` 个人推测）设计严谨。
- **逻辑 / 时区硬编码与外链安全缺陷（精确 1-based 行号）**:
  - `L107`: `<a href={jd.sourceUrl} target="_blank" rel="noreferrer">` 未套用 `safeHref` 且缺少 `noopener`。
  - `L134`: 时间输入标签写死 `"实际行动时间（北京时间，可留空记录此刻）"` / `"Actual action time (Beijing time; leave blank for now)"`，强制全球用户换算北京时间。
- **更优替代方案**: 使用浏览器本地时区转换 `<input type="datetime-local">` 并在存储层转为标准 UTC ISO 字符串；外链统一经 `safeHref` 校验。

### 106. `apps/web/src/components/OpportunitySourcePanel.tsx`
- **行数**: `518`
- **职责**: 在机会空间内嵌公开企业招聘源（Greenhouse / Lever / 腾讯招聘）快速预览与勾选批量收藏折叠面板。
- **真实使用状态**: `ACTIVE`（被 `OpportunityWorkspace.tsx` 及 `tests/opportunity-source-panel.test.tsx` 引用）。
- **目录与命名评判**: 视觉与状态封装完整，但与 Atlas 的 `AtlasSourcesPanel` / `CompanyCareersPanel` 形成两套互不打通的企业官网拉取入口（此处仅支持 3 个固定源，而 Atlas 支持 Workday/Ashby/SmartRecruiters 等十余种源）。
- **逻辑 / 编码耦合缺陷（精确 1-based 行号）**:
  - `L89`: `formatJobPlace` 通过匹配中文硬编码前缀 `/^工作地点（原文）：([^\n]+)/.exec(job.description)` 从拼接后的正文中反向抠取工作地点（因服务端 `opportunity-sources.ts:94` 未将原始地点放入独立展示字段而直接拼进了正文！）。
  - `L161`: 硬编码根路径 `fetch("/api/opportunities/source")`，在纯静态部署或桌面宿主独立后端网关下缺少统一客户端基地址解析。
- **更优替代方案**: 在 `OpportunityInput` 协议中增加显式 `locationRaw?: string` 字段替代正文正则抠字，并将底层拉取收敛至统一的 `@better-me/source-adapters` 服务客户端。

### 107. `apps/web/src/components/OpportunityWorkspace.tsx`
- **行数**: `745`
- **职责**: 机会与投递管理主工作区，集成 KPI 统计卡、行动效果评审汇总、公开源发现、市场与多维胶囊过滤栏、跟进提醒队列、国内投递行动队列、虚拟化 3D 卡片网格 / 紧凑列表 / 看板三视图切换，以及岗位新建/编辑/详情跟进模态框。
- **真实使用状态**: `ACTIVE`（被 `App.tsx`、`app-shell/workspace-preload.ts` 及机会工作区测试引用）。
- **大文件拆分方案（>=600 行具象拆解）**:
  1. `domains/opportunities/VirtualizedOpportunityGrid.tsx`（~195 行）：抽离并修复自适应列数与真实卡片高度测量的虚拟网格组件（原 `L45-235`）。
  2. `domains/opportunities/OpportunityDetailAndEditDialog.tsx`（~260 行）：抽离 `<dialog>` 模态框内的岗位新建/编辑表单（`OpportunityEditorForm`）与详情/材料快照/跟进时间线视图（原 `L247-267, L464-499, L702-743`）。
  3. `domains/opportunities/OpportunityWorkspace.tsx`（~290 行）：保留顶层状态协调、KPI 概览、过滤工具栏与三视图切换容器（原 `L269-463, L500-701`）。
- **目录与命名评判**: 745 行单文件末尾（`L702-743`）将近百个 JSX 节点压缩在超长单行（如 `L741` 单行长达 4,900+ 字符、`L742` 单行长达 6,800+ 字符！），可读性与 Git Diff 可维护性极差。
- **逻辑 / 虚拟化破损 / 多租户串扰与测试嗅探缺陷（精确 1-based 行号）**:
  - `L78, L107-112`（**P0 虚拟列表高度测量选择器拼写错误**）: 查询 `.opportunity-card-3d, [data-opportunity-card]` 永远返回 `null`（真实类名为 `.opportunity-3d-card`），导致超过 30 个岗位时按 `248px` 计算 `354px+` 高度的卡片行，造成严重的滚动错位与遮挡。
  - `L374-379`（**多账号跨窗口监听误锁死**）: `storage` 事件监听未比对当前账号作用域键名 `privateKey(OPPORTUNITY_STORAGE_KEY)`，其他账号修改存储即误触发当前页面只读冲突锁。
  - `L47, L176, L337, L551`: 生产代码通过 `/HappyDOM/i.test(navigator.userAgent)` 嗅探单测运行环境并改变首屏渐进渲染分支（单测同步全量渲染、真实浏览器延迟 `setTimeout` 分批渲染），掩盖真实异步竞态。
  - `L280, L741, L742`: 时间展示与录入强制绑定 `Asia/Shanghai` 北京时间；`L611, 643, 698, 703, 742` 多处 `<button>` 缺失 `type="button"`，且 `L742` 外链未包裹 `safeHref`。
- **更优替代方案**: 立即修正虚拟列表选择器为 `.opportunity-3d-card` 并引入 `ResizeObserver` 动态行高表；格式化展开 `L702-743` 压缩超长行并拆分子组件；移除 `IS_HAPPY_DOM_ENV` 嗅探。

### 108. `apps/web/src/components/ResumeJobDiscoveryDialog.tsx`
- **行数**: `60`
- **职责**: 从简历工作台发起“按当前简历找官网岗位”的模态框桥接器，解析本机岗位服务连接并挂载 `AtlasResumeDiscovery`。
- **真实使用状态**: `ACTIVE`（被 `App.tsx` 及 `tests/resume-job-discovery-dialog.test.tsx` 引用）。
- **目录与命名评判**: 轻量跨领域桥接弹窗，职责清晰。
- **逻辑 / 体验微瑕（精确 1-based 行号）**:
  - `L23`: `useMemo(..., [selection])` 依赖整个 `selection` 对象引用，父组件若每次重绘内联构造新 `selection` 对象会触发重复重算画像条件。
- **更优替代方案**: 依赖细粒度字段 `[selection.resume, selection.facts, selection.direction]`。

### 109. `apps/web/src/components/ResumeJobRecommendations.tsx`
- **行数**: `153`
- **职责**: 在简历工作台内嵌展示基于本地文本证据加权（技术 55% / 标签 15% / 方向 20% / 地点 10%）的实时岗位推荐面板，支持切换探索方向、筛选工作方式与一键送交 Agent 分析。
- **真实使用状态**: `ACTIVE`（被 `App.tsx` / `ResumeStudioPane` 及 `tests/resume-job-recommendations.test.tsx` 引用）。
- **目录与命名评判**: 合理，评分算法透明披露（明确声明非录用概率、本机计算不上传简历）。
- **逻辑 / 安全与序列化开销缺陷（精确 1-based 行号）**:
  - `L33-34`: 每次编辑简历事实库按键都在渲染路径同步执行 `JSON.stringify(extractRecommendationProfile(currentFactBase ?? factBase))` 计算画像变更。
  - `L134`: `<a href={job.sourceUrl}>` 未做 `safeHref` 校验（若机会库或外部索引含非 `http(s):` 字符串或空串时渲染无效链接）。
- **更优替代方案**: 使用 `safeHref(job.sourceUrl)` 条件渲染原文外链，并对画像指纹做轻量哈希或引用对比。

### 110. `apps/web/src/components/opportunities.css`
- **行数**: `4202`
- **职责**: 机会空间全套样式表，涵盖液态玻璃变量桥接、顶栏、KPI 四宫格、胶囊过滤栏、3D 光泽翻转卡片、紧凑列表、横向滚动看板、公开源抽屉、跟进队列、详情与编辑 `<dialog>`、沟通日志、行动复盘表、响应式断点与容器查询。
- **真实使用状态**: `ACTIVE`（被 `OpportunityWorkspace.tsx:11` 导入）。
- **大文件拆分方案（>=600 行具象拆解）**:
  1. `domains/opportunities/styles/opportunities-layout.css`（~680 行）：保留工作区画布、PageHeader、KPI 统计卡、市场与过滤工具栏、右侧地点分布卡与响应式容器查询（原 `L1-695, L3753-4202`）。
  2. `domains/opportunities/styles/opportunity-card-3d.css`（~800 行）：抽离 `OpportunityCard3D` 正反面透视、光泽反射、紧凑行模式与看板列样式（原 `L696-1635`）。
  3. `domains/opportunities/styles/opportunity-source-and-queues.css`（~1,015 行）：抽离 `OpportunitySourcePanel` 折叠抽屉与 `ApplicationFollowups` 三列跟进队列样式（原 `L1636-2650`）。
  4. `domains/opportunities/styles/opportunity-dialog-and-review.css`（~900 行）：抽离 `<dialog>` 详情/编辑表单、沟通记录列表与 `OpportunityEventReview` / 效果评估表格样式（原 `L2651-3548`），并合并精简唯一下沉的 `reduced-motion` 规则（~120 行，消除重复）。
- **目录与命名评判**: 4,202 行全量塞入单个全局 CSS 文件，将 5 个独立子组件的样式紧耦合在一起，极易产生选择器交叉污染。
- **逻辑 / 特异性冲突与死规则缺陷（精确 1-based 行号）**:
  - `L186-194` vs `L3533-3539`（**同文件规则互相覆盖失效**）: `L186-188` 声明 `html .opportunity-workspace button:disabled { opacity: 1 !important; }`，直接压死了同文件后方 `L3533-3537` 的 `.opportunity-workspace button:disabled { opacity: 0.48; }`！
  - `L275, 294, 301, 314, 611, 830-831, 910, 1141, 1217-1218, 1306, 1374, 1432, 1648, 2271, 2296, 3927`（**特异性军备竞赛**）: 大量使用双类名自乘 `.opportunity-workspace.opportunity-workspace` 加 `html[data-theme]` 强行对抗遗留 `theme.css`（`L909, 1267, 1441` 注释明确承认为覆盖 `theme.css:632-646`）。
  - `L3550-3751` vs `L4110-4129`（**200 行冗余动效降级代码**）: 前者在 200 行内精细列出各组件 `prefers-reduced-motion` 样式（包括保留 150ms 透明度过渡实现无旋转正反面切换 `L3575, 3698`），而文件末尾 `L4110-4129` 又用通配符 `.opportunity-workspace * { animation: none !important; transition: none !important; }` 一刀切全部抹除，使前 200 行精细规则部分失效并造成严重体积膨胀。
  - `L72, L3773`: 使用全局 `body:has(.opportunity-workspace)` 反向修改宿主 `body` 滚动与背景行为。
- **更优替代方案**: 清理 `theme.css` 中越界的旧 `.opportunity-*` 选择器，改用 `@layer` 或 CSS Modules 管理组件作用域；删除末尾粗暴的 `* { transition: none !important }` 保留 `L3550-3751` 无障碍友好的精细透明度切换，并按组件拆分为 4 个高内聚样式表。

### 111. `apps/web/src/lib/opportunities.ts`
- **行数**: `922`
- **职责**: 机会与投递领域核心数据模型、严格运行时 Schema 解析器（v1–v4 自动按需升版）、带修订号乐观锁与损坏保护的 `localStorage` 持久化、跟进到期分桶、行动建议决策引擎、匿名评审样本投影、JSON 合并导入导出与防公式注入 CSV 导出。
- **真实使用状态**: `ACTIVE`（被 `OpportunityWorkspace.tsx`、`OpportunityCard3D.tsx`、`OpportunityEventReview.tsx`、`OpportunitySourcePanel.tsx`、`opportunity-decision-source.ts`、`opportunity-evaluation.ts` 及十余个测试文件引用）。
- **大文件拆分方案（>=600 行具象拆解）**:
  1. `packages/opportunities/src/pipeline-types-and-validation.ts`（~390 行）：抽离类型定义与 `parseOpportunity` / `parseLibrary` 严格不变量校验器（原 `L6-175, L235-560`）。
  2. `packages/opportunities/src/decision-and-evaluation.ts`（~190 行）：抽离 `recommendOpportunityAction`、建议回执捕获、行动复盘与匿名评估样本去重投影（原 `L285-353, L723-814`）。
  3. `apps/web/src/lib/opportunity-storage-and-io.ts`（~260 行）：保留存储引擎适配（升级至 IndexedDB/SQLite 异步事务存储）、跟进队列计算、合并导入与安全 CSV/JSON 导出（原 `L176-234, L561-722, L816-922`）。
- **目录与命名评判**: 该模块实现了极高水准的领域不变量校验（如防止草稿伪装成真实投递/沟通、CSV 公式注入防护 `L910-916`、损坏原文隔离备份 `L624-641`），但整个投递管道核心模型仅驻留在前端 `apps/web/src/lib/` 而未下沉至 `@better-me/opportunities` 共享包，导致 `agent-host` 无法在服务端原生读写用户的机会管道！
- **逻辑 / 存储架构瓶颈与全球化时区缺陷（精确 1-based 行号）**:
  - `L177-217`（**硬编码东八区 `+08:00` 强制转换**）: `shanghaiEpoch` 与 `parseOpportunityDateTimeInput` 将所有日期时间表单值硬编码拼接 `+08:00` 并报错 `"请填写有效的北京时间"`（`L212`），导致海外时区用户体验严重错乱。
  - `L7, L133-136, L603-621`（**同步 `localStorage` 容量与主线程阻塞瓶颈**）: 单键 `localStorage` 承载最多 2,000 岗位及多份百 KB 级 Markdown/JD 快照，不仅容易触发浏览器 ~5MB 配额异常，且每次微小的状态变更都要对整库做同步深拷贝（`structuredClone`）与全量重解析（`parseLibrary`），O(N) 序列化开销随收藏量线性恶化。
  - `L140-173, L647, L651`: 验证异常消息与默认字段值（`sourcePlatform: "手动录入"`、`notes: "收藏岗位"`）硬编码中文，且 `L308, L313` 用字符串全等 `=== "手动录入"` 判断是否为手动来源（若英文界面录入 `"Manual"` 则判断失灵！）。
- **更优替代方案**: 将手动来源标识改为结构化枚举 `originKind: "manual" | "indexed" | "public-feed"`（消除 `=== "手动录入"` 魔法字符串）；将底层存储迁移至按 `ownerId` 隔离的 IndexedDB + 宿主 SQLite 双写仓库；时间输入采用用户系统本地时区与标准 UTC 存储。

### 112. `apps/web/src/lib/opportunity-decision-source.ts`
- **行数**: `58`
- **职责**: 连接简历文档库（`@better-me/storage`）与机会决策层，核对当前简历是否拥有匹配的已提交正式历史版本（`officialVersion` 防篡改二次回读校验 `L24-38`）并汇总岗位要求支持证据与独立复测结果。
- **真实使用状态**: `ACTIVE`（被 `App.tsx` 及 `tests/opportunity-decision-source.test.ts` 引用）。
- **目录与命名评判**: 跨 Resume Document 与 Opportunity 两个子域的应用服务编排器，双读防并发篡改（`L34-37`）设计严谨。
- **逻辑 / 性能微瑕（精确 1-based 行号）**:
  - `L24-36`: `currentOpportunityResumeMaterial` 在单次保存材料快照过程中连续调用 **2 次** `source.read()`、**1 次** `source.listVersions()` 并对全量历史版本逐个计算 `documentFingerprint(entry.document)`（`L29`），当版本历史较长时产生重复大文档序列化开销。
- **更优替代方案**: 在 `DocumentVersion` 元数据中直接持久化预计算的 `fingerprint`，避免遍历全量历史文档快照重算指纹。

### 113. `apps/web/src/lib/opportunity-evaluation.ts`
- **行数**: `45`
- **职责**: 对用户显式授权的本地匿名行动复盘样本（`OpportunityEvaluationSample[]`）进行分布统计与试点达标门禁（`opportunityPilotCriteria`）核验。
- **真实使用状态**: `ACTIVE`（被 `OpportunityWorkspace.tsx:18, 358` 及评估测试引用）。
- **目录与命名评判**: 纯函数统计模块，简洁无副作用。
- **逻辑 / 统计细节（精确 1-based 行号）**:
  - `L16-26`: `routes` 仅统计 `["apply", "collect-evidence", "practice"]` 三类行动，而 `OPPORTUNITY_ACTIONS`（`opportunities.ts:19`）还包含第四类 `"other"`；若用户授权的样本中 `actualAction === "other"`，`samples.length`（`L42`）计入了总数，但 `comparisons` 各行 `observations` 之和小于 `samples.length`，表格分项加总与总样本数不一致。
- **更优替代方案**: 在 `comparisons` 中补充 `"other"` 行（仅展示计数，不纳入 `diverseKnownOutcomes` 三主路径门槛判断），保证统计表分项之和严格等于总样本数 `samples`。


---

## Batch 5 阶段总结：简历模板引擎、工作台主题系统与 119 套移植模板适配器 / 懒加载 / 开源许可证专审（10 核心文件 + 115 移植模板资产）

### 1. 119 套简历模板适配器架构、CSS 隔离与双重全量打包（Double-Bundling）问题
1. **适配器契约优势与硬编码泄露（Open-Closed 违背）**:
   - **架构亮点**: 119 套模板（`templates/catalog.json:5`，涵盖自研 `6`、`RenderCV` `9`、`JSON Resume` `65`、`NewFuture` `3`、社区 `36`）统一消费 `ProjectedResume` 事实投影，不引入上游第三方运行时或外部远程字体，且 `apps/web/src/components/templates/*.css`（共 `12` 个样式表、`3,071` 行、`182,528` 字节）全部严格限定在 `.resume-template-<id>` / `.resume-sheet` 作用域下，未向宿主 OS 壳层污染全局选择器。
   - **硬编码模板 ID 侵入共享渲染核**: `apps/web/src/components/ResumeTemplate.tsx` 未从 `template-catalog.ts` 读取声明式排版能力标志，而是在共享渲染函数内直接硬编码具体模板 ID 数组（`L453` `plain` 链接列表、`L455` `roleFirst` 列表、`L456` `separator` 列表、`L458` `templateId !== "en-ats"` 头像门禁、子组件内 `templateId === "rendercv-moderncv"` 日期前置分支），且 `ResumeTemplatePicker.tsx:37-58` 用中英文描述正则猜测版式分类（`classifyLayout`），导致第三方插件模板无法在不改核心渲染器的前提下扩展。
2. **粗粒度懒加载与 PDF 导出 `182.5 KB` 全量样式双重打包（Double-Bundling）**:
   - **前端块级粗粒度捆绑**: `apps/web/src/app-shell/ResumeStudioPane.tsx:39, 671` 虽通过 `lazy(() => import("../components/resume/ResumeThemeStyles"))` 延迟加载移植模板样式，但 `ResumeThemeStyles.tsx:1-12` 将全部 `12` 个移植样式表（`182.5 KB`）静态合并进同一个 CSS chunk；同时若 `ResumeTemplatePicker` 在未挂载 `ResumeThemeStyles` 的独立宿主面板中打开，移植模板缩略图将退化为基础纸面样式。
   - **导出链路二次急切内联**: `apps/web/src/services/career-final-export.tsx:12` 使用 `import.meta.glob("../components/templates/*.css", { query: "?raw", import: "default", eager: true })` 将同一批 `182.5 KB` CSS 作为原始 JS 字符串**第二次急切打入前端 JS 产物**；且在每次导出单份 PDF 时（`career-final-export.tsx:34-36`），无论当前激活的是哪一套模板（哪怕是内置 `zh-classic`），都会把全部 12 个模板家族 CSS 全量拼接到导出 HTML `<style>` 中并经 Base64 + SHA-256 发往 `agent-host` 渲染，徒增序列化体积与无头浏览器样式解析开销。

### 2. 开源发布许可证合规阻断项（P0 Open-Source License Blockers）
对 `templates/catalog.json`（119 套模板：`MIT` 105、项目原创 6、`LPPL-1.3c` 3、`ISC` 1、`Apache-2.0` 1、`CC-BY-SA-3.0` 1、`CC-BY-SA-4.0` 1、`CC BY-NC-SA 4.0` 1）与打包链路的交叉核查发现两类开源/商业分发风险：
1. **P0 非商业传染阻断（`CC BY-NC-SA 4.0`）**: `jsonresume-rickosborne`（`templates/catalog.json:39-41, 2258-2300`；`templates/CATALOG.md:19, 114`）采用 **`CC BY-NC-SA 4.0`（禁止商业用途 + 相同方式共享）**。违反 OSI Open Source Definition 第 6 条（No Discrimination Against Fields of Endeavor）。更严重的是，`ResumeThemeStyles.tsx:12` 将 `rickosborne-theme.css` 默认打入主站构建产物，且 **`career-final-export.tsx:12, 34` 在用户导出任何模板的 PDF 时都会把 `rickosborne-theme.css` 全文注入生成的 HTML 载荷中**，直接造成商业发行与纯开源核心包的许可证污染。
2. **P1 强著佐权 / 特定文件级传染边界（`CC-BY-SA-3.0` / `CC-BY-SA-4.0` / `LPPL-1.3c`）**: `cc-community-themes.css`（含 `community-pandoc` `CC-BY-SA-3.0` `catalog.json:3327-3365`、`community-mcc108` `CC-BY-SA-4.0` `catalog.json:3367-3405`）与 `lppl-community-themes.css`（含 `community-geekplux` / `community-resume-ng` / `community-liweitianux` `LPPL-1.3c` `catalog.json:3240-3325`）被 Vite 与 MIT 样式合并编译为单一产物并在 `career-final-export.tsx:34` 中拼接为单一 `<style>` 文本块，模糊了 ShareAlike 衍生作品与 LPPL 文件替换通知边界。
- **根治方案**: (a) 从开源核心仓与默认构建中移除 `jsonresume-rickosborne`（或拆至独立可选的 `noncommercial-community-pack` 外部扩展仓库，默认不随核心包分发）；(b) 将 `cc-community-themes.css` 与 `lppl-community-themes.css` 拆分为保留各自独立文件名与版权头的按需加载资源包；(c) 在 `template-catalog.ts` 中建立 `templateId -> stylesheetChunk` 映射，`career-final-export.tsx:34` 仅按需动态读取并注入**当前所选单个模板**对应的 CSS 文件。

### 3. 工作台主题桥接盲区（`workspace-theme.css` 默认 `atelier` 暗黑失效）
- `apps/web/src/themes/workspace-theme.css:78-225` 通过 `:is(.bg-white, .bg-slate-50, ...):not(:where(.a4-sheet *))` 猴子补丁强行覆写 Tailwind 原子类以适配主题，但全部规则均带有前置排除选择器 **`:not([data-workspace-theme="atelier"])`**！由于 `"atelier"` 正是系统默认主题（`workspace-theme.ts:6` `DEFAULT_WORKSPACE_THEME_ID = "atelier"`），在默认 `"atelier"` 主题切换到 Dark Mode 时，`JdMatchDrawer`、`JdMatchModal` 等使用 `bg-white` / `text-slate-900` 的 Tailwind 面板完全得不到桥接（且任何未列入白名单的原子类如 `bg-teal-50` 均会漏网）。

---

## Batch 5 逐文件台账（Files 114–123）

### 114. `apps/web/src/components/ResumeTemplate.tsx`
- **行数**: `488`
- **职责**: 119 套简历模板共享的 React 事实投影纸面渲染核，负责页眉/联系方式/头像安全校验、按节渲染、中英文标点与断行分类、局部富文本区间（`textStyles`）及底部开源署名渲染。
- **真实使用状态**: `ACTIVE`（被 `ResumePreview.tsx`、`CareerLayoutPanel.tsx`、`TemplateThumbnail.tsx`、`career-final-export.tsx`、`apps/agent-host/src/career-studio/final-export-renderer.ts` 及 `evals/resume-quality/*` 等 12 处核心模块与 7 处测试引用）。
- **目录与命名评判**: 扁平置于 `apps/web/src/components/`；应迁入 `apps/web/src/domains/resume/renderer/ResumeTemplate.tsx`。
- **逻辑 / 扩展性 / 性能缺陷（精确 1-based 行号）**:
  - `L426`: `if (section === "custom") return null;` —— 领域模型 `ResumeSectionId` 支持 `"custom"` 自定义分节，但共享渲染器静默丢弃并渲染为空，未给出任何自定义节渲染路径。
  - `L453, 455-456, 458`: 将具体模板 ID 数组（`["en-ats", "rendercv-engineeringresumes", ...]`）直接硬编码在渲染组件内控制 `plain`、`roleFirst`、`separator`、`avatarVisible`，破坏模板插件的开闭原则（Open-Closed Principle）。
  - `L241-253`: `SUBHEADING_CLAIM_RE`、`PROJECT_TITLE_CLAIM_RE`、`META_CLAIM_RE` 仅匹配中文前缀（`内容|个人职责|核心项目|技术栈` 等），导致英文简历（`locale === "en"`）无法触发子标题与元信息样式分类；同时 `isWrappedContinuation`（`L245-253`，阈值 `curr.length <= 16`）在渲染期执行与导入期 `ImportSourceReview.tsx:17`（阈值 `<= 28`）不一致的第二套断行猜测启发式。
  - `L459, 470`: `theme` 与 `style` 的 `useMemo` 依赖数组直接包含根对象 `[resume]`，导致用户编辑任意单条经历文本时都会重算整套 CSS 变量对象并破坏浅比较。
- **更优替代方案**: 将 `plainLinks`、`roleFirst`、`contactSeparator`、`allowAvatar`、`datePlacement` 下沉为 `TemplateDefinition` 声明式排版配置字段；补齐 `custom` 分节渲染；将 `useMemo` 依赖收敛至 `[resume.themeId, resume.layout, resume.locale]`。

### 115. `apps/web/src/components/ResumeTemplatePicker.tsx`
- **行数**: `606`（**`>= 600` 行，需拆分**）
- **职责**: 简历模板浮动选择器（搜索、版式分类芯片、5 大来源芯片、119 项分组列表与右侧实时 A4 缩略图及许可证说明面板）。
- **真实使用状态**: `ACTIVE`（被 `ResumePreview.tsx` 及 `tests/fact-editor-scroll-perf.test.tsx` 引用）。
- **目录与命名评判**: 应迁入 `apps/web/src/domains/resume/templates/ResumeTemplatePicker.tsx`。
- **>=600 行具体拆分方案**:
  1. `domains/resume/templates/template-picker-descriptors.ts`（~140 行，`L19-64, L105-166`：模板描述符构建、搜索分词与分类过滤纯函数）。
  2. `domains/resume/templates/TemplatePreviewPane.tsx`（~130 行，`L505-562`：右侧实时 A4 缩略图舞台、规格参数网格、非商业限制横幅与应用按钮）。
  3. `domains/resume/templates/ResumeTemplatePicker.tsx`（~330 行，`L66-104, L168-503, L570-606`：触发器、视口浮动定位 Hook 与无障碍分组列表）。
- **逻辑 / 无障碍 / 性能缺陷（精确 1-based 行号）**:
  - `L37-58`: `classifyLayout` 通过对本地化文案拼接串做正则匹配（`/(?:双栏|侧栏|two-column|deedy...)/`）猜测模板属于双栏/侧轨/紧凑/ATS，一旦文案微调即会导致分类漂移。
  - `L310-322 & L507`: 鼠标悬停有 `55ms` 防抖（`L303-305`），但键盘长按 `ArrowDown`/`ArrowUp` 在 `handleKeyDown` 中以 **`0ms` 同步调用 `setPreviewId(nextItem.id)`（`L321`）**，连续触发 `<TemplateThumbnail>` 全量 A4 `<ResumeTemplate>` React 树重渲染与同步 `getBoundingClientRect` 布局测量；同时列表一次性挂载全部 `119` 个 `<button role="option">` 节点未做虚拟化。
  - `L174, 349, 447, 464-470, 578-585`: ARIA Combobox 契约失配——触发器 `<button role="combobox">` 的 `aria-controls={listboxId}`（`L585`）指向外层 `div.rtp-popover`（`L349`）而非内部的 `div[role="listbox"]`（`L447`），且焦点停留在搜索 `<input ref={searchRef}>`（`L174`）时，上下方向键仅翻转 `data-active="true"`（`L469`），既未移动焦点也未在 `input` 上设置 `aria-activedescendant`，屏幕阅读器完全无法播报当前高亮模板。
- **更优替代方案**: 在 `template-catalog.ts` 中固化强类型 `layoutCategory` 字段；修复 `aria-activedescendant` 与 `listboxId` 绑定；对键盘快速连按的 `previewId` 切换使用 `useDeferredValue(previewId)` 解耦列表高亮与右侧重型 A4 缩略图渲染。

### 116. `apps/web/src/components/TemplateThumbnail.tsx`
- **行数**: `112`
- **职责**: 使用与用户隐私事实完全隔离的双语合成简历数据（`CATALOGUE_RESUMES`）按真实 A4 比例缩放渲染模板缩略图。
- **真实使用状态**: `ACTIVE`（被 `ResumeDesignPanel.tsx` 与 `ResumeTemplatePicker.tsx:15, 507` 引用）。
- **目录与命名评判**: 应迁入 `apps/web/src/domains/resume/templates/TemplateThumbnail.tsx`。
- **性能与硬编码细节（精确 1-based 行号）**:
  - `L8-9`: 隐私边界设计优秀——显式使用静态合成简历，绝不读取用户 `FactBase`。`L15, 49` 合成示例默认城市写为 `"上海"` / `"Shanghai"`（仅限示例数据，影响轻微）。
  - `L91-107`: 每个 `<TemplateThumbnail>` 实例挂载时都会在 `useLayoutEffect` 内执行同步 `node.getBoundingClientRect().width`（`L95`）并独立创建一个 `ResizeObserver`（`L101`）。当 `ResumeDesignPanel` 图库网格同屏挂载数十张缩略图时，会产生 `N` 次同步强制回流与 `N` 个观察器开销。
- **更优替代方案**: 利用现代 CSS 容器查询单位（父容器设 `container-type: inline-size`，子纸面使用 `zoom` 或基于 `100cqw` 的比例计算，或在图库网格父级维护单一共享 `ResizeObserver` 下发 `--thumbnail-scale`），消除逐卡片 `useLayoutEffect` 同步测量。

### 117. `apps/web/src/components/resume-template-picker.css`
- **行数**: `699`（**`>= 600` 行，需拆分**）
- **职责**: `ResumeTemplatePicker` 触发器、浮动弹层、搜索芯片、分组选项列表及右侧实时 A4 预览舞台样式。
- **真实使用状态**: `ACTIVE`（被 `ResumeTemplatePicker.tsx:17` 引用）。
- **目录与命名评判**: 应随组件迁入 `apps/web/src/domains/resume/templates/`。
- **>=600 行具体拆分方案**:
  1. `domains/resume/templates/resume-template-picker-popover.css`（~445 行，`L1-450` 及 `L637-699`：触发器、弹层壳体、搜索/筛选芯片、分组选项及响应式/减动效规则）。
  2. `domains/resume/templates/resume-template-preview-pane.css`（~255 行，`L451-636`：右侧 A4 缩略图舞台、规格表与非商业许可提示卡）。
- **层级遮挡与样式覆盖缺陷（精确 1-based 行号）**:
  - `L20-22`: Portal 到 `document.body` 的 `.rtp-popover` 固定写死 `z-index: 95`，低于 `JdMatchDrawer.tsx:479`（`z-[100]`）与桌面窗口高层级浮层；在并排打开 Copilot 抽屉或高层浮窗时，宽达 `680px` 的模板选择弹层右侧存在被遮挡风险。
  - `L638-643`: 在 `@media (max-width: 640px)` 下连用 5 个 `!important`（`left`、`right`、`width`、`max-width`、`max-height`）强行对抗 `ResumeTemplatePicker.tsx:356-364` 写入的行内 `style`。
- **更优替代方案**: 接入全局统一的 `--z-popover` 设计令牌（高于抽屉层）；在 `computePopoverGeometry`（或 CSS 变量 `--rtp-left` / `--rtp-width`）中处理窄屏几何，移除全部 `!important`。

### 118. `apps/web/src/themes/workspace-theme.css`
- **行数**: `252`
- **职责**: 工作台多主题 CSS 变量映射及针对遗留控件/Tailwind 原子类面板的全局颜色桥接层（排除 `.a4-sheet` 简历纸面）。
- **真实使用状态**: `ACTIVE`（被 `apps/web/src/main.tsx` 全局加载，并在 `workspace-themes.test.tsx` 等 30 处测试中校验）。
- **目录与命名评判**: 位于 `apps/web/src/themes/`，建议与 `apps/web/src/design-system/tokens.css` 收敛为单一主题令牌层。
- **逻辑 / 主题错配缺陷（精确 1-based 行号）**:
  - `L78-225`: 整份样式表的所有规则全部带有 `:not([data-workspace-theme="atelier"])` 排除条件！因为默认工作台主题恰好是 `"atelier"`（`workspace-theme.ts:6`），当用户在默认 `"atelier"` 主题下开启深色模式（`data-theme="dark"`）时，`L190-224` 针对 `.bg-white`、`.bg-slate-50`、`.text-slate-900` 的暗黑桥接全部失效，导致 `JdMatchDrawer`、`JdMatchModal` 等依赖 Tailwind 亮色原子类的面板在默认主题暗色模式下出现刺眼的白底/对比度断层。
  - `L190-224`: 靠枚举 `:is([class~="bg-slate-50/40"], ...):not(:where(.a4-sheet *))` 劫持编译后的 Tailwind 类名极度脆弱——一旦业务组件新增未列入枚举的色阶（如 `JdMatchDrawer.tsx:851` 的 `bg-teal-50` 或 `L1068` 的 `bg-slate-100/60`），暗色主题即发生局部破相。
- **更优替代方案**: 在 Tailwind 配置中将语义化颜色令牌（`bg-surface`、`bg-surface-raised`、`text-primary`）注册为一等工具类并逐步替换业务组件中的硬编码 `bg-white`/`slate-*`；对过渡期桥接规则在 `[data-workspace-theme="atelier"][data-theme="dark"]` 下同样启用暗黑表面映射。

### 119. `apps/web/src/themes/workspace-theme.json`
- **行数**: `370`
- **职责**: 定义 4 套内置工作台调色板（`atelier`、`navy`、`plum`、`graphite`）在 `light` / `dark` 双模式下的 18 个纯 Hex 颜色令牌。
- **真实使用状态**: `ACTIVE`（被 `workspace-theme.ts:1` 导入并校验）。
- **目录与命名评判**: 纯声明式主题令牌配置，清晰无运行时逻辑。
- **架构演进建议（精确 1-based 行号）**:
  - `L1-370`: 目前仅支持 6 位 `#RRGGBB` 静态调色板且与核心源码强绑定；面向通用桌面 Agent OS，可将内置主题保留于此，同时支持用户从外部 JSON 主题包加载经同一 Hex Schema 校验的自定义工作台主题。
- **更优替代方案**: 保持纯色值 JSON 契约（拒绝任意 CSS 注入），开放 `registerCustomWorkspaceTheme(json)` 扩展点。

### 120. `apps/web/src/themes/workspace-theme.ts`
- **行数**: `79`
- **职责**: 校验并冻结 `workspace-theme.json`，生成安全的 `--ui-*` 与 `--bm-*` CSS 自定义属性键值表（防止 JSON 注入任意 CSS 属性或阴影表达式）。
- **真实使用状态**: `ACTIVE`（被 `main.tsx`、`ui-preferences.tsx`、`WorkspacePreferences.tsx`、`DesktopSettings.tsx` 引用）。
- **目录与命名评判**: 安全边界设计扎实（`L8-9, 34` 严格校验 `HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/` 并深度 `Object.freeze`）。
- **扩展性局限（精确 1-based 行号）**:
  - `L3, 60-62`: `WORKSPACE_THEME_IDS` 写死 4 个枚举 ID，且 `L60` 强制断言 `themes.length === WORKSPACE_THEME_IDS.length`，封闭了插件或用户主题的运行时注册能力。
- **更优替代方案**: 将 4 套内置主题作为基础不可变集合，同时允许用户层注册通过 `parseWorkspaceTheme` 严格 Hex 校验的扩展主题。

### 121. `templates/CATALOG.md`
- **行数**: `163`
- **职责**: 面向人类审阅的 119 套简历模板全量清单（含中英文名称、版式特征、许可证/NOTICE 相对链接、上游仓库 URL 与推荐色/字体）。
- **真实使用状态**: `ACTIVE`（被 `apps/desktop/scripts/distribute.mjs` 与 `scripts/check-docker.mjs` 打包校验脚本引用）。
- **目录与命名评判**: 顶层 `templates/CATALOG.md` 位置合理，作为模板许可证审计台账清晰可读。
- **开源许可证合规问题（精确 1-based 行号）**:
  - `L19, 114`: 明确记录 `jsonresume-rickosborne` 为 **`CC BY-NC-SA 4.0`（仅限非商业使用，改编采用相同许可）**。将该非商业限制模板直接内置于开源桌面 Agent OS 主仓库并打入默认前端与导出产物，构成 OSI 开源合规与商业化分发阻断。
  - `L158-162`: 记录 `community-geekplux`、`community-resume-ng`、`community-liweitianux` 为 `LPPL-1.3c`，`community-pandoc` 为 `CC-BY-SA-3.0`，`community-mcc108` 为 `CC-BY-SA-4.0`；文档虽声明“仅覆盖对应主题适配样式文件”（`L19`），但前端构建（`ResumeThemeStyles.tsx:9-12`）与导出器（`career-final-export.tsx:34`）实际将它们合并进了同一 CSS 产物与导出 HTML `<style>`。
- **更优替代方案**: 将 `CC BY-NC-SA 4.0` 模板剥离出开源主仓，并为 `CC-BY-SA` / `LPPL` 模板建立构建期物理文件隔离与按需动态加载校验。

### 122. `templates/README.md`
- **行数**: `34`
- **职责**: 模板库设计边界、事实投影不变量（切换模板不改写 Fact、图库不读私人 Fact）与新增第三方模板的许可证准入规范说明。
- **真实使用状态**: `ACTIVE`（文档与发布脚本引用）。
- **目录与命名评判**: 位置恰当，简洁准确。
- **文档与实现偏差（精确 1-based 行号）**:
  - `L30-32`: 声明 `jsonresume-rickosborne` 仅限非商业使用且“这些义务只作用于对应适配样式文件，不扩张到用户简历事实或应用其他代码”——但未反映 `career-final-export.tsx:34` 在每次导出**任意模板**的 PDF 时都会把 `rickosborne-theme.css` 全文注入用户导出的 HTML/PDF 渲染源码这一实现越界事实。
- **更优替代方案**: 修复 `career-final-export.tsx` 按模板 ID 隔离注入样式，并在 `templates/README.md` 中增补构建产物许可证纯净度门禁（CI 禁止核心默认包混入 `nonCommercial: true` 资产）。

### 123. `templates/catalog.json`
- **行数**: `3,436`（**`>= 600` 行，生成态机器可读总表**）
- **职责**: 由 `apps/web/src/components/template-catalog.ts` 生成的 119 套模板机器可读元数据与许可证清单（供桌面分发脚本与合规检查消费）。
- **真实使用状态**: `ACTIVE`（被 `apps/desktop/scripts/distribute.mjs` 等发布/校验链路消费）。
- **目录与命名评判**: 位于 `templates/catalog.json` 合理，但与前端 `apps/web/src/components/template-catalog.ts` + `apps/web/src/components/templates/*-catalog.ts`（9 个 TS 注册表文件）形成双份维护/生成同步负担。
- **>=600 行模块化与单一事实源重构方案**:
  1. 按许可与来源拆分为 `templates/manifests/original.json`、`rendercv.json`、`jsonresume.json`、`newfuture.json`、`community-permissive.json`、`community-copyleft.json`（移除或外置 `noncommercial`），每个清单 `< 500` 行，并显式声明 `layoutCategory`、渲染能力标志（`plainLinks`、`roleFirst`、`allowAvatar`）及独立 CSS 入口路径。
  2. 前端 `template-catalog.ts` 与发布校验脚本直接消费同一组模块化 JSON 清单（消除 9 个手写 `*-catalog.ts` 与 `3,436` 行单体 `catalog.json` 的重复存储）。
- **合规与结构问题（精确 1-based 行号）**:
  - `L39-41, 2258-2300`: `nonCommercialTemplateIds: ["jsonresume-rickosborne"]`（`classification: "source-available-noncommercial"`, `nonCommercial: true`）直接随核心仓分发，与 OSI 开源许可及企业商业部署冲突。
  - `L43-3434`: 缺少结构化的 `layoutCategory`、`stylesheetModule` 与渲染器开关字段，迫使前端 `ResumeTemplate.tsx:453-458` 硬编码 ID 列表、`ResumeTemplatePicker.tsx:37-58` 用正则猜布局、`career-final-export.tsx:12, 34` 盲目全量拼接全部 CSS。
- **更优替代方案**: 以分包 JSON Manifest 作为唯一事实源，构建期实施 `OSI-Permissive-Only` 门禁，运行时按 `stylesheetModule` 动态加载单个模板样式。


---

## Batch 2B 阶段总结：`components/atlas/*.ts + *.css`（Atlas 领域状态引擎、IndexedDB 缓存、反查补全与空间 CSS 层）

### 1. Monorepo 分层越界与目录扁平堆积（Architecture & Boundary Inversions）
- **前端组件目录越权跨包直连 `apps/job-service/src/*` 后端源码**：`baseline-reader.ts:2-4`、`browse-reader.ts:13-14`、`compute-client.ts:6-10`、`compute-protocol.ts:4-7`、`compute-worker.ts:8`、`snapshot-sync.ts:2-5`、`snapshot-transport.ts:4`、`use-atlas-job-evidence.ts:3` 共 8 个浏览器端文件通过 `../../../../job-service/src/*` 相对路径直接穿透到另一个 App 的私有源码树，彻底绕过 `@better-me/opportunities` 与 `@better-me/agent-contracts` 工作区包边界。
- **核心包与后端服务反向依赖 `apps/web/src/components/atlas/*` UI 目录**：
  1. `packages/core/src/index.ts`、`packages/core/src/project/jd-match-readiness.ts` 与 `apps/agent-host/src/evals/datasets/kernel-e2e.ts` 反向导入 `apps/web/src/components/atlas/demo.ts`；
  2. `apps/agent-host/src/*` 的 4 个后端生产模块（`badge-metrics.ts`、`evidence-broker.ts`、`sources/adapters/types.ts`、`graphs/career/state.ts`）反向导入 `apps/web/src/components/atlas/coverage.ts`；
  3. `company-intelligence-catalog.ts`（551 行）放在前端 `components/atlas/` 下，但全仓仅被 `apps/web/server/*` 3 个服务端模块导入；
  4. 全局错误边界恢复模块 `module-recovery.ts` / `module-recovery.css` 与本地服务自举模块 `dev-index-bootstrap.ts` 服务于 `main.tsx`、`PerfMonitorOverlay.tsx`、`phone-use-client.ts` 等全站宿主壳层，却以 `.atlas-module-*` 命名塞在 `components/atlas/` 平铺目录中。
- **109 个 TS/CSS/JSON 文件无子目录平铺堆积**：传输/同步客户端（`service-client.ts`、`snapshot-sync.ts`、`browse-reader.ts`）、采集断点状态机与 IndexedDB 日志（`harvest-*`）、通勤租房持久化（`commute-housing-storage.ts`、`use-atlas-commute-housing.ts`）、Web Worker 协议（`compute-*`）、企业股权/办公点反查（`reverse-office-lookup.ts`）以及 37 个演进叠床架屋的 CSS 文件全部散落在 `components/atlas/` 单层目录。

### 2. 五代 CSS 叠床架屋、特异性军备竞赛与合成器常驻掉帧隐患
- **五层全量覆盖链与 `(0,6,0)` / `!important` 军备竞赛**：`AtlasWorkspace.tsx` 同时在根节点挂载 `.atlas-workspace.atlas-experience.atlas-command-center`，并按顺序同步加载 `atlas.css`（1,369 行，前 282 行为单行压缩旧版规则）→ `atlas-experience.css`（253 行，通过 `@import` 串行拉取 `atlas-art.css`、`atlas-activity.css`、`atlas-spatial.css`、`atlas-refinement.css`、`atlas-readability.css`、`atlas-map-controls.css`）→ `atlas-command-center.css`（351 行）→ `atlas-desktop-layout.css`（272 行）→ `atlas-spatial-craft.css`（2,177 行）。同一选择器（如 `.atlas-searchbar`、`.atlas-results-heading`、`.atlas-background-enrichment`、`[data-pane-layout="narrow"] .atlas-search-fields`）在单文件内与跨文件间被反复推翻重写 3–5 次，最终在 `atlas-spatial-craft.css:1046-1048, 1315-1460` 被迫堆出 `(0,6,0)` 特异性与数十处 `!important`；甚至出现 `atlas-experience.css:246-250` 预留 `padding-bottom: 112px` 桌宠空白，而 `atlas-spatial-craft.css:1076, 1499` 又写注释 `"No 116px/128px Blank Pet Void!"` 强行清零的互搏现象。
- **全局无前缀类名污染与主题设计令牌分裂**：`atlas.css:916-942` 暴露无前缀 `.skills-label` / `.skill-pill`（且 `atlas.css` 被跨领域的 `SkillEvidenceAtlas.tsx` 误导入），`real-chrome-launch-bar.css:80-94` 暴露全局 `.status-dot`；同时 `platform-auth-hub.css:16-35` 与 `real-chrome-launch-bar.css:6, 14` 使用 `--surface-primary` / `.theme-dark` / `.dark`，与 Atlas 主体系的 `--color-panel` / `[data-theme="dark"]` 脱节。
- **静止态无限 CSS 动画持续消耗 GPU 合成帧 + 减动效属性不对称**：`atlas-search-progress.css:26-30` 的 `.atlas-acquisition-radar > span` 未限定 `.is-busy` 即无条件运行 `3.5s infinite` 旋转动画；`atlas.css:585` 在每张 AI 卡片上运行 `aiSparklePulse 2s infinite`；`map-interactions.css:1245-1253` 的 `.atlas-spin` 完全缺失减动效抑制；另有 15+ 个 CSS 文件仅支持系统 `@media (prefers-reduced-motion: reduce)`，漏掉了宿主桌面级 `html[data-reduce-motion="true"]` 与 `.os-desktop[data-reduced-motion="true"]` 选择器。

### 3. 多租户（`ownerId`）存储串号、数据校验绕过与高频逻辑缺陷
- **浏览器存储与 React 状态跨账号串号（P0 多租户隔离缺陷）**：
  1. `browse-idb-cache.ts:62-80, 293, 322-324, 399`：IndexedDB `betterme-atlas-browse-cache-v1` 仅按 `endpoint` URL 作为主键缓存全量岗位与企业快照，完全不含 `ownerId` / Principal / Token 作用域，同机切换账号会直接读取或覆盖上一账号的数据集；
  2. `harvest-journal-idb.ts:60-63` + `harvest-journal-store.ts:141-165`：OIDC 会话未水合时回退共享 `session:anonymous` 作用域，且配额回收 `reclaimResolved` 全表扫描 `tx.list("runs")` 跨租户驱逐他人运行记录；
  3. `use-atlas-commute-housing.ts:112-114, 185, 264, 295`：住处/伴侣通勤锚点与房源收藏仅在组件首次挂载时调用 `useState(() => load*())`，不响应账号切换，切号后下一次写入会把账号 A 的私人住处坐标写进账号 B 的 `privateStorage`；
  4. `module-recovery.ts:187, 224`：故障导出备份无差别遍历 `window.localStorage` 导出同浏览器所有账号的 `better-me:*` 键值。
- **大快照边界抽样校验绕过与状态合并丢失**：`browse-idb-cache.ts:52-60` 与 `browse-reader.ts:40-59, 136-152` 在 `jobs.length > 500` 时仅对数组首尾两行（`rows[0]` 与 `rows[rows.length - 1]`）执行 Zod `safeParse`，中间 `N-2` 行免检直接采信实时 HTTP `/api/v1/atlas/browse` 与 IDB 数据；`use-atlas-job-evidence.ts:63` 在合并单岗位证据时直接执行 `snapshots: detail.snapshots` 覆盖全库 `snapshots` 表。
- **高危业务逻辑 Bug**：
  - `company-intelligence-catalog.ts:499-531`：**跨城路名张冠李戴 Bug**——按固定城市列表顺序做 `raw.includes(cityKey)` 子串匹配（`"北京"`、`"南京"` 在前），导致 `"广州市越秀区北京路100号"` 被匹配到 `"北京"` 并拼出 **`formattedAddress: "北京市越秀区"` + 北京中心经纬度 `(39.9042, 116.4074)`**；且 `L312, 322-334` 把 JD 正文并入企业名做关键词匹配，导致民营/外企 JD 写 `"服务央企/国企客户"` 即被误判为央企/国企。
  - `harvest-pipeline.ts:580`：未传 `onLiveProgress` 回调（如服务端/无头调用 `jd-search-api.ts`）时直接跳过 `publishStreamProgress`，连带静默关闭了流式 Stage 2↔Stage 3 边搜边入库队列与中途 Provider 断点落盘。
  - `aggregate-search.ts:122, 135`：`dispatched = true` 在 `options.sync` 调用前置位，导致确定性未启动的 HTTP `429 rate-limited` 也被误标为 `outcomeUnknown = true`。
  - `connection-recovery.ts:7-8` + `card-badges.ts:148` + `harvest-issue-presentation.ts:155, 388`：大量业务控制流依赖正则匹配中文自然语言文案（如 `/返回 5\d\d/.test(error.message)`、`summary.reason.includes("跨城")`）。

### 4. 开源通用 Desktop Agent OS 视角：硬编码地域/时区/个人偏见
- **全局时区、行政区划与语言硬编码**：`presentation.json:3` 将 `"Asia/Shanghai"` 硬编码为全局唯一发布时间基准时区；`atlas-filter-presets.ts:6, 85` 模块顶层锁定 `new Intl.DisplayNames(["zh"])`，导致英文界面（`locale = "en"`）下海外国家仍返回中文国名，且 `atlas-search-plan.ts:53` 在全球模式下把中文国名注入海外平台查询词；`card-badges.ts:24-42` 硬编码创始人个人目标雇主白名单（`博世官网`、`ABB官网`、`Temporal官网`、`LaunchDarkly官网`、`Sentry官网`、`Hudl官网`）；`admin-boundary-service.ts:248` 未经声明直连第三方阿里云 `geo.datav.aliyun.com` 拉取中国行政边界。

---

## Batch 2B 逐文件台账（Files 124–232 · 109 files, 27,198 lines）

### 124. `apps/web/src/components/atlas/AtlasAddressEnrichment.css`
- **行数**: `4`
- **职责**: 办公地点批量补全折叠面板（`.atlas-enrichment`）、候选卡片列表与警告提示样式。
- **真实使用状态**: `ACTIVE`（被 `AtlasAddressEnrichment.tsx` 直接导入）。
- **目录与命名评判**: 组件同名样式文件合理，但内容被压缩成 4 行超长单行文本（`L1` 单行逾 2.3KB），严重阻碍代码审查与 Git 行级 diff，应随组件迁入 `domains/atlas/components/enrichment/` 并格式化展开。
- **逻辑 / CSS / 无障碍缺陷（精确 1-based 行号）**:
  - `L1`: `.atlas-enrichment-warning` 使用 `border-color: ... !important` 硬覆盖基础边框；`.atlas-enrichment-meta` 使用 `9px` 极小字号低于桌面可读性下限。
  - `L1`: 仅声明 `@media(prefers-reduced-motion:reduce)`，缺失宿主级 `html[data-reduce-motion="true"]` 与 `.os-desktop[data-reduced-motion="true"]` 对齐规则。
- **更优替代方案**: 使用标准多行格式化 CSS 或 CSS Modules，移除 `!important`，将 `9px` 提升至令牌 `--font-size-xs`（`11px–12px`），统一接入全局减动效 Mixin/Token。

### 125. `apps/web/src/components/atlas/AtlasCommuteHousingPanel.css`
- **行数**: `1,092`
- **职责**: 通勤透镜与租房甜点区侧边主面板（`.atlas-ch-panel`）、锚点列表、交通方式/时段切换、房源候选对比矩阵及周边生活圈卡片（`.atlas-living-env-card`）全套样式。
- **真实使用状态**: `ACTIVE`（被 `AtlasCommuteHousingPanel.tsx` 与 `AtlasLivingEnvCard.tsx` 导入）。
- **大文件拆分方案（>=600 行具象拆解，目标单文件 <=320 行）**:
  1. `domains/atlas/features/commute/styles/commute-panel-shell.css`（~275 行）：迁出面板容器、头部关闭按钮、透镜分段切换器与表单基础控件（原 `L1-275`）。
  2. `domains/atlas/features/commute/styles/commute-anchors-and-routes.css`（~260 行）：迁出个人锚点卡片、地图拾取态横幅、交通方式网格与路线摘要（原 `L276-531`）。
  3. `domains/atlas/features/housing/styles/housing-shortlist-matrix.css`（~300 行）：迁出买房/租房甜点区排行榜、房源录入表单与多目的地通勤矩阵表格（原 `L532-830`）。
  4. `domains/atlas/features/housing/styles/living-env-card.css`（~260 行）：迁出 `AtlasLivingEnvCard.tsx` 独占的 `.atlas-living-env-*` 样式及响应式/减动效尾部规则（原 `L831-1092`，消除子组件反向耦合父面板巨型 CSS 的问题）。
- **目录与命名评判**: 将独立子组件 `AtlasLivingEnvCard` 的样式混入父面板千行样式表中，违反组件样式内聚原则。
- **逻辑 / CSS / 国际化缺陷（精确 1-based 行号）**:
  - `L8`: 硬编码中文字体栈 `"PingFang SC", -apple-system, BlinkMacSystemFont, sans-serif`，未复用宿主统一 `--font-sans` 设计令牌。
  - `L39-72, L105-134, L223-274, L349-415`: 全文大量重复书写 `.atlas-workspace .atlas-ch-* , .atlas-ch-*` 双选择器，纯粹为了对抗 `atlas.css:1` 中 `.atlas-workspace button` 的后代选择器特异性污染。
  - `L153, L754-779, L973-989`: 硬编码浅/深色状态十六进制色值（`#047857`、`#b45309`、`#be123c` 等），未绑定全局语义状态色变量。
  - `L1001-1025`: 使用视口级 `@media (max-width: 720px)` 而非 `@container`，在桌面宽屏但右侧分栏较窄时无法触发自适应折叠。
- **更优替代方案**: 按上述 4 文件拆分并转为 CSS Modules 或 `@layer atlas.components`，用 `@container` 替代视口媒体查询，统一使用全局字体与语义色令牌。

### 126. `apps/web/src/components/atlas/AtlasDetailLocations.css`
- **行数**: `5`
- **职责**: 岗位详情页办公地点采集预览与导入列表（`.atlas-detail-locations`）样式。
- **真实使用状态**: `ACTIVE`（被 `AtlasDetailLocations.tsx` 导入）。
- **目录与命名评判**: 压缩为 5 行单行规则块，可读性差；应格式化并归入 `domains/atlas/components/locations/`。
- **逻辑 / CSS 缺陷（精确 1-based 行号）**:
  - `L4`: `.atlas-address-detail .atlas-detail-locations>header{position:sticky;top:-20px;...}` 使用脆弱的魔数负偏移 `top: -20px` 强耦合父容器 `padding: 20px`，父容器内边距微调即出现顶部悬空漏字缝隙。
  - `L5`: 仅处理 `@media(prefers-reduced-motion:reduce)`，缺失 `html[data-reduce-motion="true"]` 与 `.os-desktop[data-reduced-motion="true"]` 支持。
- **更优替代方案**: 由父滚动容器统一管理吸顶 header padding（`top: 0`），展开格式化 CSS 并补齐宿主减动效选择器。

### 127. `apps/web/src/components/atlas/AtlasJobDetail.css`
- **行数**: `634`
- **职责**: 岗位详情抽屉/分栏（`.atlas-detail`）排版、头部操作栏、事实定义列表（`<dl>`）、AI 渗透率拆解区、窄屏底部抽屉弹层及暗色模式适配。
- **真实使用状态**: `ACTIVE`（被 `AtlasJobDetail.tsx` 导入；1 个测试引用）。
- **大文件拆分方案（>=600 行具象拆解，目标单文件 <=245 行）**:
  1. `domains/atlas/components/job-detail/job-detail-shell.css`（~225 行）：迁出详情面板骨架、吸顶头部、标题与主操作按钮组（原 `L1-178, L384-429`）。
  2. `domains/atlas/components/job-detail/job-detail-sections.css`（~245 行）：迁出 `<dl>` 元数据网格、薪资/来源徽章、JD 正文排版与折叠证据区（原 `L179-383, L595-634`）。
  3. `domains/atlas/components/job-detail/job-detail-sheet-and-theme.css`（~165 行）：迁出窄栏/移动端底部弹出层动画、暗色覆盖与减动效规则（原 `L431-594`）。
- **目录与命名评判**: 职责清晰但体量越过 600 行阈值，且尾部混入了对 `job-source-badges.css` 的重复覆盖。
- **逻辑 / CSS / 国际化缺陷（精确 1-based 行号）**:
  - `L18`: 硬编码 `"PingFang SC", "Hiragino Sans GB", "Noto Sans SC"` 中文字体优先栈。
  - `L271`: `.atlas-detail dl > div` 硬编码 `grid-template-columns: 74px minmax(0, 1fr)`，`74px` 仅够容纳 4 个汉字，切换英文标签（如 `"Compensation"` / `"Published"`）时会发生文字截断或挤压。
  - `L558-562` vs `L570-573`: `@media (prefers-reduced-motion: reduce)` 中禁用了按钮 `:hover` / `:active` 的 `transform: none`，但 `L570-573` 的 `html[data-reduce-motion="true"]` 分支遗漏了 `transform: none` 规则，导致宿主开关减动效时点击仍有缩放位移。
  - `L583-593`: 使用 6 处 `!important` 重复定义暗色来源徽章配色，与 `job-source-badges.css:12-21` 冗余冲突。
- **更优替代方案**: `<dl>` 左列改为 `minmax(4.75rem, max-content) minmax(0, 1fr)` 自适应多语言标签宽度；删除 `L583-593` 重复 `!important` 徽章覆盖，统一收口至语义 CSS 变量。

### 128. `apps/web/src/components/atlas/AtlasLocationConfirmation.css`
- **行数**: `5`
- **职责**: 岗位工作地点区域/远程资格人工确认表单（`.atlas-location-confirm`）样式。
- **真实使用状态**: `ACTIVE`（被 `AtlasLocationConfirmation.tsx` 导入）。
- **目录与命名评判**: 5 行压缩单行 CSS，应格式化展开并移入 `domains/atlas/components/locations/`。
- **逻辑 / CSS 缺陷（精确 1-based 行号）**:
  - `L3`: 表单 `input, select, textarea` 未声明 `:focus-visible` 高对比焦点环，键盘导航可见性不足。
  - `L5`: 缺失 `html[data-reduce-motion="true"]` 与 `.os-desktop[data-reduced-motion="true"]` 减动效规则。
- **更优替代方案**: 抽取与 `AtlasOfficeAddressConfirmation.css` 共用的确认表单基础样式类（`atlas-confirm-form.css`），消除两份 5–8 行压缩 CSS 的重复定义。

### 129. `apps/web/src/components/atlas/AtlasOfficeAddressConfirmation.css`
- **行数**: `8`
- **职责**: 办公地址精确经纬度与门牌候选核对表单（`.atlas-office-confirm`）样式。
- **真实使用状态**: `ACTIVE`（被 `AtlasOfficeAddressConfirmation.tsx` 导入）。
- **目录与命名评判**: 8 行压缩单行 CSS，与 `AtlasLocationConfirmation.css` 高度同构。
- **逻辑 / CSS 缺陷（精确 1-based 行号）**:
  - `L3-4`: 输入框与候选单选卡片缺少显式 `:focus-visible` 轮廓样式。
  - `L8`: 仅声明 `@media(prefers-reduced-motion:reduce)`，缺失宿主 `data-reduce-motion` / `data-reduced-motion` 属性选择器。
- **更优替代方案**: 与 `AtlasLocationConfirmation.css` 合并为格式化后的统一地点确认表单样式模块。

### 130. `apps/web/src/components/atlas/AtlasReconciliationPanel.css`
- **行数**: `7`
- **职责**: 重复岗位归并对比与撤销历史面板（`.atlas-reconcile`、`.atlas-merge-sides`）样式。
- **真实使用状态**: `ACTIVE`（被 `AtlasReconciliationPanel.tsx` 导入）。
- **目录与命名评判**: 7 行压缩 CSS，建议格式化并迁入 `domains/atlas/components/reconciliation/`。
- **逻辑 / CSS 缺陷（精确 1-based 行号）**:
  - `L5-6`: `.atlas-merge-sides` 左右双栏对比仅在视口 `@media(max-width:640px)` 下才折为单列；在桌面端 `1440px` 视口但分栏宽度仅 `420px` 的面板内会强行挤成两列超窄文本。
  - `L7`: 缺失宿主属性级减动效选择器。
- **更优替代方案**: 在 `.atlas-reconcile` 上声明 `container-type: inline-size`，用 `@container (max-width: 560px)` 控制左右对比栏响应式折行。

### 131. `apps/web/src/components/atlas/AtlasReverseOfficePanel.css`
- **行数**: `417`
- **职责**: 多源办公地址反查面板（`.atlas-reverse-office`）、高德 Key 配置折叠条、候选置信度徽章、检索步骤轨迹与一键确认按钮样式。
- **真实使用状态**: `ACTIVE`（被 `AtlasReverseOfficePanel.tsx` 与 `AtlasAddressEnrichment.tsx` 导入）。
- **目录与命名评判**: 命名清晰，建议迁至 `domains/atlas/features/reverse-office/`。
- **逻辑 / CSS 缺陷（精确 1-based 行号）**:
  - `L90-100, L144-160, L234-236`: 浅色模式硬编码青绿色调与半透明白底（`#0f766e`、`rgba(255, 255, 255, 0.55)`）。
  - `L344-388`: `[data-theme="dark"]` 下硬编码森林绿暗色背景板（`#202d25`、`#141e18`、`#233329`），当用户在宿主桌面切换非绿色系的深色主题（如深蓝/石墨灰主题）时会出现突兀的偏绿底色色块。
  - `L402-417`: 仅覆盖 `@media (prefers-reduced-motion: reduce)`，未覆盖 `html[data-reduce-motion="true"]` 与 `.os-desktop[data-reduced-motion="true"]`。
- **更优替代方案**: 用 `color-mix(in srgb, var(--color-accent) ..., var(--color-panel))` 动态派生主题自适应底色，替代写死的森林绿暗色十六进制值，并补齐宿主减动效属性选择器。

### 132. `apps/web/src/components/atlas/AtlasReviewedCardImport.css`
- **行数**: `1`
- **职责**: 人工核对搜索卡片导入面板（`.atlas-reviewed-import`）样式。
- **真实使用状态**: `ACTIVE`（被 `AtlasReviewedCardImport.tsx` 导入）。
- **目录与命名评判**: 整份文件被压成 1 行 minified CSS，不可维护。
- **逻辑 / CSS 缺陷（精确 1-based 行号）**:
  - `L1`: 缺失 `html[data-reduce-motion="true"]` / `.os-desktop[data-reduced-motion="true"]` 减动效对齐，且网格断点依赖视口 `@media` 而非容器查询。
- **更优替代方案**: 还原多行标准 CSS 格式，改用 `@container` 适配抽屉/弹窗宽度。

### 133. `apps/web/src/components/atlas/AtlasSourceCandidateReview.css`
- **行数**: `1`
- **职责**: 来源候选探测、检查与注册提案审核列表（`.atlas-candidate-review`）样式。
- **真实使用状态**: `ACTIVE`（被 `AtlasSourceCandidateReview.tsx` 与 `AtlasReviewedCardImport.tsx` 导入）。
- **目录与命名评判**: 单行 2.2KB 压缩 CSS；且被 `AtlasReviewedCardImport.tsx` 跨组件借用样式类，存在隐式耦合。
- **逻辑 / CSS 缺陷（精确 1-based 行号）**:
  - `L1`: 使用 `@media(max-width:600px)` 视口断点控制表单网格，在桌面分栏内失效；缺失宿主级 `data-reduce-motion` 属性适配。
- **更优替代方案**: 抽离共享审核卡片基础样式，格式化展开并改用 `@container` 容器查询。

### 134. `apps/web/src/components/atlas/PlatformSearchSessionPanel.css`
- **行数**: `26`
- **职责**: 招聘平台登录会话状态与实时检索面板（`.atlas-platform-session`）样式。
- **真实使用状态**: `ACTIVE`（被 `PlatformSearchSessionPanel.tsx` 导入）。
- **目录与命名评判**: 体量精简，建议随平台连接组件归入 `domains/atlas/features/platform-auth/`。
- **逻辑 / CSS 缺陷（精确 1-based 行号）**:
  - `L16-17`: `.is-warn strong { color: #d97706 }` 与 `.is-active strong { color: #2563eb }` 硬编码浅色模式深蓝/琥珀文字色，在深色面板（`[data-theme="dark"]`）下 `#2563eb` 对比度不足（低于 4.5:1），且无暗色模式覆盖。
- **更优替代方案**: 绑定支持 `light-dark()` 或主题感知的 `--color-warning-text` / `--color-accent` 令牌。

### 135. `apps/web/src/components/atlas/address-format.ts`
- **行数**: `100`
- **职责**: 将原始办公地址拆解并格式化为紧凑地图标签与详情双层展示文案（去重省市区前缀、剥离楼层房间噪音）。
- **真实使用状态**: `PARTIAL_DEAD_EXPORT`（`formatAtlasAddress` 等被 `map-focus.ts`、`prototypes/map-performance.ts`、`prototypes/MapLibrePrototype.tsx` 使用；导出类型 `AtlasAddressDisplayParts` 与 `FormattedAtlasAddress` 零外部生产/测试引用）。
- **目录与命名评判**: 纯领域格式化工具函数，被底层 `prototypes/` 反向依赖，应下沉至 `@better-me/opportunities` 或 `domains/atlas/utils/address-format.ts`。
- **逻辑 / 性能 / 国际化缺陷（精确 1-based 行号）**:
  - `L14-20`: `ADMIN_PREFIX_RE`、`TRAILING_STREET_BLOCK_RE`、`FLOOR_NOISE_RE` 100% 仅针对中文地址后缀（`省|市|自治区|区|县|路|街|大道|弄|巷|号|栋|层|室`）设计，对海外英文/欧洲/日韩地址（如 `"1600 Amphitheatre Pkwy, Suite 300, Mountain View, CA"`）完全退化为空操作。
  - `L17-18`: `TRAILING_STREET_BLOCK_RE` 含嵌套量词结构（`^.*?(?:...)(?:\s*(?:...|[...]+(?:...)))*$`），面对含大量数字与括号的超长异常地址文本时存在多项式回溯（ReDoS）开销隐患。
- **更优替代方案**: 改为线性扫描分段解析器（按国别/语言可插拔地址分词策略，兼顾国际 `Street / Suite / Floor / PostalCode` 格式），并清理未使用的两个导出类型。

### 136. `apps/web/src/components/atlas/admin-boundary-service.ts`
- **行数**: `530`
- **职责**: 加载、缓存并标准化中国省/市/区县三级行政边界 GeoJSON（优先读取本地打包资产，缺失时回退请求在线阿里云 DataV GeoJSON），输出地图叠加高亮数据。
- **真实使用状态**: `PARTIAL_DEAD_EXPORT`（被 `AtlasWorkspace.tsx` 与 `prototypes/types.ts` 导入；导出类型 `AdminBoundaryColors`、`AdminBoundaryLevel` 零引用，`ADMIN_BOUNDARY_COLORS` 与 `calculateGeoJsonBounds` 仅被单元测试引用）。
- **目录与命名评判**: 实质是纯中国行政区划服务（`china-admin-boundary-service.ts`），却以通用名 `admin-boundary-service.ts` 放在 `components/atlas/` 根目录。
- **逻辑 / 内存 / 隐私合规缺陷（精确 1-based 行号）**:
  - `L1-2, L28-43, L58-196`: 强绑定 `china-administrative` 数据包并硬编码打包沪/京/津/渝/粤/苏/浙 GeoJSON 及纯中文图层标题（`"省级行政边界"`、`"已选区县"`），海外模式无任何行政边界扩展接口。
  - `L62, L64-74`: 模块顶层 `boundaryMemoryCache = new Map()` 及 10 个模块级 GeoJSON 缓存变量无容量上限与 LRU 淘汰机制，用户遍历全国省市区后多份大型多边形 GeoJSON 常驻内存不释放。
  - `L138`: `const res = await fetch(asset.default); return await res.json();` 未检查 `res.ok`，若静态资源 404/网关返回 HTML 错误页会抛出模糊的 JSON 解析异常。
  - `L248-249, L274, L310, L416, L478`: **未声明第三方外联与信号丢失 Bug**——`fetchOnlineBoundary` 硬编码请求阿里云 `https://geo.datav.aliyun.com/areas_v3/bound/${codeStr}.json`（向第三方泄露用户正在检索的目标城市代码），且固定使用 `AbortSignal.timeout(3500)` **完全丢弃了调用方传入的取消 `signal`**，切换城市时旧请求无法及时中止。
  - `L267-269` vs `L29, L34-35`: 注释声称市级边界采用翡翠绿（`#10b981` / `#059669`），实际常量写为紫色（`#a855f7` / `#7c3aed`），注释与实现失步。
- **更优替代方案**: 用 `AbortSignal.any([callerSignal, AbortSignal.timeout(3500)])` 组合取消信号；为 `boundaryMemoryCache` 增加 `maxEntries = 24` 的 LRU 上限；离线边界改为可插拔自托管/本地 PMTiles 边界包，默认关闭未经用户授权的 `aliyun.com` 第三方请求。

### 137. `apps/web/src/components/atlas/aggregate-search.ts`
- **行数**: `146`
- **职责**: 并发调度多招聘来源执行聚合同步（`sync`），汇总新增/更新岗位计数、警告与失败来源状态。
- **真实使用状态**: `PARTIAL_DEAD_EXPORT`（被 `AtlasWorkspace.tsx` 与 `AtlasSearchProgress.tsx` 导入；`AtlasAggregateError`、`AtlasAggregateRequest`、`AtlasAggregateResult`、`AtlasAggregateSourceStatus` 4 个导出零外部引用，`AtlasAggregateOptions` 仅测试引用）。
- **目录与命名评判**: 属于服务编排逻辑而非 UI 组件，应迁至 `domains/atlas/services/aggregate-search.ts`。
- **逻辑 / 一致性缺陷（精确 1-based 行号）**:
  - `L37` vs `L77`: JSDoc 声明并发度参数 `concurrency` 允许范围为 `1–8`，但 `L77` 运行时校验实际放宽为 `concurrency < 1 || concurrency > 16`。
  - `L48-54` vs `L122, L135`: **状态机置位过早 Bug**——`L48-54` 专门区分了 HTTP `429 rate-limited` 表示“服务端在启动新任务前已确定性拒绝本次请求”，但 `L122` 在调用 `await options.sync(...)` **之前**就提前执行了 `dispatched = true`，导致一旦 `sync` 抛出 `rate-limited` 进入 `L135` `catch` 分支，`if (dispatched) state.outcomeUnknown = true` 被无条件触发，把确定未执行的限流拒绝误报为“结果未知（可能已落盘）”。
  - `L45, L53, L126`: 错误与提示文案全部硬编码中文。
- **更优替代方案**: 仅在非启动前确定性拒绝（排除 `invalid-input` / `rate-limited` / `401` / `403`）时才标记 `outcomeUnknown = true`；统一 JSDoc 与运行时并发上限常量，清理未使用的冗余导出类型。

### 138. `apps/web/src/components/atlas/ai-job-relevance.ts`
- **行数**: `1`
- **职责**: 单行透传重导出 `@better-me/opportunities` 中的 AI 岗位相关性与渗透率分析函数。
- **真实使用状态**: `ACTIVE`（被 `compute-worker.ts`、`client.ts`、`use-computed-metadata.ts`、`AtlasJobDetail.tsx`、`AtlasJobCardContent.tsx` 5 个同域文件导入）。
- **目录与命名评判**: 零增值单行代理文件（`export * from "@better-me/opportunities"` 的子集），留在 `components/atlas/` 徒增文件数与模块跳转层级。
- **逻辑缺陷（精确行号）**:
  - `L1`: 无独立逻辑，仅做同构符号转发。
- **更优替代方案**: 让 5 个消费方直接从 `@better-me/opportunities` 导入对应符号，删除此 1 行中转文件。

### 139. `apps/web/src/components/atlas/atlas-activity.css`
- **行数**: `230`
- **职责**: Atlas 顶部实时活动状态条、采集统计胶丸与窄栏折叠样式（第二代样式层子文件）。
- **真实使用状态**: `ACTIVE`（被 `atlas-experience.css:2` 通过 `@import "./atlas-activity.css"` 加载；1 个测试引用）。
- **目录与命名评判**: 历史增量补丁样式表之一，其中的字号与间距在后续 `atlas-readability.css:11-31`、`atlas-desktop-layout.css:148-157, 249-259` 及 `atlas-spatial-craft.css` 中被大面积二次覆盖。
- **逻辑 / CSS 缺陷（精确 1-based 行号）**:
  - `L29-31, L109-124` vs `L125-131`: 同时混用面板宽度属性选择器 `[data-pane-layout="narrow"]` 与浏览器视口查询 `@media (max-width: 1100px)`，当分栏布局与视口宽度不一致时断点行为互相打架。
  - `L222-230`: 仅支持 `@media (prefers-reduced-motion: reduce)`，未对齐 `html[data-reduce-motion="true"]` 与 `.os-desktop[data-reduced-motion="true"]`。
- **更优替代方案**: 废除 `@import` 瀑布链，将仍生效的活动状态条规则合并进单一 `@layer atlas.chrome` 模块，删除已被后代层覆盖的死规则。

### 140. `apps/web/src/components/atlas/atlas-art.css`
- **行数**: `50`
- **职责**: 空状态插画卡片（`.atlas-empty`）、装饰网格背景与引导按钮样式。
- **真实使用状态**: `ACTIVE`（被 `atlas-experience.css:1` `@import` 加载；1 个测试引用）。
- **目录与命名评判**: 碎片化装饰样式补丁，应并入空状态组件专属样式。
- **逻辑 / CSS 缺陷（精确 1-based 行号）**:
  - `L26`: `.atlas-empty button` 使用 `!important` 强行拔高按钮圆角/边距以压制 `atlas.css:1` 的全局 `.atlas-workspace button` 规则。
  - `L37-39`: 仅声明 `@media (prefers-reduced-motion: reduce)`，缺少宿主级 `data-reduce-motion` 属性选择器。
- **更优替代方案**: 将 `.atlas-empty` 封装为独立组件 CSS Module，移除 `!important`。

### 141. `apps/web/src/components/atlas/atlas-command-center.css`
- **行数**: `351`
- **职责**: 第三代“指挥中心（Command Center）”布局改造层，重排搜索顶栏、主网格、结果列表标题及宿主顶栏紧凑化联动。
- **真实使用状态**: `ACTIVE`（被 `AtlasWorkspace.tsx` 直接导入；1 个测试引用）。
- **目录与命名评判**: 典型的迭代覆盖补丁层——不仅覆盖 `atlas.css` 与 `atlas-experience.css`，**甚至在同一文件内部前后自我推翻**，随后又被 `atlas-desktop-layout.css` 和 `atlas-spatial-craft.css` 再次推翻。
- **逻辑 / CSS 缺陷（精确 1-based 行号）**:
  - `L2` vs `L35`、`L11` vs `L318`、`L23` vs `L260`、`L28` vs `L266`: 同一文件内对 `.atlas-command-center`、`.atlas-job-locate`、`.atlas-results-heading`、`.atlas-background-enrichment` 重复定义并自我覆盖。
  - `L184-189` vs `L200-203`: **16 行内自相矛盾规则**——`L184-189` 刚为 `[data-pane-layout="narrow"] .atlas-search-fields` 精心定义了双列网格与 `select` / `.atlas-region-search` 布局，紧接着 `L200-203` 就对同一选择器写死 `display: none` 将其隐藏（而后在 `atlas-spatial-craft.css:1794-1844` 又被第三次改回显示！）。
  - `L220-235`: **向上越界篡改宿主壳层 Bug**——通过全局 `:has()` 选择器 `.studio-workspace:has(> .secondary-workspace:not([hidden]) .atlas-workspace) > .studio-header` 反向修改外部宿主 Shell 的 Header 样式，且 `L228` 硬编码匹配中文无障碍属性 `[aria-label="界面主题"]`，切换英文界面（`aria-label="Theme"`）时选择器立刻失效！
- **更优替代方案**: 彻底取缔 `.studio-workspace:has(...)` 跨工作区反向侵入与 `[aria-label="界面主题"]` 文案耦合（改为宿主布局 Context / `data-shell-compact` 属性驱动），将该文件有效规则归并入统一布局层后退役此补丁文件。

### 142. `apps/web/src/components/atlas/atlas-desktop-layout.css`
- **行数**: `272`
- **职责**: 第四代桌面端宽屏工具栏、搜索栏弹性排布与设置弹窗布局覆盖层。
- **真实使用状态**: `ACTIVE`（被 `AtlasWorkspace.tsx` 直接导入）。
- **目录与命名评判**: 第四层叠床架屋样式补丁，`L1-32` 重写 `atlas-command-center.css` 的搜索栏规则后，自身又被第五层 `atlas-spatial-craft.css:6-250, 354-487` 全盘重写。
- **逻辑 / CSS 缺陷（精确 1-based 行号）**:
  - `L1-32, L148-157, L249-259`: 与 `atlas-command-center.css`、`atlas-activity.css`、`atlas-spatial-craft.css` 形成四重同选择器覆盖，导致开发者修改宽度/间距时必须同时排查 4 个文件。
  - `L68`: 使用 ID 选择器 `#atlas-settings-status`（特异性 `(1,0,0)`），破坏类选择器级联一致性，且同屏多实例挂载时存在重复 ID 隐患。
- **更优替代方案**: 将仍未被 `atlas-spatial-craft.css` 覆盖的少量弹窗布局规则提取至对应 Dialog 组件样式中，整并删除此过渡层文件。

### 143. `apps/web/src/components/atlas/atlas-experience.css`
- **行数**: `253`
- **职责**: 第二代视觉升级入口样式表，顶层通过 6 条 `@import` 聚合子样式表，并覆盖卡片圆角、阴影与底部内边距。
- **真实使用状态**: `ACTIVE`（被 `AtlasWorkspace.tsx` 导入；8 个测试引用）。
- **目录与命名评判**: 聚合器 + 覆盖补丁混合体，是五代 CSS 级联膨胀的起点。
- **逻辑 / CSS / 性能缺陷（精确 1-based 行号）**:
  - `L1-6`: 连续 6 条运行时 CSS `@import`（`atlas-art.css`、`atlas-activity.css`、`atlas-spatial.css`、`atlas-refinement.css`、`atlas-readability.css`、`atlas-map-controls.css`），在开发态或非内联构建下制造串行 CSS 请求瀑布。
  - `L85, L91, L135, L174`: 4 处 `!important` 强行接管旧版 `atlas.css` 规则。
  - `L246-250`: 为桌宠启动器硬编码 `.atlas-results { padding-bottom: 112px }`，直接引发后续 `atlas-spatial-craft.css:1076, 1089, 1499` 用更高特异性反复清零该留白。
  - `L237-244`: 仅支持 `@media (prefers-reduced-motion: reduce)`，缺失宿主 `data-reduce-motion` 属性对齐。
- **更优替代方案**: 改由 TypeScript/构建入口显式按 `@layer` 导入整理后的组件样式表，移除 `@import` 链与死覆盖规则。

### 144. `apps/web/src/components/atlas/atlas-filter-presets.ts`
- **行数**: `151`
- **职责**: 定义外企/海外国别分组预设（北美/欧洲/亚太等）、招聘平台筛选项、薪资区间、距离与发布时间快捷筛选常量及标签格式化函数。
- **真实使用状态**: `PARTIAL_DEAD_EXPORT`（被 `AtlasWorkspace.tsx`、`AtlasPrimarySearchBar.tsx`、`atlas-search-plan.ts`、`AtlasQuickFilters.tsx`、`AtlasSettingsModalBody.tsx` 导入；导出常量 `DEFAULT_FOREIGN_CONTROLLER_CODES` 与类型 `ForeignRegionGroupId` 零外部引用）。
- **目录与命名评判**: 筛选领域配置模块，应迁至 `domains/atlas/model/filter-presets.ts`。
- **逻辑 / 国际化 / 地域偏见缺陷（精确 1-based 行号）**:
  - `L6, L9-21, L81-86`: **英文界面漏出中文国名 Bug**——`L6` 在模块加载时写死 `const regionNames = new Intl.DisplayNames(["zh"], { type: "region" })`；尽管 `L81` 的 `foreignOriginLabel(origin, locale = "zh")` 接收 `locale = "en"` 参数并翻译了分组标签（`group.enLabel`），但对具体 ISO 国家代码（如 `"US"`、`"DE"`）在 `L85` 直接回退调用 `countryName(origin)`，导致英文 UI 下依然渲染 `"美国"`、`"德国"`、`"待核实"`！
  - `L113-151`: `PLATFORM_FILTER_OPTIONS`（硬编码 `51Job`、`BOSS直聘`、`猎聘`、`腾讯招聘`）、`SALARY_FILTER_OPTIONS`（硬编码人民币月薪 `"10k-20k"` 等无币种说明标签）、`DISTANCE_FILTER_OPTIONS`、`PUBLICATION_FILTER_OPTIONS` 全部为纯中文硬编码常量，不支持双语或海外币种年薪/时薪切换。
- **更优替代方案**: 按 `locale` 惰性缓存 `Map<Locale, Intl.DisplayNames>` 实例修复 `countryName(code, locale)`；将平台、币种薪资档位改为 locale + 市场区域（Region Profile）驱动的可配置字典，删除未使用的 2 个死导出。

### 145. `apps/web/src/components/atlas/atlas-harvest-progress.css`
- **行数**: `140`
- **职责**: 早期采集进度横幅、阶段节点与微缩徽章样式。
- **真实使用状态**: `ACTIVE`（被 `AtlasWorkspace.tsx` 导入；2 个测试引用）。
- **目录与命名评判**: 大部分字号与布局（如 `L41, 50, 64, 66` 的 `9px–10px` 字号）已被 `atlas-readability.css:62-287` 逐条点名覆盖为 `12px–14px`，两份文件并存造成双倍 CSS 体积与理解歧义。
- **逻辑 / CSS 缺陷（精确 1-based 行号）**:
  - `L41, L50, L64, L66`: 原始极小字号规则实际已失效，被 `atlas-readability.css` 遮蔽。
  - `L132-135`: 仅声明 `@media (prefers-reduced-motion: reduce)`，缺失 `html[data-reduce-motion="true"]` 与 `.os-desktop[data-reduced-motion="true"]` 适配。
- **更优替代方案**: 将 `atlas-readability.css` 的最终字号直接合入单一 `harvest-progress.css` 组件样式表，删除冗余覆盖层。

### 146. `apps/web/src/components/atlas/atlas-live-harvest-notice.ts`
- **行数**: `47`
- **职责**: 根据实时平台采集完成度、人机验证拦截与卡片提交回执拼装顶部用户提示文案。
- **真实使用状态**: `ACTIVE`（被 `AtlasWorkspace.tsx` 导入；1 个测试引用）。
- **目录与命名评判**: 纯展示文案格式化工具，应归入 `domains/atlas/features/harvest/`。
- **逻辑 / 国际化 / 平台耦合缺陷（精确 1-based 行号）**:
  - `L15-17`: 硬编码特判 `entry.provider === "boss"` 输出专属中文提示，平台特判散落在通用通知构造函数内而非由 Adapter 元数据声明。
  - `L9-45`: 100% 硬编码中文自然语言拼接，无 `locale` 参数或结构化状态码输出。
- **更优替代方案**: 由各平台 Adapter 元数据提供 `verificationHintKey`，通知层返回结构化 `{ code, params }` 交由 i18n 层渲染双语文案。

### 147. `apps/web/src/components/atlas/atlas-live-platform-quick-search.css`
- **行数**: `398`
- **职责**: 实时招聘平台快捷采集抽屉/卡片、扩大范围按钮（`.atlas-live-broader-btn`）与平台勾选网格样式。
- **真实使用状态**: `ACTIVE`（被 `AtlasLivePlatformQuickSearch.tsx` 导入）。
- **目录与命名评判**: 组件级样式表，应与 `AtlasLivePlatformQuickSearch.tsx` 同目录迁入 `domains/atlas/features/quick-search/`。
- **逻辑 / CSS 缺陷（精确 1-based 行号）**:
  - `L54-69`: 单个 `.atlas-live-broader-btn` 规则块内连用 **9 个 `!important`**（背景、边框、文字色、字号、圆角、内边距全部 `!important`），只为冲破 `.atlas-workspace button` 的级联污染。
  - `L360-363`: 在全局 CSS 命名空间定义通用名 `@keyframes fadeIn`，易与宿主其他模块的同名 `@keyframes fadeIn`（若起止位移/透明度不同）发生静默覆盖冲突。
  - `L385-398`: 仅支持 `@media (prefers-reduced-motion: reduce)`，漏掉宿主 `data-reduce-motion` 属性选择器。
- **更优替代方案**: 改用组件前缀 `@keyframes atlas-quick-search-fade-in`（或 CSS Modules 局部作用域），清除 `.atlas-workspace button` 宽泛重置后移除 9 处 `!important`。

### 148. `apps/web/src/components/atlas/atlas-map-controls.css`
- **行数**: `221`
- **职责**: 第二代地图右上角图层切换器、模式胶囊与浮动控件样式。
- **真实使用状态**: `ACTIVE`（被 `atlas-experience.css:6` `@import` 加载；1 个测试引用）。
- **目录与命名评判**: 绝大多数视觉属性已被第五代 `atlas-spatial-craft.css:708-815` 与 `map-interactions.css:585-968` 覆盖，属于半废弃中间层。
- **逻辑 / CSS 缺陷（精确 1-based 行号）**:
  - `L46-48, L89, L187-190`: 多处 `!important` 覆盖定位与按钮边框，且与 `atlas-spatial-craft.css` 再次叠压。
  - `L213-221`: 缺少 `html[data-reduce-motion="true"]` / `.os-desktop[data-reduced-motion="true"]` 对齐。
- **更优替代方案**: 清理已被 `atlas-spatial-craft.css` 遮蔽的死规则，将地图 HUD 控件统一下沉至单一 `map-hud.css`。

### 149. `apps/web/src/components/atlas/atlas-nearby-radar.css`
- **行数**: `413`
- **职责**: “附近企业雷达”浮动抽屉、距离圈层筛选胶丸、职能标签与周边办公点列表卡片样式。
- **真实使用状态**: `ACTIVE`（被 `AtlasWorkspace.tsx` 导入）。
- **目录与命名评判**: 名为“附近雷达”局部样式表，却在文件开头越界修改主岗位列表滚动容器样式。
- **逻辑 / CSS 缺陷（精确 1-based 行号）**:
  - `L1-17`: **样式作用域越界污染**——在 `atlas-nearby-radar.css` 顶部直接改写全局 `.atlas-results` 与 `.atlas-job-list` 的 `overflow-y`、`min-height` 与 `padding`，导致之后 `atlas-spatial-craft.css:1048-1078` 不得不用 `(0,6,0)` 特异性重新夺回 `.atlas-results` 滚动控制权。
  - `L399-413`: 仅处理 `@media (prefers-reduced-motion: reduce)`，缺失宿主 `data-reduce-motion` 属性适配。
- **更优替代方案**: 删除 `L1-17` 对 `.atlas-results` 的跨组件污染，将 `.atlas-nearby-*` 封装为随 `AtlasNearbyRadar` 懒加载的独立 CSS Module。

### 150. `apps/web/src/components/atlas/atlas-precision.css`
- **行数**: `216`
- **职责**: 地点精度等级徽章（精确门牌 / 街道估算 / 城市级参考点）及城市光晕提示条（`.atlas-city-halo`）样式。
- **真实使用状态**: `ACTIVE`（被 `AtlasWorkspace.tsx` 导入）。
- **目录与命名评判**: 职责单一明确，建议归入 `domains/atlas/styles/precision-badges.css`。
- **逻辑 / CSS / 主题缺陷（精确 1-based 行号）**:
  - `L128-150`: **暗色模式可读性与撞色缺陷**——`.atlas-city-halo` 硬编码浅米黄底配深棕字（`background: #fffdf3; color: #43330e; border-color: #e9d9a8`），全文件无对应 `[data-theme="dark"]` 覆盖，深色模式下刺眼且与深色地图 HUD 割裂。
  - `L208-216`: 仅支持 `@media (prefers-reduced-motion: reduce)`，缺少 `html[data-reduce-motion="true"]` 与 `.os-desktop[data-reduced-motion="true"]`。
- **更优替代方案**: 为 `.atlas-city-halo` 改用 `color-mix(in srgb, var(--color-warning, #f59e0b) 12%, var(--color-panel))` 与 `var(--color-ink)` 实现亮/暗主题自动适配。

### 151. `apps/web/src/components/atlas/atlas-readability.css`
- **行数**: `464`
- **职责**: 专职“字号放大补丁层”——文件头部注释坦言用于把 `atlas-experience.css`、`atlas-harvest-progress.css`、`background-enrichment.css` 中过小的 `9px–11px` 字号强行拔高到 `12px–16px`。
- **真实使用状态**: `ACTIVE`（被 `atlas-experience.css:5` `@import` 加载；1 个测试引用）。
- **目录与命名评判**: **反模式典范（Patch-over-Patch Stylesheet）**——不直接去原文件把 `font-size: 9px` 改成 `12px`，而是新建一个 464 行的覆盖样式表把所有选择器重写一遍，之后它自己又被 `atlas-spatial-craft.css` 第三次覆盖。
- **逻辑 / CSS 缺陷（精确 1-based 行号）**:
  - `L1-464`: 全文件几乎 100% 由更高特异性的重复选择器构成（覆盖 `.atlas-activity`、`.atlas-live-harvest-*`、`.atlas-background-enrichment`、`.atlas-job-card` 等），直接使 CSS 规则解析与调试复杂度翻倍。
- **更优替代方案**: 将经确认的 `12px–16px` 排版字号令牌直接回写到对应组件源样式表中，**整体删除这 464 行纯补丁文件**。

### 152. `apps/web/src/components/atlas/atlas-refinement.css`
- **行数**: `76`
- **职责**: 第二代“二次精修补丁（Second-pass finish）”，微调暗色模式 `--color-accent`、分割线与按钮质感。
- **真实使用状态**: `ACTIVE`（被 `atlas-experience.css:4` `@import` 加载）。
- **目录与命名评判**: 与 `atlas-readability.css` 相同的历史增量补丁层，命名无业务语义。
- **逻辑 / CSS 缺陷（精确 1-based 行号）**:
  - `L10-13`: 在 `[data-theme="dark"] .atlas-experience` 下将 `--color-accent` 篡改为灰紫浅色 `#ced3e4`，导致使用 `background: var(--color-accent); color: #fff` 的主按钮（如 `recruitment-accounts.css:97-98`）在暗色模式下出现浅灰底配白字的低对比度隐患，迫使后续 `atlas-spatial-craft.css` 用渐变与 `!important` 再次覆写按钮背景。
- **更优替代方案**: 区分 `--color-accent`（品牌主色）与 `--color-accent-ink`（文字高亮色）两个独立语义令牌，将有效令牌合入主题根定义后删除此补丁文件。

### 153. `apps/web/src/components/atlas/atlas-search-plan.ts`
- **行数**: `84`
- **职责**: 将当前 UI 搜索状态（关键词、国内省市选择或全球国别选择）编译为本地索引 `QueryOptions` 与实时采集 `OpportunityHarvestInput`。
- **真实使用状态**: `ACTIVE`（被 `AtlasWorkspace.tsx`、`AtlasLivePlatformQuickSearch.tsx`、`PlatformSearchLinks.tsx` 导入；1 个测试引用）。
- **目录与命名评判**: 搜索查询规划纯函数，应迁至 `domains/atlas/model/search-plan.ts`。
- **逻辑 / 国际化 / 地域偏见缺陷（精确 1-based 行号）**:
  - `L29-30`: 硬编码中国四大直辖市代码前缀 `["11", "12", "31", "50"]` 特殊分支。
  - `L53`: **全球模式检索词强塞中文国名 Bug**——在全球模式（`mode === "global"`）选择了具体 `countryCode`（如 `"US"`、`"DE"`、`"SG"`）时，调用固定中文的 `countryName(countryCode)` 将 `harvestInput.region` 设为 `"美国"` / `"德国"` / `"新加坡"`，导致面向 LinkedIn / Indeed / Seek / 海外 ATS 的英文实时搜索请求被注入中文地区过滤词而召回率暴跌！
- **更优替代方案**: 全球模式在 `harvestInput` 中传递结构化 ISO `countryCode`（由各平台 Adapter 按目标站点语言映射为 `"United States"` / `"Germany"` 或站点 location ID），绝不把 UI 中文显示名当作跨国搜索引擎查询词。

### 154. `apps/web/src/components/atlas/atlas-search-progress.css`
- **行数**: `95`
- **职责**: 聚合检索采集状态雷达指示器（`.atlas-acquisition`、`.atlas-acquisition-radar`）与来源进度列表样式。
- **真实使用状态**: `ACTIVE`（被 `AtlasSearchProgress.tsx` 导入）。
- **目录与命名评判**: 组件同名配套样式表，建议随 `AtlasSearchProgress.tsx` 迁入 `domains/atlas/components/search-progress/`。
- **逻辑 / 性能缺陷（精确 1-based 行号）**:
  - `L26-30`: **空闲态常驻 GPU 合成器掉帧 Bug**——`L21-25`（外环呼吸）与 `L42-45`（扫描条）都正确限定了 `.atlas-acquisition.is-busy` 才启动无限动画，唯独 `L26-30` 的 `.atlas-acquisition-radar > span` **漏写了 `.is-busy` 限定符**，无条件挂载 `animation: atlas-acquisition-sweep 3.5s linear infinite`！只要该组件在 DOM 中（哪怕采集早已结束处于空闲态），浏览器合成线程就永久以 60fps 持续重绘旋转扫描扇区。
  - `L84-95`: 仅声明 `@media (prefers-reduced-motion: reduce)`，未覆盖 `html[data-reduce-motion="true"]` 与 `.os-desktop[data-reduced-motion="true"]`。
- **更优替代方案**: 将 `L26` 选择器改为 `.atlas-acquisition.is-busy .atlas-acquisition-radar > span`（静止态 `animation: none`），并补齐宿主减动效属性选择器。

### 155. `apps/web/src/components/atlas/atlas-spatial-craft.css`
- **行数**: `2,177`
- **职责**: 第五代“空间精工（Spatial Craft）”巨型总覆盖样式表，重塑顶部胶囊搜索栏、工作台分栏工具条、地图浮动 HUD/图例/透镜栏、岗位卡片列表与选中态、快捷筛选胶丸及全套深色/窄栏响应式表现。
- **真实使用状态**: `ACTIVE`（被 `AtlasWorkspace.tsx` 直接导入；1 个测试引用）。
- **大文件拆分方案（>=600 行具象拆解，目标单文件 <=480 行）**:
  1. `domains/atlas/styles/command-capsule-bar.css`（~355 行）：迁出顶部搜索胶囊、地区选择器、主 CTA 按钮与状态灯样式（原 `L1-352`）。
  2. `domains/atlas/styles/workbench-toolbar.css`（~140 行）：迁出分栏布局预设切换条、分割条手柄与面板头部（原 `L353-488`）。
  3. `domains/atlas/styles/map-floating-hud.css`（~460 行）：迁出地图四角悬浮胶囊、2D/3D/卫星图层切换器、透镜栏与地图状态浮层（原 `L489-1043`）。
  4. `domains/atlas/styles/job-list-and-cards.css`（~480 行）：迁出 `.atlas-results` 滚动视口、快捷筛选胶丸栏与 `.atlas-job-card` 卡片视觉层次（原 `L1044-1676`）。
  5. `domains/atlas/styles/atlas-dark-and-responsive.css`（~450 行）：在清除前四代冗余覆盖后，收敛深色令牌映射、窄面板 `@container` 规则与减动效总表（原 `L1677-2177`）。
- **目录与命名评判**: 单文件 2,177 行，居整个 Batch 2B 体量之首；本质是用一把“最高特异性大锤”把前四代未清理的 CSS 全砸平一遍。
- **逻辑 / CSS / 性能缺陷（精确 1-based 行号）**:
  - `L1046-1048`: 注释直言必须堆叠 `.atlas-workspace.atlas-experience.atlas-command-center ...` 凑满 `(0,6,0)` 特异性才能压过 `atlas-nearby-radar.css` 与 `atlas-experience.css`。
  - `L1055-1058`: 在长列表容器 `.atlas-results` 上永久开启 `will-change: scroll-position` + `transform: translate3d(0, 0, 0)` + `contain: layout style paint`，大视口高分屏下常驻占用大块独立合成纹理显存，且 `contain: paint` 会直接裁切卡片内部溢出的下拉菜单或 Tooltip。
  - `L1315-1460, L1714-1733, L1756`: 累计 **24+ 处 `!important`** 用于压制早期样式层卡片边框、选中高亮与深色背景。
  - `L2138-2159` vs `L2164-2176`: **减动效选择器漏项不一致**——系统级 `@media (prefers-reduced-motion: reduce)`（`L2138-2159`）包含了 `.atlas-filter-pills button`、`.atlas-map-layer-switcher button`、`.atlas-workbench-toolbar button`、`.atlas-scene-sourcebar button`，但紧随其后的 `html[data-reduce-motion="true"]`（`L2164-2176`）漏掉了这 4 组高频交互按钮！
- **更优替代方案**: 引入原生 CSS `@layer atlas.reset, atlas.base, atlas.components, atlas.utilities;` 彻底消除 `(0,6,0)` 选择器堆叠与 24 处 `!important`；按上述 5 个职责文件拆分并移除前四代已被完全覆盖的旧规则。

### 156. `apps/web/src/components/atlas/atlas-spatial.css`
- **行数**: `92`
- **职责**: 第二代地图视口圆角边框、焦点光环（`:has(button:focus-visible)`）与底图切换过渡样式。
- **真实使用状态**: `ACTIVE`（被 `atlas-experience.css:3` `@import` 加载；1 个测试引用）。
- **目录与命名评判**: 中间演化层碎片文件，多数圆角与阴影已被 `atlas-spatial-craft.css:489+` 覆盖。
- **逻辑 / CSS 缺陷（精确 1-based 行号）**:
  - `L89-92`: 仅声明 `@media (prefers-reduced-motion: reduce)`，未同步 `html[data-reduce-motion="true"]` 与 `.os-desktop[data-reduced-motion="true"]`。
- **更优替代方案**: 将仍有效的 `:has(button:focus-visible)` 无障碍焦点环合入 `AtlasMapViewport` 专属样式表后移除此文件。

### 157. `apps/web/src/components/atlas/atlas-workbench.css`
- **行数**: `181`
- **职责**: 三栏可拖拽调宽/换序工作台（`AtlasWorkbench.tsx`）的网格容器、分割线拖拽手柄、面板菜单与拖拽幽灵预览样式。
- **真实使用状态**: `ACTIVE`（被 `AtlasWorkbench.tsx` 导入）。
- **目录与命名评判**: 与 `AtlasWorkbench.tsx` 一一对应，边界相对干净，应迁入 `domains/atlas/components/workbench/`。
- **逻辑 / 性能缺陷（精确 1-based 行号）**:
  - `L73, L133`: 在 `.atlas-pane-menu > div` 与 `.atlas-workbench-drag-ghost` 上静态常驻声明 `will-change: transform, opacity`，违反仅在交互激活态（`:active` / `.is-dragging`）提升合成层的性能准则。
  - `L172-181`: 缺少宿主 `html[data-reduce-motion="true"]` / `.os-desktop[data-reduced-motion="true"]` 适配。
- **更优替代方案**: 仅在拖拽进行态（`.is-dragging`）或菜单展开动画期间动态挂载 `will-change`，补齐宿主减动效选择器。

### 158. `apps/web/src/components/atlas/atlas.css`
- **行数**: `1,369`
- **职责**: 第一代 Atlas 全家桶基础样式表（`L1-282` 为每行一条规则的压缩历史底座）+ 后续不断往文件尾部追加的实时采集进度流、快捷筛选栏、AI 渗透率徽章拆解卡片及来源异常横幅样式。
- **真实使用状态**: `ACTIVE`（被 `AtlasWorkspace.tsx` 与**跨模块的 `SkillEvidenceAtlas.tsx`** 同时导入；8 个测试引用）。
- **大文件拆分方案（>=600 行具象拆解，目标单文件 <=340 行）**:
  1. `components/skill-evidence/skill-evidence-atlas.css`（~90 行）：剥离 `SkillEvidenceAtlas.tsx` 实际消费的基础容器/徽章样式，切断简历技能图谱组件对 1,369 行岗位地图样式表的跨领域寄生依赖！
  2. `domains/atlas/styles/atlas-base-tokens.css`（~190 行）：格式化并审计原 `L1-282` 压缩底座，剔除 ~70% 已被 `atlas-spatial-craft.css` 永久覆盖的废弃选择器，仅保留仍在生效的语义令牌与表单基础规则。
  3. `domains/atlas/features/harvest/live-harvest-stream.css`（~260 行）：迁出实时采集覆盖率折叠流与进度条样式（原 `L11-65, L421-545`）。
  4. `domains/atlas/components/job-card/ai-penetration-card.css`（~320 行）：迁出 AI 相关性徽章、渗透率评分条与技能标签组（原 `L304-420, L546-948`）。
  5. `domains/atlas/features/harvest/source-status-banner.css`（~330 行）：迁出多平台异常诊断横幅、操作按钮与修复指引卡片（原 `L949-1369`）。
- **目录与命名评判**: 严重历史包袱大泥球——前半截是 minified 遗留代码，后半截塞入 4 个独立特性的千行样式，且被非地图组件 `SkillEvidenceAtlas.tsx` 误引导致代码分割失效。
- **逻辑 / CSS / 性能缺陷（精确 1-based 行号）**:
  - `L1` vs `L174`（`.atlas-workspace`）、`L37` vs `L39`（**仅隔 2 行直接自我覆盖** `.atlas-live-harvest-coverage details[data-state="error"] .atlas-live-harvest-provider-name i` 的颜色）、`L70` vs `L101`（`.atlas-searchbar`）、`L120` vs `L229`（`[data-pane-layout="wide"] .atlas-main-grid`）、`L128` vs `L284` vs `L334`（**三次重复定义** `.atlas-results-heading`）：严重同文件重复定义与死代码堆积。
  - `L18, L86, L295, L530, L699-782`: 多处 `!important` 散落，其中 `L1` 的 `.atlas-workspace button` 无差别重置整个工作区所有 `<button>`，成为迫使下游十几个组件样式表写 `!important` 或双选择器提权的罪魁祸首。
  - `L473, L585`: **常驻无限动画消耗性能**——`.atlas-live-harvest-progress-fill`（`L473`）与每张岗位卡片上的 `.atlas-ai-sparkle-icon`（`L585`，`animation: aiSparklePulse 2s infinite ease-in-out`）在列表挂载期间无休止运行动画，同屏渲染数十张 AI 岗位卡片时持续触发主线程/合成线程重绘。
  - `L916-942`: **全局无前缀类名污染**——在 `atlas.css` 顶层直接声明未加 `.atlas-*` 作用域限定的 `.skills-label`、`.skills-pill-group`、`.skill-pill`，一旦加载即污染简历编辑区与全局技能标签样式！
- **更优替代方案**: 按上述 5 文件拆分，将 `.atlas-workspace button` 改为 `:where(.atlas-workspace button)`（零特异性底座，彻底解放下游组件无需再写 `!important`），为 `.skill-pill` 补齐 `.atlas-ai-breakdown` 作用域前缀，并将 `aiSparklePulse` 改为仅在卡片 `:hover` / `:focus-within` 时播放一次。

### 159. `apps/web/src/components/atlas/background-enrichment.css`
- **行数**: `24`
- **职责**: 后台自动补全状态提示条（`.atlas-background-enrichment`）基础样式。
- **真实使用状态**: `ACTIVE`（被 `AtlasWorkspace.tsx` 导入；2 个测试引用）。
- **目录与命名评判**: 虽仅 24 行，但同一 `.atlas-background-enrichment` 选择器又在 `atlas-experience.css:101`、`atlas-command-center.css:28-31, 266-273`、`atlas-readability.css:289-336` 中被四处分散覆写。
- **逻辑 / CSS 缺陷（精确 1-based 行号）**:
  - `L1-24`: 原始 `padding`、`font-size: 11px` 与背景规则实际上已被上述 3 个下游补丁文件逐项覆盖，保留此原始值只会误导维护者。
- **更优替代方案**: 将四处 `.atlas-background-enrichment` 规则收敛合并至这一个组件样式文件内，从其余 3 个全局覆盖表中删除相关选择器。

### 160. `apps/web/src/components/atlas/background-job-watch-client.ts`
- **行数**: `38`
- **职责**: 封装后台岗位巡检（Job Watch）工具路由的客户端调用（读取状态、立即巡检 `start`、开关 `enable`、确认通知 `acknowledge`）。
- **真实使用状态**: `ACTIVE`（被上层 `apps/web/src/components/BackgroundJobWatch.tsx` 导入）。
- **目录与命名评判**: 消费方 `BackgroundJobWatch.tsx` 位于 `components/` 根目录（属于宿主全局后台巡检能力），客户端却深藏在 `components/atlas/` 下，应迁至 `apps/web/src/services/background-job-watch-client.ts`。
- **逻辑 / 幂等性缺陷（精确 1-based 行号）**:
  - `L20, L27, L35`: **伪幂等键反模式**——`start`、`enable`、`acknowledge` 内部在每次函数调用时直接硬编码生成全新的 `{ ...options, idempotencyKey: crypto.randomUUID() }` 且不允许调用方传入既有 `idempotencyKey`（若调用方在 `options` 中传了也会被后面的 `idempotencyKey: crypto.randomUUID()` 覆盖！）。一旦网络超时后上层触发重试，每次重试都会携带全新 UUID，导致服务端幂等去重机制完全失效、重复触发巡检任务。
- **更优替代方案**: 改为 `idempotencyKey: options.idempotencyKey ?? crypto.randomUUID()`，允许调用方在同一次用户点击/重试周期内绑定稳定的幂等键。

### 161. `apps/web/src/components/atlas/baseline-reader.ts`
- **行数**: `77`
- **职责**: 分页流式拉取 `/api/v1/dataset/baseline` 大体量岗位索引基线，支持按 256/512/1024... 指数检查点向 UI 渐进推送可用中间数据集，并在收尾时做全表引用完整性校验。
- **真实使用状态**: `ACTIVE`（被 `snapshot-sync.ts` 导入）。
- **目录与命名评判**: 数据同步传输层模块，应迁入 `domains/atlas/transport/baseline-reader.ts`。
- **逻辑 / 架构越界 / 性能缺陷（精确 1-based 行号）**:
  - `L2-4`: **跨 App 源码直连越界**——直接通过 `../../../../job-service/src/dataset-baseline-contract` 与 `dataset-sync-contract` 导入后端服务私有目录文件。
  - `L55-58`: **渐进检查点全量拷贝排序与完整外键校验开销**——每到达一个中间检查点（`256, 512, 1024, 2048...`）且传入了 `onProgress` 时，都会对全部 8 张表执行浅拷贝 + 字符串全排序（`[...draft[table]].sort(...)`），再对整个中间数据集跑一遍 `validateAtlasDatasetReferences(dataset)`，在万级岗位流式加载时在主线程/同步链路产生重复 $O(N \log N)$ 阻塞。
- **更优替代方案**: 将 `dataset-baseline-contract` 与 `dataset-sync-contract` 下沉至共享契约包 `@better-me/opportunities`；服务端保证分页流按 ID 有序输出，客户端仅做归并追加并在最终 `done` 时执行一次全量外键校验。

### 162. `apps/web/src/components/atlas/boundary-geometry-normalization.ts`
- **行数**: `158`
- **职责**: 清洗并标准化行政区划 GeoJSON 几何坐标（将中国大陆范围内的 GCJ-02 火星坐标逆纠偏为 WGS-84，修复跨越反子午线或环方向异常的多边形）。
- **真实使用状态**: `PARTIAL_DEAD_EXPORT`（被 `admin-boundary-service.ts` 导入；导出类型 `BoundaryGeometryInput` 零外部引用）。
- **目录与命名评判**: 纯地理几何算法模块，应归入 `domains/atlas/geo/boundary-geometry-normalization.ts` 或 `@better-me/opportunities`。
- **逻辑 / 类型缺陷（精确 1-based 行号）**:
  - `L28, L31`: 导出的 `GeoJsonFeature` 与 `GeoJsonFeatureCollection` 接口在 `properties: Record<string, any>` 与 `crs?: any` 中使用了显式 `any`，削弱严格类型边界。
  - `L60-62`: `outOfChina` 采用粗略矩形框（经度 `73.66..135.05`、纬度 `3.86..53.55`）判定是否执行 GCJ-02→WGS-84 偏移——该巨型矩形会把矩形框内的周边国家/地区（如朝鲜半岛、日本九州/冲绳、越南北部、台湾及香港/澳门已为 WGS-84 的国际数据源）误判为需做 GCJ-02 逆偏移，若未来接入非 GCJ-02 国际边界源会产生 300–600 米坐标漂移。
- **更优替代方案**: 由数据源显式传入 `sourceCrs: "GCJ02" | "WGS84"` 参数决定是否纠偏，禁止仅凭粗粒度经纬度矩形猜测坐标系；将 `any` 替换为 `unknown` 并删除死导出 `BoundaryGeometryInput`。

### 163. `apps/web/src/components/atlas/browse-idb-cache.ts`
- **行数**: `468`
- **职责**: 基于浏览器 IndexedDB（`betterme-atlas-browse-cache-v1`）持久化缓存轻量级岗位浏览快照（`AtlasDataset`），提供水合时的毫秒级 Stale-While-Revalidate 首屏秒开能力。
- **真实使用状态**: `PARTIAL_DEAD_EXPORT`（被 `browse-reader.ts` 导入；`ATLAS_BROWSE_CACHE_MAX_ENTRIES`、`ATLAS_BROWSE_CACHE_VERSION`、`CachedAtlasBrowseEntry`、`normalizeBrowseCacheEndpoint` 4 个导出生产/测试均零外部引用，`ATLAS_BROWSE_CACHE_DB` 与 `ATLAS_BROWSE_CACHE_STORE` 仅测试引用）。
- **目录与命名评判**: 存储持久化模块，应迁至 `domains/atlas/storage/browse-idb-cache.ts`。
- **多租户安全 / 数据完整性缺陷（精确 1-based 行号）**:
  - `L14-18, L62-80, L293, L322-324, L399`: **P0 多租户跨账号数据串号泄漏**——主键生成器 `normalizeBrowseCacheEndpoint(endpoint)` 仅取服务 `url.origin`（如 `http://127.0.0.1:5178` 或线上同源 HTTPS 域名），**完全未纳入当前登录用户的 `ownerId` / Principal ID / Token 指纹**！在同一桌面客户端或共享浏览器切换账号后，新账号打开 Atlas 首屏会直接从 IndexedDB 读出并渲染上一位用户的全部缓存岗位、猎头渠道与企业记录，或覆盖他人缓存。
  - `L52-60, L156-166`: **边界抽样免检漏洞（Validation Bypass）**——`validateBoundaryRows` 为图省时，**仅对数组的第 0 行（`rows[0]`）和最后一行（`rows[rows.length - 1]`）调用 `schema.safeParse`**！当缓存中存在 5,000 条岗位时，中间第 `1..4998` 条记录即使因历史 Schema 升级或脏数据损坏而缺失必填字段，也会畅通无阻通过 `validateBrowseDatasetShape`，随后在渲染或 Worker 索引阶段引发运行时 `TypeError` 崩溃。
- **更优替代方案**: 将缓存主键升级为 `${ownerScope}::${normalizedOrigin}`（未获取到明确 `ownerScope` 时禁止落盘共享缓存），并在账号登出时按 `ownerScope` 精确清理；用编译型轻量结构守卫或 `schemaVersion` 强绑定迁移替代仅测首尾两行的侥幸抽样，收敛仅供内部使用的常量导出。

### 164. `apps/web/src/components/atlas/browse-reader.ts`
- **行数**: `227`
- **职责**: 管理轻量浏览快照（`/api/v1/atlas/browse`）读取、单岗位详情证据按需水合（`/api/v1/atlas/jobs/:id/evidence`）、内存 WeakSet 浏览投影标记及防抖回写 `browse-idb-cache`。
- **真实使用状态**: `PARTIAL_DEAD_EXPORT`（被 `client.ts`、`compute-client.ts`、`compute-worker.ts`、`compute-protocol.ts` 导入；导出类型 `CreateAtlasBrowseReaderOptions` 零外部引用）。
- **目录与命名评判**: 数据传输与缓存编排层，应迁至 `domains/atlas/transport/browse-reader.ts`。
- **逻辑 / 安全 / 架构缺陷（精确 1-based 行号）**:
  - `L13-14`: 跨 App 相对路径 `../../../../job-service/src/browse-contract` 与 `dataset-sync-contract` 越界直连后端源码。
  - `L40-59, L136-152`: **实时网络响应免检漏洞**——`fastParseLargeBrowseView` 直接把仅抽检数组第 `0` 行与第 `N-1` 行的 `validateBrowseDatasetShape` 用在了 **实时 HTTP `/api/v1/atlas/browse` 响应体**上（只要 `jobs.length > 500` 即跳过全量 Zod 校验），使中间记录失去契约边界防护。
  - `L76-90`: `pendingCacheWrites` 的 `setTimeout(..., 1500)` 异步落盘定时器无 `dispose()` / `flush()` 生命周期管理，工作区卸载或账号退出后未决定时器仍会把旧账号数据异步写入 IndexedDB。
  - `L117, L157`: 调用 `readCachedBrowseDataset(endpoint)` / `scheduleCacheWrite(endpoint, ...)` 时未透传任何 `ownerId` / `token` 隔离维度。
- **更优替代方案**: 将 `browse-contract` 下沉至 `@better-me/opportunities`；为 `createAtlasBrowseReader` 增加 `dispose()` 取消未决落盘任务并按 `ownerScope` 隔离缓存；对大数组使用预编译高性能校验器而非首尾抽样。

### 165. `apps/web/src/components/atlas/card-badges.ts`
- **行数**: `401`
- **职责**: 计算岗位列表卡片上的平台来源标签、发布时效徽章、外资/跨国信号标签、距离筛选匹配与通勤时长胶丸文案。
- **真实使用状态**: `PARTIAL_DEAD_EXPORT`（被 `AtlasWorkspace.tsx`、`AtlasJobCardContent.tsx`、`use-atlas-commute-housing.ts` 导入；`CardForeignSignalBadge`、`CardPlatformSourceHolder`、`formatForeignSignalBadges` 3 个导出零生产/测试引用，`matchCardDistance` 与 `matchCardPublication` 仅测试引用）。
- **目录与命名评判**: 卡片展示投影逻辑，应归入 `domains/atlas/model/card-badges.ts`。
- **逻辑 / 国际化 / 个人偏见缺陷（精确 1-based 行号）**:
  - `L24-42`: **严重创始人个人求职名单硬编码**——`formatCardPlatform` 在通用客户端代码中硬编码特定几家企业名称映射（`博世官网`、`ABB官网`、`Temporal官网`、`LaunchDarkly官网`、`Sentry官网`、`Hudl官网`），且不接收 `locale` 参数，英文界面下仍返回 `"招聘平台"` / `"博世官网"`。
  - `L68`: **英文界面混出中文汉字 Bug**——`formatCardPublication` 在 `locale === "en"` 且 `days > 90` 的估算日期分支中，错误返回了 `` `约${approxDate}` ``（残留中文 `"约"` 字）而非英文 `` `~${approxDate}` ``！
  - `L148`: **脆弱中文文案控制流 Bug**——`const isCrossCity = summary.reason.includes("跨城");` 通过在人类可读原因字符串里检索中文子串 `"跨城"` 来决定 UI 状态，一旦底层 `evaluateJobCommute` 国际化或措辞微调即静默失灵。
  - `L63, L305`: 内部直接调用实时 `Date.now()` 而未透传确定性基准时间 `now`，跨午夜边界或回放测试时筛选行为非确定性漂移。
- **更优替代方案**: 彻底清除硬编码个人目标企业名称，统一从 `SourceDefinition.attribution.label` 读取来源显示名；修复 `L68` 为 `~${approxDate}`；在 `JobCommuteSummary` 上暴露结构化布尔/枚举字段 `exceedsCityRadius: boolean` 替代 `.includes("跨城")`；清理 `formatForeignSignalBadges` 等死代码。

### 166. `apps/web/src/components/atlas/china-regions.ts`
- **行数**: `192`
- **职责**: 基于 `china-administrative` 构建中国省/市/区县级联字典、别名校验表与文本中已披露中国城市的逆向匹配器（`matchDisclosedChinaCities`）。
- **真实使用状态**: `PARTIAL_DEAD_EXPORT`（被 14 个前端模块导入；`ChinaRegionOption`、`DisclosedChinaCityMatch`、`DisclosedChinaLocation`、`ResolvedChinaRegionSelection` 4 个类型零引用，`getChinaRegionChildren` 与 `resolveChinaRegionSelection` 仅测试引用）。
- **目录与命名评判**: 命名明确标示了 `china-regions`，但作为通用数据解析能力被 `apps/web/src/lib/*` 跨层调用，应下沉至 `@better-me/opportunities` 的区域包插件中。
- **逻辑 / 性能缺陷（精确 1-based 行号）**:
  - `L49-54`: 模块 import 顶层立即同步遍历并若别名缺失直接 `throw new Error(...)`，无惰性初始化保护，任何上游行政区划 JSON 微调都会在首屏 bundle 加载阶段直接炸毁整个应用。
  - `L132-136, L173`: **未缓存高频全表扫描瓶颈**——与已缓存的 `cityNames` 不同，`provinceNames(province)` 没有任何记忆化缓存，每次调用都对约 3,000 个 `allNamedNodes` 执行 `.some((other) => other.code !== province.code && other.name.includes(short))` 字符串扫描；在批量导入卡片逐条调用 `matchDisclosedChinaCities`（`L173`）时会产生数十万次重复 `.includes` 运算。
- **更优替代方案**: 在构建索引阶段一次性预计算 `Map<ProvinceCode, readonly string[]>` 替代运行时 `provinceNames` 扫描，并将顶层抛错改为惰性初始化 + 降级告警，清理未使用的死导出。

### 167. `apps/web/src/components/atlas/city-candidate-query.ts`
- **行数**: `48`
- **职责**: 根据城市名与国别列表拼装地理编码候选检索词（支持中英文国名识别与去重）。
- **真实使用状态**: `ACTIVE`（被 `AtlasWorkspace.tsx` 导入；1 个测试引用）。
- **目录与命名评判**: 地理编码辅助纯函数，应归入 `domains/atlas/geo/city-candidate-query.ts`。
- **性能缺陷（精确 1-based 行号）**:
  - `L6-19`: 模块顶层在 import 时立即实例化中英双语 `Intl.DisplayNames` 并循环遍历 `countries.json` 全量约 250 个国家构建映射表，即便用户从未打开城市候选补全框也无条件占用模块启动耗时。
- **更优替代方案**: 将国家名称映射表的构建改为首次调用 `buildCityCandidateQuery` 时惰性单例初始化。

### 168. `apps/web/src/components/atlas/client-error.ts`
- **行数**: `6`
- **职责**: 定义快照同步与浏览客户端异常类 `AtlasClientError`（含错误码枚举）。
- **真实使用状态**: `ACTIVE`（被 8 个 Atlas 客户端/组件模块导入）。
- **目录与命名评判**: 极小错误基类，应与 `AtlasSourceServiceError` 统一收口到 `domains/atlas/transport/errors.ts`。
- **契约设计缺陷（精确 1-based 行号）**:
  - `L1-5`: **缺失结构化 `readonly status?: number` 字段**——构造函数仅保存 `(readonly code, message)` 而丢弃了 HTTP 状态码，直接迫使下游 `connection-recovery.ts:8` 用正则 `/返回 5\d\d/.test(error.message)` 去解析中文错误提示字符串来判断是否为 5xx 故障！
- **更优替代方案**: 在 `AtlasClientError` 构造函数中补齐 `readonly status?: number` 与 `readonly retryable?: boolean` 字段。

### 169. `apps/web/src/components/atlas/client.ts`
- **行数**: `102`
- **职责**: 面向 UI 暴露统一的快照读取门面（优先委托 Web Worker `compute-client`，不可用时回退主线程 `browse-reader`），并提供选定岗位构建简历工作区预填对象的转换函数。
- **真实使用状态**: `PARTIAL_DEAD_EXPORT`（被 `AtlasWorkspace.tsx`、`service-client.ts`、`reverse-office-lookup.ts` 等同域模块导入；**`readAtlasSnapshotDirect` 零生产/测试引用**）。
- **目录与命名评判**: 混合了“传输门面”与“岗位转简历上下文映射”两件职责不同的事，且反向依赖 `./prototypes/map-performance`（`L7`）。
- **逻辑 / 架构 / 国际化缺陷（精确 1-based 行号）**:
  - `L7`: 生产客户端向上反向导入 `./prototypes/map-performance`，加剧 `prototypes/` 架构倒置。
  - `L22`: `readAtlasSnapshotDirect` 为彻底无调用的死导出。
  - `L93-97`: 转换简历目标岗位上下文时硬编码中文兜底值（`"目标企业"`、`"目标岗位"`、`"来源待核实"`），在英文简历工作流中会向英文简历上下文直接注入中文占位词。
- **更优替代方案**: 删除死导出 `readAtlasSnapshotDirect`；将 `prepareAtlasMapGeometry` 从 `prototypes/` 抽离到正式空间引擎目录；按当前简历/界面 `locale` 提供双语或空值安全的兜底语义。

### 170. `apps/web/src/components/atlas/commute-housing-storage.ts`
- **行数**: `505`
- **职责**: 定义通勤锚点（住处/伴侣办公点）、通勤偏好与租房收藏列表的 Zod Schema、`privateStorage` 本地持久化读写、旧版单锚点迁移，以及批量通勤路线（`/api/network/commute-routes`）与周边生活配套（`/api/network/living-amenities`）HTTP 请求客户端 + 内存缓存。
- **真实使用状态**: `PARTIAL_DEAD_EXPORT`（被 `use-atlas-commute-housing.ts`、`AtlasLivingEnvCard.tsx`、`lib/micro-app-registry.ts` 导入；`ATLAS_ACTIVE_ANCHOR_ID_STORAGE_KEY`、`ATLAS_ANCHORS_STORAGE_KEY`、`ATLAS_COMMUTE_PREFS_STORAGE_KEY`、`ATLAS_HOUSING_SHORTLIST_STORAGE_KEY`、`CommutePrefsSchema`、`DEFAULT_COMMUTE_PREFS` 6 个导出零外部引用，`ATLAS_LEGACY_ANCHOR_STORAGE_KEY` 与 `clearCommuteHousingClientCache` 仅测试引用）。
- **目录与命名评判**: 文件名叫做 `-storage.ts`，内部却塞进了 160 行网络代理 RPC 请求与响应缓存（`L360-505`），职责混杂。
- **逻辑 / 多租户 / 网络契约缺陷（精确 1-based 行号）**:
  - `L198`: 旧版锚点自动迁移时硬编码中文名称 `"我的住处"`。
  - `L362-375`: 模块级 `routeMemoryCache` 与 `amenityMemoryCache` 虽有容量上限，但在切换登录用户（`ownerId`）时从未触发 `clearCommuteHousingClientCache()`，存在跨会话内存驻留（虽以坐标为键，但驻留上一用户的私密住处周边查询轨迹）。
  - `L410, L458`: 硬编码根相对路径 `fetch("/api/network/commute-routes")` 与 `fetch("/api/network/living-amenities")`，不走统一的网关 `endpoint` 与 `atlasAuthHeaders` 鉴权头，在独立 Electron/Tauri 文件协议或远端网关部署模式下直接请求 404/401。
- **更优替代方案**: 拆分为纯存储模块 `commute-housing-store.ts` 与网关客户端 `commute-network-client.ts`（统一接入宿主网关 Origin 与鉴权头），并在账号切换钩子中联动清空内存缓存，收敛 6 个无外部引用的内部常量导出。

### 171. `apps/web/src/components/atlas/company-intelligence-catalog.ts`
- **行数**: `551`
- **职责**: 内置知名国央企/外企/民企大厂名录、全国主要城市核心商务区中心点（侧重上海 16 个行政区 Hub），提供企业所有制推断（`inferEnterpriseOwnership`）与模糊办公地址兜底解析（`resolveEnterpriseOfficeAddress`）。
- **真实使用状态**: `PARTIAL_DEAD_EXPORT`（**全仓仅被 `apps/web/server/*` 3 个服务端文件导入**：`server/company-intelligence.ts`、`server/harvest-pipeline.ts`、`server/nearby-companies.ts`，前端浏览器代码零引用；`MetroDistrictHub`、`NATIONAL_METRO_DISTRICT_HUBS`、`ShanghaiHubInfo` 零引用，`NATIONAL_CITY_CENTROIDS` 与 `SHANGHAI_DISTRICT_HUBS` 仅测试引用）。
- **目录与命名评判**: **严重放错目录**——100% 仅供 Node 服务端消费的数据目录与启发式规则库，却放在前端 UI 组件目录 `apps/web/src/components/atlas/` 下！
- **高危逻辑缺陷与严重地域偏见（精确 1-based 行号）**:
  - `L499-531`: **P0 跨城同名道路坐标张冠李戴 Bug（Chimeric City/District Corruption）**——`resolveEnterpriseOfficeAddress` 按 `NATIONAL_METRO_DISTRICT_HUBS` 的固定键序（`"北京"`, `"深圳"`, `"广州"`, `"杭州"`, `"苏州"`, `"南京"`...）循环检查 `if (raw.includes(cityKey))`（`L500`）而**未校验该城市名是否位于地址行政前缀位置**！只要非北京/南京城市的街道含有排在前面的城市名——例如 **`"广州市越秀区北京路100号"`** 或 **`"青岛市市南区南京路8号"`**——循环第一轮就会命中 `"北京"`（或 `"南京"`），接着 `extractDisclosedDistrict(raw)` 提取出 `"越秀区"`（不在北京区级表内），最终在 `L519-530` 返回荒谬的拼接结果 **`formattedAddress: "北京市越秀区"` + 北京市中心经纬度 `(39.9042, 116.4074)`**，把广州岗位直接钉死在天安门旁！
  - `L312, L320-335`: **P1 企业性质误判（JD 客户群体污染雇主主体）**——`L312` 将 `[companyName, ...jobTexts, ...locationTexts]` 无差别拼接为 `combinedText`，随后 `L322, 334` 在 `combinedText` 上匹配 `/央企|国务院国资委/`、`/国有企业|国企|事业单位/`。任何一家纯民营或外资 SaaS 公司只要在 JD 正文里写一句 `"负责拓展央企、国企及政府事业单位客户"`，整家公司就会被直接打上 **“央企 / 国有控股”** 标签！
  - `L380-396, L399-403`: `L380`（Tier 1E 上市民企正则 `/A股|港股|美股|科创板|创业板|已上市/`）排在 `L390`（Tier 2 外资/跨国正则）之前，导致任何美股上市跨国企业 JD 提及 `"美股上市外企"` 时被抢先归入 `"民营控股 · CN"`；且 `L399-403` 将**全世界所有未命中字典的未知企业一律默认兜底为 `{ category: "private_domestic", label: "民营 / 私企", jurisdictionCode: "CN" }`**！
  - `L23, L34-147`: 极度上海中心主义偏见——企业字典字段直接命名为 `knownShanghaiAddress`（`L23`），上海独占 114 行精细商圈字典（`SHANGHAI_DISTRICT_HUBS`），其余城市仅粗略坐标。
- **更优替代方案**: 迁出前端目录至服务端或 `@better-me/opportunities`；地址解析必须先做结构化前缀行政区划切分（先定省/市，再匹配该市下辖区与道路），严禁用 `raw.includes("北京")` 子串扫描；企业所有制推断必须严格区分 **雇主名称/工商主体证据** 与 **JD 业务描述文本**，未知企业应返回 `"unknown"` 而非强制默认中国民企。

### 172. `apps/web/src/components/atlas/compute-client.ts`
- **行数**: `320`
- **职责**: 主线程侧 Atlas Web Worker RPC 客户端，通过快照增量安装协议（分批 `begin` → `rows` → `installed`）把大体量 `AtlasDataset` 同步到后台 Worker 执行搜索、覆盖率与城市参考点计算。
- **真实使用状态**: `PARTIAL_DEAD_EXPORT`（被 `client.ts`、`use-computed-metadata.ts`、`use-atlas-map-references.ts` 导入；`AtlasComputePort` 与 `createAtlasComputeClient` 仅测试引用）。
- **目录与命名评判**: Worker 调度基础设施，应迁入 `domains/atlas/worker/compute-client.ts`。
- **逻辑 / 内存 / 架构缺陷（精确 1-based 行号）**:
  - `L6-10`: 跨 App 相对路径 `../../../../job-service/src/*` 直接导入后端契约文件。
  - `L190-198`: 当 `installSnapshot` 在分批发送 `rows` 途中因 `signal` 取消或异常中断时，客户端从未向 Worker 发送 `abort-install` 清理指令，直接诱发 `compute-worker.ts:87` 中半成品快照永久滞留内存（详见 #51）。
  - `L306-313`: 模块级单例 Worker `shared` 一旦首次创建即在应用全生命周期常驻后台线程与内存（无空闲超时销毁或工作区卸载释放机制）。
- **更优替代方案**: 补发 `install-abort` 消息协同回收 Worker 端半成品缓存；为空闲超过 2 分钟且工作区已隐藏的 `shared` Worker 增加自动 `terminate()` 与按需冷启动恢复；将共享契约迁入 `@better-me/opportunities`。

### 173. `apps/web/src/components/atlas/compute-protocol.ts`
- **行数**: `42`
- **职责**: 定义主线程与 `compute-worker` 之间的 `postMessage` 请求/响应判别联合类型（Discriminated Union）。
- **真实使用状态**: `PARTIAL_DEAD_EXPORT`（被 `compute-client.ts`、`compute-worker.ts`、`use-computed-metadata.ts` 导入；导出类型 `ComputeHeader` 零外部引用）。
- **目录与命名评判**: 应与 `compute-client.ts` / `compute-worker.ts` 一并归入 `domains/atlas/worker/`。
- **架构缺陷（精确 1-based 行号）**:
  - `L4-7`: 跨 App 相对路径 `../../../../job-service/src/browse-contract` 与 `dataset-sync-contract` 越界导入；协议中缺少取消半成品快照安装的 `abort-install` 消息变体。
- **更优替代方案**: 从 `@better-me/opportunities` 导入公共契约，补充 `abort-install` 协议消息并移除未外部使用的 `ComputeHeader` 导出。

### 174. `apps/web/src/components/atlas/compute-worker.ts`
- **行数**: `287`
- **职责**: 独立 Web Worker 线程入口，驻留最多 3 份完整快照缓存，后台执行全文检索/空间聚类几何生成（`prepareAtlasMapGeometry`）、覆盖率统计、AI 岗位相关性打标及分批城市参考点拉取。
- **真实使用状态**: `PARTIAL_DEAD_EXPORT`（被 `compute-client.ts` 通过 `new Worker(new URL("./compute-worker.ts", import.meta.url))` 加载；`startAtlasComputeWorker` 仅测试直接调用）。
- **目录与命名评判**: 应迁至 `domains/atlas/worker/compute-worker.ts`。
- **内存泄漏与逻辑缺陷（精确 1-based 行号）**:
  - `L6, L8`: 反向依赖 `./prototypes/map-performance` 并跨 App 越界导入 `../../../../job-service/src/dataset-sync-contract`。
  - `L87-98`: **Worker 内存泄漏 Bug**——`const installing = new Map<string, MutableDataset>()` 在收到 `begin` 时写入大型数据集草稿，**仅在收到最终 `installed` 消息（`L96`）时才 `installing.delete(message.snapshot)`**，且没有像 `snapshots`（`L83-85`）那样的容量上限剔除！若主线程传输中途因快照快速连续刷新、超时或用户切页而中止，`installing` 中的半成品大数组将永久泄漏直至页面关闭。
  - `L205-206`: **分批阈值判断维度错位 Bug**——`if (dataset.locations.length <= MAP_REFERENCE_BATCH_SIZE)` 检查的是全量 `dataset.locations.length` 而非真正待解析的 `eligibleIds.length`，且未分批分支不传 `locationIds: eligibleIds`，导致服务端被迫全表扫描无需解析的已有坐标地点（与 `use-atlas-map-references.ts:80, 91` 同源缺陷）。
- **更优替代方案**: 为 `installing` 增加上限（如最多保留最新 2 个正在安装的快照，超出即淘汰最旧草稿）并支持 `abort-install` 消息；`L205` 统一按 `eligibleIds` 传递精确 `locationIds`。

### 175. `apps/web/src/components/atlas/connection-recovery.ts`
- **行数**: `9`
- **职责**: 判断一次本地索引连接失败是否属于瞬态可自动重试错误（网络抖动或服务端 5xx）。
- **真实使用状态**: `ACTIVE`（被 `AtlasWorkspace.tsx` 导入；1 个测试引用）。
- **目录与命名评判**: 9 行微型判断函数，无需单独占一个顶层文件，应内联或并入 `domains/atlas/transport/errors.ts`。
- **逻辑 / 国际化脆弱性缺陷（精确 1-based 行号）**:
  - `L7-8`: **用正则解析中文报错文本决定重试控制流 Bug**——`error instanceof AtlasClientError && error.code === "http-error" && /返回 5\d\d/.test(error.message)`！一旦错误消息改为英文（如 `"Service returned 503"`）或措辞改为 `"HTTP 502"`，5xx 自动重连恢复逻辑立即静默失效！
- **更优替代方案**: 在 `AtlasClientError`（`client-error.ts`）与 `snapshot-transport.ts:65` 中携带数值型 `error.status`，此处直接改为 `typeof error.status === "number" && error.status >= 500 && error.status < 600`。

### 176. `apps/web/src/components/atlas/connection-session.ts`
- **行数**: `74`
- **职责**: 在 `window.sessionStorage` 中读写当前 Atlas 服务连接会话（`dataMode`、`endpoint`、访问 `token`、`connected`），并兼容宿主注入的运行时连接配置。
- **真实使用状态**: `PARTIAL_DEAD_EXPORT`（被 10 个跨工作区组件/服务如 `AtlasWorkspace.tsx`、`ResumeJobDiscoveryDialog.tsx`、`BackgroundJobWatch.tsx`、`services/phone-use-client.ts` 导入；`AtlasConnectionSession` 类型零外部引用，`ATLAS_CONNECTION_SESSION_KEY` 仅测试引用）。
- **目录与命名评判**: 已被 `phone-use-client.ts`、`ResumeJobDiscoveryDialog.tsx` 等宿主全局能力共享，不再局限于 `components/atlas/`，应上移至 `apps/web/src/lib/atlas-connection-session.ts`。
- **安全与多租户缺陷（精确 1-based 行号）**:
  - `L4, L57-74`: 使用全局固定键 `better-me:atlas-connection-session:v1` 将明文 Bearer `token` 存入 `window.sessionStorage`，既未按登录用户 `ownerId` 隔离命名空间，也未在用户登出 OIDC 会话时联动清除，同标签页切换账号会沿用旧会话凭据。
  - `L5`: 硬编码默认回环端口 `http://127.0.0.1:5178`。
- **更优替代方案**: 按 `ownerScope` 隔离 `sessionStorage` 键并在登出时显式擦除；优先采用 HttpOnly 同源会话 Cookie（`SESSION_AUTH_TOKEN` 模式）减少前端 JS 持握明文 Bearer Token。

### 177. `apps/web/src/components/atlas/coverage.ts`
- **行数**: `146`
- **职责**: 统计 `AtlasDataset` 各核心维度的完整度与可核验覆盖率指标（精确坐标占比、街道地址占比、薪资披露占比、工作制披露占比、企业归属核验占比等）。
- **真实使用状态**: `PARTIAL_DEAD_EXPORT`（被前端 8 个文件、**`packages/source-adapters/src/contracts.ts`**、**`apps/agent-host/src/*` 的 5 个后端核心文件**及 `scripts/perf-bench/static-perf-guard.mjs` 导入；导出类型 `AtlasCoverageMetric` 零外部引用）。
- **目录与命名评判**: **P0 严重 Monorepo 依赖倒置（Layering Inversion）**——底层共享包 `packages/source-adapters` 与后端宿主服务 `apps/agent-host` 竟然反向跨越应用边界去 import 前端 React UI 组件目录 `apps/web/src/components/atlas/coverage.ts`！
- **架构与逻辑缺陷（精确 1-based 行号）**:
  - `L1-146`: 纯领域统计纯函数滞留在 `apps/web/src/components/atlas/`，导致 `agent-host` 与 `packages/source-adapters` 在类型检查和构建上与 `apps/web` 产生非法环状/反向耦合。
  - `L56-98`: 单次统计内部多次独立遍历 `dataset.jobs`、`dataset.locations` 并临时构造 `new Map` 索引，未复用统一数据集索引。
- **更优替代方案**: **立即下沉迁入 `packages/opportunities/src/coverage.ts` 并由 `@better-me/opportunities` 统一导出**，彻底切断 `agent-host` 与 `packages/source-adapters` 对 `apps/web` 的反向源码依赖！

### 178. `apps/web/src/components/atlas/dataset-index.ts`
- **行数**: `93`
- **职责**: 基于 `WeakMap<AtlasDataset, DatasetEntityIndex>` 为不可变 `AtlasDataset` 提供惰性构建、自动随 GC 回收的 $O(1)$ 实体主键哈希索引（`getJobs`、`getCompanies`、`getLocations`、`getCompensations`、`getListings` 等）。
- **真实使用状态**: `PARTIAL_DEAD_EXPORT`（被 `AtlasWorkspace.tsx`、`AtlasJobDetail.tsx`、`client.ts`、`use-atlas-commute-housing.ts` 等 6 个模块导入；导出类型 `DatasetEntityIndex` 零外部引用）。
- **目录与命名评判**: 基础数据结构索引器，应下沉至 `@better-me/opportunities` 供前后端与 Worker 共享。
- **重复造轮子问题（精确 1-based 行号）**:
  - `L1-93` vs `presentation.ts:209-268` vs `reverse-office-lookup.ts:155, 197`: 同目录内的 `presentation.ts` 另外手写了一套几乎完全相同的 `WeakMap` 索引 `getDatasetLookupIndex`，而 `reverse-office-lookup.ts` 则每次调用现场 `data.companies.find(...)` + `new Map(data.locations...)` 线性扫描，三处未能统一复用本索引器。
- **更优替代方案**: 下沉至 `@better-me/opportunities`，统一替换 `presentation.ts:209-268`、`reverse-office-lookup.ts:155-208` 与 `coverage.ts` 中的重复 Map 构建逻辑。

### 179. `apps/web/src/components/atlas/demo.ts`
- **行数**: `49`
- **职责**: 构造经过 `AtlasDatasetSchema.parse` 严格校验的本地离线演示数据集（含外企/本土示例岗位、坐标与来源快照）。
- **真实使用状态**: `ACTIVE`（被 `AtlasWorkspace.tsx`、`JdMatchModal.tsx`、`ResumeStudioHeader.tsx`、`connection-session.ts` 以及**底层核心包 `packages/core/src/project/jd-match-readiness.ts`** 和 36 个测试/评测集导入）。
- **目录与命名评判**: **P0 严重 Monorepo 依赖倒置**——最底层的核心领域包 `@better-me/core`（`packages/core/src/project/jd-match-readiness.ts`）以及 `apps/agent-host` 评测集反向导入 `apps/web/src/components/atlas/demo.ts`！
- **性能与地域偏见缺陷（精确 1-based 行号）**:
  - `L11-31`: 示例数据硬编码上海办公坐标与中文描述，无国际化英文 Demo 数据集变体。
  - `L32, L48`: `createDemoAtlasDataset()` 每次调用都在运行时重新构造并执行全量 `AtlasDatasetSchema.parse(...)` 深度校验 22 条记录，未做冻结单例缓存（`Object.freeze`），高频测试（36 个测试文件调用）中重复消耗 Zod 解析开销。
- **更优替代方案**: **迁入 `packages/opportunities/src/fixtures/demo-dataset.ts`** 消除 `@better-me/core` 对 `apps/web` 的反向依赖，并对解析后的不可变 Demo 数据集做模块级冻结缓存。

### 180. `apps/web/src/components/atlas/dev-index-bootstrap.ts`
- **行数**: `105`
- **职责**: 开发态/桌面本地自动探测并连接本机 `job-service` 索引服务（`/api/atlas-dev/bootstrap`），支持用户手动断开后抑制自动重连。
- **真实使用状态**: `PARTIAL_DEAD_EXPORT`（被 `AtlasWorkspace.tsx`、`AtlasSettingsModalBody.tsx`、`lib/platform-search-client.ts`、`lib/resume-job-connection.ts` 以及**全局宿主壳层 `app-shell/PerfMonitorOverlay.tsx`、`services/phone-use-client.ts`、`services/system-status-client.ts`** 导入；`ATLAS_DEV_AUTOCONNECT_SUPPRESSED_KEY` 仅测试引用）。
- **目录与命名评判**: 已成为全应用级的本地后端服务握手自举模块（连手机自动化 `phone-use-client` 和系统状态栏都在调它），却仍放在 `components/atlas/` 下，应上移至 `apps/web/src/services/local-service-bootstrap.ts`。
- **逻辑 / 多租户缺陷（精确 1-based 行号）**:
  - `L5, L14-29`: `sessionStorage` 键 `better-me:atlas-dev-autoconnect-suppressed:v1` 全局共享无 `ownerId` 作用域。
  - `L46`: 请求硬编码相对路径 `/api/atlas-dev/bootstrap`，强依赖 Vite Dev Server 或同源 Node 宿主中间件注入。
- **更优替代方案**: 迁入 `apps/web/src/services/`，与 `runtime-connection.ts` 合并为统一的宿主服务发现层。

### 181. `apps/web/src/components/atlas/harvest-agent-triage.ts`
- **行数**: `30`
- **职责**: 将实时采集异常列表编译为发送给内置 Agent 助手的结构化诊断求助 Prompt。
- **真实使用状态**: `ACTIVE`（被 `AtlasHarvestAdvisor.tsx` 导入；1 个测试引用）。
- **目录与命名评判**: 采集排障辅助模块，应归入 `domains/atlas/features/harvest/harvest-agent-triage.ts`。
- **国际化缺陷（精确 1-based 行号）**:
  - `L11-29`: 生成的 Prompt 指令与异常摘要 100% 硬编码中文（`"请帮我排查以下岗位采集异常..."`），当用户在英文界面下唤起 Agent 诊断时会强制使 Agent 切入中文回复。
- **更优替代方案**: 接收 `locale: "zh" | "en"` 参数按当前界面语言生成对应语言诊断 Prompt。

### 182. `apps/web/src/components/atlas/harvest-checkpoint.ts`
- **行数**: `91`
- **职责**: 定义多平台采集断点恢复的数据契约（`HarvestCheckpoint`、`HarvestRunInput`）、默认平台集合及完成度判定辅助函数。
- **真实使用状态**: `PARTIAL_DEAD_EXPORT`（被 8 个采集与工作区文件导入；`HarvestProviderCheckpoint` 与 `HarvestRunState` 仅测试引用）。
- **目录与命名评判**: 采集状态机核心模型，应迁至 `domains/atlas/features/harvest/harvest-checkpoint.ts`。
- **地域硬编码与枚举失步缺陷（精确 1-based 行号）**:
  - `L7`: **平台列表与中国求职强绑定且与 Journal Schema 失步**——`HARVEST_PROVIDERS = ["liepin", "51job", "boss", "linkedin"] as const` 默认写死三大中国招聘网站 + LinkedIn，遗漏了同目录 `harvest-journal-schema.ts:11` 已声明支持的国际/其他平台（`seek`、`indeed`、`gradconnection`、`zhaopin`），导致海外采集跑在这些平台上时无法进入标准默认断点进度跟踪列表。
- **更优替代方案**: 从平台注册中心动态派生当前市场配置（Region Profile）启用的 Provider 列表，与 `harvest-journal-schema.ts` 共用单一 `HARVEST_PROVIDER_IDS` 真相源。

### 183. `apps/web/src/components/atlas/harvest-issue-presentation.ts`
- **行数**: `444`
- **职责**: 将实时平台采集异常、登录过期、人机验证拦截及来源同步错误码归类转换为前端可操作的诊断横幅模型（含修复动作建议与折叠详情）。
- **真实使用状态**: `PARTIAL_DEAD_EXPORT`（被 `AtlasWorkspace.tsx`、`AtlasLiveHarvestResults.tsx`、`AtlasHarvestAdvisor.tsx` 等 6 个模块导入；`AtlasSourceErrorItem`、`AtlasSourceSearchBannerModel`、`localizeAtlasSourceErrorCode` 3 个导出零外部引用）。
- **目录与命名评判**: 采集异常展示层，应迁入 `domains/atlas/features/harvest/`。
- **逻辑 / 正则注入 / 脆弱字符串切分缺陷（精确 1-based 行号）**:
  - `L155`: **未转义动态正则构造 Bug**——`new RegExp(\`^${provider.platform}\\s*[:：]\\s*\`, "i")` 直接把外部/元数据字符串 `provider.platform` 拼接进 `RegExp` 构造器而未做正则元字符转义（若平台名含 `+`、`(`、`)`、`.`、`[` 如 `"51Job (Official)"` 或 `"C++ Jobs"`，轻则匹配错乱，重则直接抛出 `SyntaxError: Invalid regular expression` 白屏崩溃！）。
  - `L388, L397`: **基于中文标点切分结构化错误状态反模式**——`parseAtlasSourceSearchBanner` 把上游拼成一整串的报错文本按中文分号 `"；"`（`L388`）和中文冒号 `"："`（`L397`）做 `.split()` 逆向还原结构化错误列表！一旦某条底层异常消息自身带有 `"；"` 或 `"："`，整条错误就会被拦腰劈成两条残缺乱码项。
  - `L40-440`: 全文件数百条诊断标题、行动建议全部硬编码中文，无双语支持。
- **更优替代方案**: 新增 `escapeRegExp(provider.platform)` 修复正则注入；上游直接传递结构化 `AtlasSourceFailure[]` 数组而非拼成中文字符串再在下游按 `"；"` 劈开；移除 3 个死导出并接入 i18n 键值表。

### 184. `apps/web/src/components/atlas/harvest-journal-idb.ts`
- **行数**: `144`
- **职责**: 采集断点恢复日志的浏览器 IndexedDB 存储后端适配器（`better-me-harvest-journal-v1`）与连接作用域哈希计算（`harvestConnectionScope`）。
- **真实使用状态**: `ACTIVE`（被 `harvest-journal.ts` 导入；2 个测试引用）。
- **目录与命名评判**: 应归入 `domains/atlas/features/harvest/storage/harvest-journal-idb.ts`。
- **多租户隔离缺陷（精确 1-based 行号）**:
  - `L60-63`: **OIDC 未水合态匿名共享作用域串号隐患**——在同源会话鉴权模式（`sessionAuth`）下，`harvestConnectionScope` 写为 `` `session:${currentPrincipal()?.id ?? "anonymous"}` ``；若应用启动早期 OIDC Principal 尚未水合完成或处于匿名态，不同会话都会落入同一个 `"session:anonymous"` 作用域共享未完成采集任务与检索关键词记录。
- **更优替代方案**: 在 `sessionAuth` 模式下若 `currentPrincipal()?.id` 为空，应显式返回不可持久化/挂起状态而非回退到共享 `"anonymous"` 桶。

### 185. `apps/web/src/components/atlas/harvest-journal-schema.ts`
- **行数**: `91`
- **职责**: 定义采集断点 IndexedDB 日志（`runs`、`providers`、`batches` 三张 Object Store）的 Zod 严格校验契约与平台显示名映射。
- **真实使用状态**: `PARTIAL_DEAD_EXPORT`（被 `harvest-journal-store.ts` 与 `harvest-journal-idb.ts` 导入；`JournalBatchSchema`、`JournalProviderSchema`、`JournalRunSchema` 3 个导出外部零直接引用）。
- **目录与命名评判**: 应归入 `domains/atlas/features/harvest/storage/`。
- **命名不一致缺陷（精确 1-based 行号）**:
  - `L12-13`: 硬编码平台显示名 `"51JOB"`（全大写），而同目录 `card-badges.ts:28` 与 `atlas-filter-presets.ts:115` 写为 `"51Job"`，导致从断点恢复出的进度视图与常规实时搜索视图出现平台名称大小写不一致（甚至影响区分大小写的标签匹配）。
- **更优替代方案**: 全仓统一从单一平台注册表读取标准 `displayName`（`"51Job"`），收敛仅内部聚合使用的 3 个子 Schema 导出。

### 186. `apps/web/src/components/atlas/harvest-journal-store.ts`
- **行数**: `331`
- **职责**: 实现幂等、防篡改的采集断点事务状态机（运行创建、Provider 卡片压缩落盘、批次状态流转、存储配额不足时自动清理历史已完成记录并重试）。
- **真实使用状态**: `ACTIVE`（被 `harvest-journal.ts` 与 `harvest-journal-idb.ts` 导入；3 个测试引用）。
- **目录与命名评判**: 应归入 `domains/atlas/features/harvest/storage/`。
- **多租户越界清理与序列化脆弱性缺陷（精确 1-based 行号）**:
  - `L34, L41, L115, L118, L199, L211, L224, L240, L257, L259`: **重度依赖键序敏感的 `JSON.stringify` 判等**——`const same = (left, right) => JSON.stringify(left) === JSON.stringify(right)` 被用于校验幂等重放一致性与卡片去重（`L115, 118`）。一旦对象经过 IndexedDB Structured Clone 或不同版本 Zod `.parse()` 后属性键插入顺序发生改变，`same()` 即返回 `false`，轻则导致 `compactProvider` 去重失效，重则直接误抛 `HarvestJournalError("corrupt", ...)` 中断整个采集恢复流！
  - `L141-152, L165`: **跨租户配额驱逐与全库加载隐患**——在 `QuotaExceededError` 恢复路径或启动列举中，`await tx.list("runs")`（`L165`）一次性把共享 IndexedDB 中**所有 `scope`（所有登录用户）**的运行记录全部读入内存，且 `reclaimResolved`（`L141-152`）在清理已完成记录时**未过滤 `run.scope === currentScope`**，会直接越权删掉同一浏览器下其他账号的历史运行日志！
- **更优替代方案**: 用键序无关的规范化深度相等函数（`canonicalDeepEqual`）替换 `JSON.stringify`；在 IndexedDB `runs` 表上建立 `by_scope` 索引，查询与配额淘汰优先限制在当前 `scope` 内。

### 187. `apps/web/src/components/atlas/harvest-journal.ts`
- **行数**: `39`
- **职责**: 基于浏览器 Web Locks API（`navigator.locks.request`）封装单作用域互斥租约（`acquireHarvestLease`），防止多标签页同时恢复并重放同一采集断点。
- **真实使用状态**: `ACTIVE`（被 `harvest-recovery-controller.ts` 导入；3 个测试引用）。
- **目录与命名评判**: 应归入 `domains/atlas/features/harvest/storage/`。
- **环境兼容性缺陷（精确 1-based 行号）**:
  - `L14-16`: 当运行在非安全上下文（如局域网自托管 `http://192.168.x.x` Docker 部署，浏览器禁用 `navigator.locks`）或精简嵌入式 WebView 时，`if (!locks?.request)` 直接硬抛 `HarvestJournalError("unavailable", "当前浏览器不支持多标签页采集互斥锁...")`，导致整个采集断点保存与恢复子系统彻底瘫痪，没有任何降级方案。
- **更优替代方案**: 当 `navigator.locks` 不可用时（尤其在 Electron/Tauri 单窗口桌面壳或内网 HTTP 环境），平滑降级为基于 IndexedDB 带过期时间戳的乐观租约记录（Optimistic TTL Lease）+ `BroadcastChannel` 心跳。

### 188. `apps/web/src/components/atlas/harvest-pipeline.ts`
- **行数**: `782`
- **职责**: 三阶段客户端/同构岗位采集总控流水线（Stage 1 官方 ATS/API 来源并发同步 → Stage 2 实时平台浏览器批次检索 + 流式入库队列协同 → Stage 3 汇总对账与覆盖率快照刷新）。
- **真实使用状态**: `PARTIAL_DEAD_EXPORT`（被前端 `AtlasWorkspace.tsx`、`harvest-progress-presentation.ts` 及**服务端 `apps/web/server/jd-search-api.ts`** 导入；`OpportunityHarvestClientPipelineOptions` 零外部引用，`OpportunityHarvestChainedClientPipeline` 与 `mergeLiveBatchSearchReceipts` 仅测试引用）。
- **大文件拆分方案（>=600 行具象拆解，目标单文件 <=240 行）**:
  1. `domains/atlas/features/harvest/pipeline/receipt-merger.ts`（~130 行）：迁出多批次搜索回执归并、Provider 状态聚合与卡片去重统计纯函数（原 `L23-135`）。
  2. `domains/atlas/features/harvest/pipeline/checkpoint-bridge.ts`（~120 行）：迁出断点状态恢复跳过判定、`persistProvider` 与批次对账钩子（原 `L314-431`）。
  3. `domains/atlas/features/harvest/pipeline/live-stage-runner.ts`（~240 行）：迁出 Stage 2 实时平台流式检索、与 `LiveCardCommitQueue` 的背压联动及收尾刷盘逻辑（原 `L432-673`）。
  4. `domains/atlas/features/harvest/pipeline/harvest-orchestrator.ts`（~240 行）：仅保留对外参数契约、Stage 1 → Stage 2 → Stage 3 顶层编排与最终快照摘要组装（原 `L136-313, L675-782`）。
- **目录与命名评判**: 同时被前端 `AtlasWorkspace.tsx` 与 Node 服务端 `apps/web/server/jd-search-api.ts` 调用的同构核心管线，却放在前端 UI 组件目录 `components/atlas/` 下，且单文件高达 782 行。
- **高危逻辑与代码卫生缺陷（精确 1-based 行号）**:
  - `L580` + `L545-566`: **P1 无进度回调时静默丢失流式入库与中途断点落盘 Bug**——`publishStreamProgress`（`L545-566`）不仅负责刷新 UI 进度，还承担了 **中途持久化 Provider 断点 `persistProvider`（`L550`）** 和 **向 `commitQueue.enqueue` 实时推入已采卡片实现边搜边入库（`L564`）** 的核心数据职责！然而 `L580` 却写成了 `this.onLiveProgressCallback ? { onEvent: publishStreamProgress } : undefined`——导致任何未传 UI `onLiveProgress` 回调的调用方（例如服务端 `apps/web/server/jd-search-api.ts` 或无头后台自动化测试）会**彻底绕过流式边搜边入库和中途断点保存**，退化为必须等全部平台跑完才能一次性入库，一旦中途超时则颗粒无收！
  - `L163-164`: `OpportunityHarvestClientPipelineOptions` 上保留了 `enableWebSearch?: boolean` 与 `enrichAfterCommit?: boolean` 两个完全不再被管线消费的僵尸配置项（误导调用方以为传 `true` 会自动触发网页补全）。
  - `L640`: 生产流水线主路径残留调试日志 `console.log(\`[AtlasHarvestPipeline] ...\`)`，在服务端与浏览器控制台持续刷屏。
- **更优替代方案**: 无条件向 `runLivePlatformBatchSearch` 传入 `{ onEvent: publishStreamProgress }`，仅在 `publishStreamProgress` 末尾通知 UI 时判断 `this.onLiveProgressCallback?.(...)`；移除 `console.log` 与两个僵尸配置项，并将同构管线下沉至共享业务包。

### 189. `apps/web/src/components/atlas/harvest-progress-presentation.ts`
- **行数**: `72`
- **职责**: 将流水线阶段状态映射为用户可读阶段标题、进度百分比与步骤状态列表。
- **真实使用状态**: `ACTIVE`（被 `AtlasWorkspace.tsx`、`AtlasHarvestProgress.tsx`、`harvest-issue-presentation.ts` 导入；3 个测试引用）。
- **目录与命名评判**: 应归入 `domains/atlas/features/harvest/`。
- **国际化缺陷（精确 1-based 行号）**:
  - `L40-55`: 所有阶段标题与状态描述 100% 硬编码中文（`"连接公开官网源"`、`"检索实时招聘平台"`、`"核验入库与刷新地图"`），不支持英文界面切换。
- **更优替代方案**: 增加 `locale: "zh" | "en"` 参数或返回结构化 i18n key。

### 190. `apps/web/src/components/atlas/harvest-recovery-controller.ts`
- **行数**: `191`
- **职责**: 驱动采集断点恢复的生命周期控制器（启动抢锁、检测未完成任务、自动/手动继续、取消当前运行、丢弃旧恢复点与销毁释放锁）。
- **真实使用状态**: `ACTIVE`（被 `use-harvest-recovery.ts` 导入；1 个测试引用）。
- **目录与命名评判**: 状态控制器清晰，应归入 `domains/atlas/features/harvest/`。
- **并发竞态缺陷（精确 1-based 行号）**:
  - `L160-175`: **`discardRecovery` 并发竞态与不可中止信号漏洞**——`discardRecovery(runId)` 在 `L163` `await this.open()` 挂起等待 IndexedDB 打开期间，未检查控制器是否已被 `dispose()` 或是否已有新的 `start()` 抢先启动，且在 `L165` 传入了一个永远不会被 abort 的孤立 `new AbortController().signal` 去抢占 `this.acquire(...)`，在快速切号或连续点击“丢弃并新建搜索”时存在阻塞新运行的竞态窗口。
- **更优替代方案**: 将 `discardRecovery` 纳入控制器统一的生命周期 `disposed` 守卫与可取消 `AbortController` 管理之下。

### 191. `apps/web/src/components/atlas/harvest-recovery.css`
- **行数**: `17`
- **职责**: 顶部采集断点恢复提示横幅（`.atlas-harvest-recovery`）与“继续采集 / 放弃”操作按钮样式。
- **真实使用状态**: `ACTIVE`（被 `AtlasWorkspace.tsx` 导入；2 个测试引用）。
- **目录与命名评判**: 精炼干净的 17 行样式文件，建议迁至 `domains/atlas/features/harvest/`。
- **微小局限（精确行号）**:
  - `L1-17`: 按钮未单独声明 `:focus-visible` 样式（依赖外层工作区默认样式）。
- **更优替代方案**: 并入统一的 `harvest-banners.css` 组件样式模块。

### 192. `apps/web/src/components/atlas/harvest-scope.ts`
- **行数**: `90`
- **职责**: 判断实时平台采集回来的单张岗位卡片在地理范围上是否命中用户当前选择的国内省市或海外国家/大洲范围（过滤搜索引擎泛召回的异地噪音卡片）。
- **真实使用状态**: `PARTIAL_DEAD_EXPORT`（被 `AtlasWorkspace.tsx` 与 `harvest-pipeline.ts` 导入；`classifyHarvestLocation` 仅测试引用）。
- **目录与命名评判**: 采集过滤领域逻辑，应归入 `domains/atlas/features/harvest/harvest-scope.ts`。
- **启动性能缺陷（精确 1-based 行号）**:
  - `L15-22`: **模块顶层同步预编译 ~500 个正则表达式**——在文件被 import 的瞬间，同步执行中英双语 `Intl.DisplayNames` 遍历全部 249 个 ISO 国家代码，并为每个中英文国名现场 `new RegExp(...)` 编译约 500 个正则表达式实例存入常驻数组！这直接拖慢 Atlas 首屏 JS 解析与模块求值耗时。
- **更优替代方案**: 改为首次进入全球模式执行 `classifyHarvestLocation` 时才惰性初始化国家匹配器（或合并为单一预构建 Trie / 交替分支正则）。

### 193. `apps/web/src/components/atlas/job-source-badges.css`
- **行数**: `36`
- **职责**: 岗位来源类型徽章（官网直招 / 猎聘 / BOSS / 51Job / 社区线索）配色样式。
- **真实使用状态**: `ACTIVE`（被 `JobSourceBadges.tsx` 导入；1 个测试引用）。
- **目录与命名评判**: 与组件 `JobSourceBadges.tsx` 配套合理，应迁入 `domains/atlas/components/badges/`。
- **CSS 特异性缺陷（精确 1-based 行号）**:
  - `L12-36`: 短短 25 行暗色模式代码连用了 **15 个 `!important`**，且其中的暗色配色方案又被 `AtlasJobDetail.css:583-593` 复制粘贴了一份 `!important`，一处改色需改两处。
- **更优替代方案**: 使用 CSS 自定义属性（如 `--badge-bg`、`--badge-fg`、`--badge-border`）在 `:root` 与 `[data-theme="dark"]` 下切换令牌值，彻底清零 15 处 `!important` 并删掉 `AtlasJobDetail.css:583-593` 的副本。

### 194. `apps/web/src/components/atlas/job-working-conditions.ts`
- **行数**: `85`
- **职责**: 从 JD 正文与原始片段中基于正则提取带原文引用（Quote）的工作制事实声明（双休/大小周/单休、日工时、排班倒班、远程/混合办公、出差要求）。
- **真实使用状态**: `PARTIAL_DEAD_EXPORT`（被 `AtlasWorkingConditions.tsx` 导入；导出类型 `WorkingConditionClaim` 零外部引用）。
- **目录与命名评判**: JD 文本结构化抽取纯函数，应下沉至 `@better-me/opportunities` 供列表筛选、MCP 工具与详情页共用。
- **国际化与误匹配缺陷（精确 1-based 行号）**:
  - `L49-82`: **英文 JD 强行输出中文标签**——虽然正则本身同时匹配英文词组（如 `weekends off`、`8 hours per day`、`hybrid work`），但命中后写入 `WorkingConditionClaim.value` 的展示值全部硬编码为中文（`"双休"`、`"日工时8小时"`、`"混合办公"`），且无 `locale` 参数支持。
  - `L55`: `/\b([89]|1[0-2])\s*(?:小时|h|hr|hrs|hours)\s*(?:\/|每|per\s*)?(?:天|日|day)\b/i` 在匹配否定或上限表述（如 `"overtime never exceeds 10 hours per day"` 或 `"24 hours / day support team"` 后半截若断词）时缺乏上下文否定词守卫。
- **更优替代方案**: 返回结构化枚举码 `{ kind: "weekend_policy", code: "two_days_off", quote }` 交由 UI 按 `locale` 渲染，补充前后否定词边界断言并迁入 `@better-me/opportunities`。

### 195. `apps/web/src/components/atlas/live-card-commit-queue.ts`
- **行数**: `445`
- **职责**: Stage 2 实时采集与 Stage 3 核验入库之间的异步有界提交队列（支持按卡片身份去重、地点证据择优升级、断点批次记账、乐观 CAS 版本冲突重试及单卡隔离降级重试）。
- **真实使用状态**: `PARTIAL_DEAD_EXPORT`（被 `harvest-pipeline.ts` 导入；导出类型 `LiveCardCommitResult` 零外部引用）。
- **目录与命名评判**: 采集管线核心并发队列，应归入 `domains/atlas/features/harvest/pipeline/live-card-commit-queue.ts`。
- **统计漂移与并发重试缺陷（精确 1-based 行号）**:
  - `L219-227` + `L137`: **卡片升级二次入队导致 `committedCards` 统计虚高漂移 Bug**——当后续同义词查询抓到同一岗位更完整的地点证据（`preferLiveCardEvidence(previous, card) !== previous`）且此前那张旧卡已被提交出队时，`enqueue`（`L223-226`）会再次将该卡放入 `fresh` 重新提交入库（此时刻意不递增 `providerCounts`），但在提交成功后 `accountReceipt`（`L137`）却无条件执行 `this.committedCards += batch.cards.length`！结果导致升级重提的同一张卡被重复计入 `committedCards`，最终出现 `committedCards > uniqueCards`（甚至超过 100% 进度上限）的统计失真。
  - `L360-388`: 当整批导入触发非冲突校验异常降级为逐卡串行重试（`importBatchIsolated`）时，若某批次有 40 张卡片且本地服务暂时不可达，会在单批次内串行发起 40 次独立网络请求与延迟等待，放大故障恢复耗时。
- **更优替代方案**: 用 `Set<string>`（`committedCardKeys`）精确跟踪已成功落库的唯一卡片集合以计算 `committedCards = this.committedCardKeys.size`；在逐卡降级重试遇到连续传输层离线错误（`transport-error`）时立即快速熔断跳出循环。

### 196. `apps/web/src/components/atlas/live-card-identity.ts`
- **行数**: `20`
- **职责**: 生成实时采集岗位卡片的跨查询稳定去重键（清洗 URL Hash 与追踪参数，或回退为 `provider + jobTitle + companyName + location` 规范化键）。
- **真实使用状态**: `ACTIVE`（被 `AtlasWorkspace.tsx`、`harvest-pipeline.ts`、`live-card-commit-queue.ts`、`harvest-scope.ts`、`live-harvest-view.ts` 5 个模块导入）。
- **目录与命名评判**: 小巧专注，应归入 `domains/atlas/features/harvest/`。
- **逻辑细节缺陷（精确 1-based 行号）**:
  - `L5-13`: `normalizeCardUrl` 仅剥离了 `url.hash = ""` 并原样保留了 `url.search`（仅做参数排序 `url.searchParams.sort()`）——然而 BOSS直聘/猎聘/LinkedIn 搜索结果链接普遍在 Query String 中附带每次搜索随机生成的追踪参数（如 `lid`、`securityId`、`trackId`、`refId`、`spm`），保留全部 query 参数会导致同一岗位在两次同义词搜索中生成不同 URL 去重键，穿透第一层去重防线！
- **更优替代方案**: 针对已知平台白名单仅保留决定岗位身份的主键查询参数（或剥离 `spm` / `lid` / `securityId` / `utm_*` / `refId` / `trackingId` 追踪参数）。

### 197. `apps/web/src/components/atlas/live-harvest-view.ts`
- **行数**: `359`
- **职责**: 将底层多平台采集进度事件、断点快照与本地数据集聚合投影为 UI 实时采集看板视图模型（各平台状态、耗时、新增数及卡片预览流）。
- **真实使用状态**: `PARTIAL_DEAD_EXPORT`（被 7 个模块导入；`LiveHarvestProgress` 零引用，`buildLiveHarvestProgressView` 仅测试引用）。
- **目录与命名评判**: 采集视图投影模型，应归入 `domains/atlas/features/harvest/`。
- **逻辑 / 国际化缺陷（精确 1-based 行号）**:
  - `L57-84, L322-327`: 状态标签与平台汇总文案全部硬编码中文（`"采集中"`、`"需登录/验证"`、`"已完成"`）。
  - `L355-356`: 使用 `JSON.stringify(left.regionGroups ?? []) === JSON.stringify(right.regionGroups ?? [])` 比较集合语义的 `regionGroups`，顺序不同但元素相同的分组数组会被误判为范围变更。
- **更优替代方案**: 对 `regionGroups` 先克隆排序再比较元素相等性；将状态文案改为 i18n 映射并清理死导出 `LiveHarvestProgress`。

### 198. `apps/web/src/components/atlas/live-platform-auto-import.ts`
- **行数**: `189`
- **职责**: 早期单批次实时平台搜索结果一次性导入与自动补全旧版编排器（现仅剩其导出的汇总/选项 TypeScript 类型仍被新版 `LiveCardCommitQueue` 借用）。
- **真实使用状态**: `PARTIAL_DEAD_EXPORT`（**核心实现几乎全部沦为死代码**：125 行的主函数 `importAndConfirmLivePlatformResults` 与类型 `SnapshotEnrichmentSummary` 全仓生产与测试 **零调用**；空壳桩函数 `enrichSnapshotCompaniesAndOffices` 仅 1 个旧单测调用；生产代码仅从该文件 `import type` 借用了 `LivePlatformAutoImportSummary` 等类型定义！）。
- **目录与命名评判**: 典型的“架构升级为 `LiveCardCommitQueue` 后忘记清理旧实现文件”的历史残留。
- **死代码与空壳桩缺陷（精确 1-based 行号）**:
  - `L52-62`: **误导性空操作假函数（No-op Stub）**——`enrichSnapshotCompaniesAndOffices` 接收 `endpoint`、`token`、`jobIds`、`fallbackChinaSelection`、`enableWebSearch` 等完整参数，函数体却直接 `void` 忽略所有入参并硬编码返回 `{ discoveredCompanies: 0, plannedLocations: 0, resolvedOffices: 0, warnings: [] }`！
  - `L64-189`: `importAndConfirmLivePlatformResults`（125 行）已被 `live-card-commit-queue.ts` 完全取代，滞留源码树徒增维护负担。
- **更优替代方案**: 将仍在使用的 2 个汇总类型迁入 `live-card-commit-queue.ts`（或 `harvest-types.ts`），**彻底删除此 189 行遗留死实现文件**。

### 199. `apps/web/src/components/atlas/live-platform-import-utils.ts`
- **行数**: `182`
- **职责**: 将实时平台抓取的原始搜索卡片清洗转换为符合 `ImportReviewedCardsInput` 契约的带证据记录（含从标题/摘要逆向挽救城市地点与工作模式）。
- **真实使用状态**: `PARTIAL_DEAD_EXPORT`（被 5 个采集模块导入；导出类型 `EvidenceBackedLiveCard` 与 `LiveReviewedCardsChunk` 零外部引用）。
- **目录与命名评判**: 应归入 `domains/atlas/features/harvest/pipeline/`。
- **地域偏见与国际化缺陷（精确 1-based 行号）**:
  - `L45-69, L86-104`: **仅挽救中国大陆城市，国际岗位地点静默丢弃**——当平台搜索卡片的 `location` 字段为空或为泛称时，地点恢复逻辑仅调用 `matchDisclosedChinaCities({ countryCode: "CN", ... })` 并仅扫描中文标签正则 `/工作地点|办公地址|上班地址/`；对 LinkedIn / Seek / Indeed 常见的英文标题后缀（如 `"Senior Engineer - New York, NY"`、`"Software Engineer (London / Hybrid)"`、`"Location: Sydney CBD"`）完全不做城市提取，导致大量海外卡片因无有效地点证据被当作残缺卡丢弃或落入未知区域。
- **更优替代方案**: 增加国际常见 `"Role - City, Country/State"` / `"Location: ..."` 提取器与基于 `countries.json` + 主要国际都会字典的多国城市识别分支，删除未使用的 2 个死导出类型。

### 200. `apps/web/src/components/atlas/local-opportunities.ts`
- **行数**: `68`
- **职责**: 将本地 `AtlasDataset` 中的公开岗位安全投影为 Career Studio 简历机会管理列表项（带私有绑定 ID 校验与最大 2,000 条限额保护）。
- **真实使用状态**: `PARTIAL_DEAD_EXPORT`（被 `AtlasWorkspace.tsx` 与 `lib/resume-job-source.ts` 导入；`LocalOpportunityProjection`、`LocalOpportunityProjectionOptions` 零引用，`LocalOpportunityProjectionError` 仅测试引用）。
- **目录与命名评判**: 跨 Atlas 与 Resume Studio 的桥接投影器，应迁至 `apps/web/src/lib/` 或 `@better-me/opportunities`。
- **算法复杂度缺陷（精确 1-based 行号）**:
  - `L38`: **$O(|S| \times |B|)$ 二次方线性嵌套查找**——`if (selection && [...selection].some((id) => !preview.privateBindings.some((binding) => binding.oldOpportunityId === id)))` 在外层最多 2,000 个选中 ID 的循环里每次对 `preview.privateBindings` 数组做线性 `.some()` 全表扫描（最坏 $2000 \times 2000 = 4 \times 10^6$ 次比较），仅需先构造一行 `const boundIds = new Set(preview.privateBindings.map(b => b.oldOpportunityId))` 即可降至 $O(N)$。
- **更优替代方案**: 用 `Set` 哈希查找替换嵌套 `.some()`，将错误消息改为结构化错误码支持双语展示，并移除冗余导出类型。

### 201. `apps/web/src/components/atlas/map-focus.css`
- **行数**: `35`
- **职责**: 地图用户定位圆点、呼吸脉冲光环（`.atlas-user-location-halo`）与选中办公点高亮标记样式。
- **真实使用状态**: `ACTIVE`（被 `prototypes/MapLibrePrototype.tsx` 导入；1 个测试引用）。
- **目录与命名评判**: 地图图钉标记样式表，应随 `MapLibrePrototype` 迁入 `domains/atlas/engine/maplibre/`。
- **性能与减动效缺陷（精确 1-based 行号）**:
  - `L25, L28, L35`: `.atlas-user-location-halo` 挂载常驻无限脉冲动画 `atlas-user-pulse`，且 `L35` 仅声明 `@media (prefers-reduced-motion: reduce)`，缺失宿主桌面级 `html[data-reduce-motion="true"]` 与 `.os-desktop[data-reduced-motion="true"]` 减动效抑制。
- **更优替代方案**: 补齐宿主减动效属性选择器，并在地图面板失焦或隐藏时暂停脉冲动画。

### 202. `apps/web/src/components/atlas/map-focus.ts`
- **行数**: `155`
- **职责**: 计算选中岗位或聚合桶在 2D MapLibre 与 3D Cesium 双引擎下的地图聚焦目标（精确办公点 vs 城市参考点回退、精度提示文案与气泡标题）。
- **真实使用状态**: `PARTIAL_DEAD_EXPORT`（被 `AtlasWorkspace.tsx`、`AtlasJobDetail.tsx`、`map3d/cesium-runtime.ts`、`map3d/CesiumAtlas.tsx`、`prototypes/MapLibrePrototype.tsx`、`prototypes/types.ts` 6 个模块导入；`mapFocusPrecisionLabel` 仅测试引用）。
- **目录与命名评判**: 被 `prototypes/` 与 `map3d/` 共同依赖的核心空间状态模型，应下沉至 `domains/atlas/model/map-focus.ts`。
- **国际化缺陷（精确 1-based 行号）**:
  - `L87-109, L136`: 地图气泡与精度说明 100% 硬编码中文（`"城市估算 · 非办公地址"`、`"街道级位置"`、`"已定位位置"`），在英文界面下地图弹窗仍显示中文精度徽章。
- **更优替代方案**: 输出结构化 `precisionTier` 枚举并在渲染层或通过 `locale` 参数生成本地化文案。

### 203. `apps/web/src/components/atlas/map-frame.ts`
- **行数**: `85`
- **职责**: 根据岗位分布桶计算地图初始相机包围盒（`fitBounds`）与中国 34 个省级行政区预设经纬度视野框（`provinceBounds`）。
- **真实使用状态**: `PARTIAL_DEAD_EXPORT`（被 `AtlasWorkspace.tsx` 导入；`MapResultFrame` 与 `mapBucketGrade` 零外部引用）。
- **目录与命名评判**: 空间视口计算模块，应归入 `domains/atlas/geo/map-frame.ts`。
- **地理几何与地域硬编码缺陷（精确 1-based 行号）**:
  - `L33`: **跨太平洋/反子午线包围盒直接失效**——`if (east - west > 180 || north - south > 120) return null;` 直接按算术经度差 `maxLng - minLng` 计算跨度而未做跨 $\pm 180^\circ$ 日界线的最短经度弧段计算；当用户同时查看亚太与美西岗位（如东京 `+139.7°` 与旧金山 `-122.4°`，真实跨度仅 `97.9°`，算术差却达 `262.1° > 180°`）时，函数直接返回 `null` 放弃聚焦！
  - `L44-85`: `provinceBounds` 硬编码仅收录 `CN-11` 至 `CN-92` 中国省级包围盒，全球模式下选择海外国家无任何国别相机包围盒支持。
- **更优替代方案**: 按经度排序间隙最大化算法计算跨日界线最小经度区间；补充全球 ISO 国别包围盒索引表（可从 Natural Earth 低精度边界预提取），删除死导出 `mapBucketGrade`。

### 204. `apps/web/src/components/atlas/map-interactions.css`
- **行数**: `1,651`
- **职责**: 地图画布内所有交互浮层总表——悬停气泡、重叠点位叠栈拾取菜单、MapLibre 署名与比例尺覆写、底部自定义缩放倍率条与 2D/3D/卫星切换器、定位状态栏、街道逆地理编码搜索框及周边企业雷达选中详情卡。
- **真实使用状态**: `ACTIVE`（被 `prototypes/MapLibrePrototype.tsx` 直接导入；2 个测试引用）。
- **大文件拆分方案（>=600 行具象拆解，目标单文件 <=420 行）**:
  1. `domains/atlas/engine/maplibre/styles/map-hover-and-pick-menu.css`（~390 行）：迁出标记悬停 Tooltip、多岗位重叠点位弹出选择列表样式（原 `L1-481` 精简后）。
  2. `domains/atlas/engine/maplibre/styles/map-controls-and-zoom-hud.css`（~410 行）：迁出 MapLibre 原生比例尺/署名定制、底部缩放预设胶囊与右上图层切换 HUD（原 `L482-968`）。
  3. `domains/atlas/features/geolocation/map-geolocate-and-street-bar.css`（~420 行）：迁出混合定位状态胶丸、手动标点提示条与街道地址联想下拉框（原 `L970-1452`，去重后）。
  4. `domains/atlas/features/nearby-radar/map-nearby-company-card.css`（~200 行）：迁出地图内选中的周边企业浮动卡片样式（原 `L1454-1651`）。
- **目录与命名评判**: 1,651 行的巨无霸样式表与 3,864 行的 `MapLibrePrototype.tsx` 形成强绑定的“双巨石”，把定位、企业雷达、HUD、MapLibre 内部控件覆写全堆在一个文件里。
- **逻辑 / CSS / 无障碍缺陷（精确 1-based 行号）**:
  - `L532-583`: 连续使用 **22 个 `!important`** 强行改造 `.maplibregl-ctrl-attrib` 与 `.maplibregl-ctrl-scale` 原生样式。
  - `L1119-1133` vs `L1280-1286`: **同文件重复定义自相覆盖**——`L1119` 刚将 `.atlas-user-location-notice` 定义为单行 `display: inline-flex; align-items: center; max-width: min(360px, ...)`，160 行后的 `L1280` 又在同一文件内将其重写为纵向 `display: flex; flex-direction: column; max-width: min(296px, ...)`。
  - `L1245-1253`: **减动效无障碍违规**——加载旋转类 `.atlas-spin`（`animation: atlas-spin 0.9s linear infinite`）既未包含在文件尾部的 `@media (prefers-reduced-motion: reduce)` 中，也无 `html[data-reduce-motion="true"]` 抑制规则，违反 WCAG 2.3.3 动效抑制规范。
- **更优替代方案**: 按上述 4 个子功能域拆分样式文件；合并重复的 `.atlas-user-location-notice` 块；通过提高容器作用域选择器（`.atlas-map-viewport .maplibregl-ctrl-...`）替代 22 处 `!important`；将 `.atlas-spin` 纳入全套减动效静止降级列表。

### 205. `apps/web/src/components/atlas/module-recovery.css`
- **行数**: `579`
- **职责**: 模块级崩溃错误边界（`RecoverableModule.tsx`）恢复工作台卡片、故障诊断步骤条、本地数据安全徽章与操作按钮样式。
- **真实使用状态**: `ACTIVE`（被 `RecoverableModule.tsx` 导入，而 `RecoverableModule.tsx` 在 `apps/web/src/main.tsx` 中包裹**全应用各大工作区**，并非仅服务于 Atlas）。
- **目录与命名评判**: **严重职责错置**——明明是宿主桌面 OS 级的通用崩溃自愈 UI 样式，却放在 `components/atlas/` 下且所有类名硬带 `.atlas-module-*` 前缀，导致即使完全不加载岗位地图模块的首屏包也被迫打入 `components/atlas/` 目录资产。
- **逻辑 / CSS 缺陷（精确 1-based 行号）**:
  - `L556-579`: 仅覆盖 `@media (prefers-reduced-motion: reduce)`，未覆盖宿主桌面级 `html[data-reduce-motion="true"]` 与 `.os-desktop[data-reduced-motion="true"]`；且响应式布局基于视口 `@media (max-width: 640px)` 而非 `@container`，在局部小部件崩溃嵌于侧边栏时排版局促。
- **更优替代方案**: 连同 `RecoverableModule.tsx` 与 `module-recovery.ts` 整体上移至 `apps/web/src/app-shell/error-recovery/`，更名为 `.os-module-recovery-*` 并改用 `@container` 容器查询。

### 206. `apps/web/src/components/atlas/module-recovery.ts`
- **行数**: `339`
- **职责**: 前端动态分包加载失败（ChunkLoadError / Vite CSS preload error）自动清缓存与 Service Worker 自愈刷新、错误脱敏指纹计算，以及崩溃兜底导出本地 `localStorage` JSON 备份包。
- **真实使用状态**: `PARTIAL_DEAD_EXPORT`（被 `apps/web/src/main.tsx` 与 `RecoverableModule.tsx` 导入；`RECOVERY_QUERY_PARAM`、`RecoveryStepUpdate`、`clearStaleBrowserCaches`、`errorReferenceCode`、`extractErrorMessage`、`inspectLocalDataSummary` 6 个导出外部零引用，`buildCacheBustedUrl`、`collectSafeLocalBackupPayload`、`sanitizeErrorMessage` 3 个导出仅测试引用）。
- **目录与命名评判**: 与 #82 相同，属于 `apps/web/src/app-shell/` 顶层基础设施，严禁继续寄居在 `components/atlas/`。
- **多租户隐私安全高危缺陷（精确 1-based 行号）**:
  - `L38, L187, L224`: **P1 多租户本地数据无差别全量导出泄漏**——当用户在崩溃恢复界面点击“导出本地安全备份”时，`collectSafeLocalBackupPayload` 遍历整个 `window.localStorage`，把所有键名匹配 `/^better-?me[.:_-]/i`（`L34`）的记录**不分 `ownerId` / 账号命名空间**一锅端打包进明文 JSON 下载文件！在多用户切换过的共享桌面/浏览器上，当前用户点击一次导出备份即可把此前登录过的其他用户的简历草稿、私密住处锚点（`privateStorage` 命名空间键同样以 `better-me:` 开头！）一并导出；且敏感字段过滤仅靠键名黑名单正则 `SENSITIVE_KEY_PATTERN`（`L38`），若任何 JSON 值内部嵌套了凭据或 API Key 则原样明文泄出。
- **更优替代方案**: 迁移至 `app-shell/error-recovery/`；备份导出必须严格限定在当前已认证 `currentPrincipal()?.id` 的 `privateStorage` 前缀范围内（未登录匿名态禁止导出实名租户命名空间数据），并对导出 JSON 值对象递归脱敏 token/key/secret 字段；收敛 6 个无需对外暴露的内部函数 `export`。

### 207. `apps/web/src/components/atlas/nearby-company-radar.ts`
- **行数**: `221`
- **职责**: 将服务端周边 POI 企业发现结果与本地 `AtlasDataset` 已入库岗位办公点按空间距离融合去重，构建“附近企业雷达”排序列表与职能分类统计。
- **真实使用状态**: `PARTIAL_DEAD_EXPORT`（被 `AtlasWorkspace.tsx` 与 `AtlasNearbyRadar.tsx` 导入；导出类型 `NearbyRadarTargetPoint` 零外部引用）。
- **目录与命名评判**: 应迁至 `domains/atlas/features/nearby-radar/nearby-company-radar.ts`。
- **架构倒置与国际化缺陷（精确 1-based 行号）**:
  - `L2`: 反向导入 `./prototypes/user-location` 中的类型与距离工具。
  - `L121, L199, L211`: 硬编码中文分类与来源标签（`"库内岗位办公点"`、`"附近已采办公点"`、`"全部职能"`），导致分类筛选器与卡片徽章直接与中文字符串强绑定，英文模式下无法本地化。
- **更优替代方案**: 使用稳定职能枚举 ID（如 `"ALL"`）替代 `"全部职能"` 作为状态键值，按 `locale` 映射显示文本，解除对 `prototypes/` 的向上依赖。

### 208. `apps/web/src/components/atlas/official-job-discovery-client.ts`
- **行数**: `31`
- **职责**: 调用本机认证路由 `/api/v1/jobs/official-discovery` 执行基于简历画像的官方渠道岗位发现，并用 `@better-me/opportunities` 的 Zod Schema 严格校验请求与响应。
- **真实使用状态**: `ACTIVE`（被 `AtlasResumeDiscovery.tsx` 与 `JobSearchConversation.tsx` 导入）。
- **目录与命名评判**: 契约干净、输入输出双重 Zod 校验严谨；建议随传输客户端归入 `domains/atlas/transport/`。
- **微小局限（精确行号）**:
  - `L18`: `createAtlasToolRequest(options.endpoint, options.token)` 每次调用新建闭包（开销极小，可复用 `service-client` 实例）。
- **更优替代方案**: 直接挂载为 `createAtlasSourceClient` 的标准方法 `officialJobDiscovery` 统一管理。

### 209. `apps/web/src/components/atlas/platform-auth-hub.css`
- **行数**: `923`
- **职责**: 招聘平台账号授权中心弹窗（`PlatformAuthHub.tsx`）、平台卡片状态矩阵、内嵌登录引导、真机 Chrome 启动桥接与 Cookie 粘贴导入向导样式。
- **真实使用状态**: `UNUSED`（传递性死资产：全仓仅被零外部引用的孤立组件 `PlatformAuthHub.tsx` 导入，已被 `RecruitmentAccountsModal.tsx` 取代，零运行时可达路径；建议随 `PlatformAuthHub.tsx` 一并删除释放 `1,388` 行，若保留重启用则按下述方案拆分）。
- **大文件拆分方案（>=600 行具象拆解，目标单文件 <=310 行）**:
  1. `domains/atlas/features/platform-auth/styles/auth-hub-dialog-shell.css`（~260 行）：迁出模态框遮罩、头部摘要统计条、底部操作栏与响应式/减动效规则（原 `L1-237, L857-923`）。
  2. `domains/atlas/features/platform-auth/styles/auth-hub-platform-grid.css`（~300 行）：迁出平台状态卡片、连接徽章、风险提示与快捷验证动作区（原 `L239-538`）。
  3. `domains/atlas/features/platform-auth/styles/auth-hub-cookie-wizard.css`（~310 行）：迁出 Cookie 提取指引步骤、代码框与导入校验反馈面板（原 `L539-855`）。
- **目录与命名评判**: 单一弹窗样式膨胀至 923 行，且使用了与 Atlas 其余模块截然不同的设计令牌体系。
- **主题令牌分裂与 CSS 缺陷（精确 1-based 行号）**:
  - `L16-35`: **设计令牌与暗色选择器体系分裂**——Atlas 全域统一使用 `--color-panel`、`--color-paper`、`--color-ink`、`--color-line` 与 `[data-theme="dark"]`，而本文件另起炉灶自造 `--surface-primary`、`--text-primary`、`--border-color` 并混写 `:root[data-theme="dark"], .theme-dark`，导致宿主主题微调无法同步生效，被迫在文件内硬编码大量 `#11161d`、`#1b222c` 暗色十六进制色值。
  - `L895-923`: 虽同时声明了 `@media (prefers-reduced-motion: reduce)` 与 `html[data-reduce-motion="true"]`，但 `L860-893` 布局折叠仍使用视口级 `@media (max-width: 680px)`。
- **更优替代方案**: 按上述 3 文件拆分，彻底对齐宿主统一的 `--color-*` 语义设计令牌与 `[data-theme="dark"]` 主题机制，删除私有重复色板定义。

### 210. `apps/web/src/components/atlas/platform-search-links.css`
- **行数**: `39`
- **职责**: 外部招聘平台一键跳转搜索快捷外链胶丸组（`.atlas-platform-links`）样式。
- **真实使用状态**: `ACTIVE`（被 `PlatformSearchLinks.tsx` 导入）。
- **目录与命名评判**: 体量小巧，应归入 `domains/atlas/components/platform-links/`。
- **无障碍减动效缺失缺陷（精确 1-based 行号）**:
  - `L9, L17, L24, L27, L31, L34`: 定义了 `transition` 与悬停上浮 `transform: translateY(-1px)` / 点击缩放 `scale(0.98)`，但**全文件完全缺失 `@media (prefers-reduced-motion: reduce)` 及 `html[data-reduce-motion="true"]` 抑制规则**！
- **更优替代方案**: 补充标准减动效媒体查询与宿主属性规则关闭 `transition` 和位移变换。

### 211. `apps/web/src/components/atlas/presentation.json`
- **行数**: `31`
- **职责**: 配置岗位发布时效展示基准时区与各类招聘来源（企业官网、ATS 供应商、综合招聘平台等）的徽章分类映射字典。
- **真实使用状态**: `ACTIVE`（被 `presentation.ts:3` 导入）。
- **目录与命名评判**: 静态展示配置，应归入 `domains/atlas/config/presentation.json`。
- **全球化与地域偏见缺陷（精确 1-based 行号）**:
  - `L3`: **硬编码全球唯一时区 `"timeZone": "Asia/Shanghai"`**——所有用户在浏览岗位“今天发布 / 昨天发布”日历天边界时全部按东八区北京时间切分，北美/欧洲/澳洲本地用户在当地下午发布的岗位会被错算到第二天或前一天！
  - `L5-29`: 所有分类 `label` 与 `detail` 字段均为纯中文硬编码（`"企业官网"`、`"招聘系统"`、`"综合平台"`）。
- **更优替代方案**: 默认时区改为运行时读取 `Intl.DateTimeFormat().resolvedOptions().timeZone`（仅在测试或无法解析时回退 `"UTC"`），配置字典改为多语言 i18n key。

### 212. `apps/web/src/components/atlas/presentation.ts`
- **行数**: `402`
- **职责**: 解析 `presentation.json`，结合 `AtlasDataset` 构建岗位来源归属徽章（区分官网直招、Greenhouse/Lever/Workday 等托管 ATS 与第三方平台）及精确到小时/天的发布时效状态。
- **真实使用状态**: `PARTIAL_DEAD_EXPORT`（被 Atlas 内部 7 个文件以及**跨领域的 `GlobalWorkspaceOverlays.tsx`、`SkillEvidenceAtlas.tsx` 和设计系统基础组件 `design-system/components/CommandPalette.tsx`** 导入；`AtlasPublicationOptions`、`AtlasPublicationStatus`、`AtlasSourceBadge` 零引用，`buildAtlasListingPresentations`、`getDefaultAtlasPresentationConfig`、`parseAtlasPresentationConfig` 仅测试引用）。
- **目录与命名评判**: **架构分层倒置**——基础设计系统 `design-system/components/CommandPalette.tsx` 与全局浮层 `GlobalWorkspaceOverlays.tsx` 反向依赖业务子目录 `components/atlas/presentation.ts`！
- **重复索引与国际化缺陷（精确 1-based 行号）**:
  - `L165-184, L372`: 100% 硬编码中文发布时间文案（`"今天发布（仅日期）"`、`"刚刚发布（不足 1 小时）"`、`"发布时间待核对"`），且无任何 `locale` 参数支持——这直接迫使下游 `card-badges.ts:55-76` 不得不在外部重新手写一套英文日期格式化逻辑来绕过它！
  - `L209-268`: 内部单独手写了一套 60 行的 `WeakMap` 数据集哈希索引 `getDatasetLookupIndex`，与同目录 `dataset-index.ts` 完全重复造轮子。
- **更优替代方案**: 将通用岗位展示格式化下沉至 `@better-me/opportunities`（切断 `design-system` 对 `components/atlas` 的反向引用），直接复用统一的 `getDatasetIndex(dataset)`，并原生支持 `locale` 与用户本地时区。

### 213. `apps/web/src/components/atlas/preview-origin.ts`
- **行数**: `38`
- **职责**: 校验本地/同源/预览网关 URL 合法性（`isAllowedAtlasOrigin`），并根据运行模式（Cookie Session Auth vs Preview Ticket vs 本地 Bearer Token）生成请求鉴权头（`atlasAuthHeaders`）。
- **真实使用状态**: `ACTIVE`（被 6 个 Atlas 模块及 **`lib/platform-search-client.ts`、`lib/background-enrichment-client.ts`、`services/phone-use-client.ts`** 共 9 个模块导入；1 个测试引用）。
- **目录与命名评判**: 已被手机自动化 `phone-use-client` 等非 Atlas 服务广泛用作网关 Origin 安全守卫，应上移至 `apps/web/src/lib/service-origin-auth.ts`。
- **端口硬编码与自托管限制缺陷（精确 1-based 行号）**:
  - `L6`: 硬编码开发服务器白名单 `['http://localhost:5173']`——当本地 `5173` 端口被占用、Vite 自动顺延至 `http://localhost:5174` 或开发者通过 `http://127.0.0.1:5173` 访问时，`atlasPreviewOrigin()` 直接返回 `undefined` 导致预览票据头静默丢失！
  - `L20, L26`: 仅放行 `127.0.0.1 / localhost / [::1]` 的 HTTP 或严格同源 `https:`；开源用户在家庭/团队局域网通过 `http://192.168.x.x:5178` 或 Tailscale 内网 HTTP 访问自托管宿主服务时会被直接拦截报错。
- **更优替代方案**: 允许 `configured` 与显式配置的开发/自托管授信 Origin 列表匹配（不写死 `:5173`），并迁入 `apps/web/src/lib/`。

### 214. `apps/web/src/components/atlas/real-chrome-launch-bar.css`
- **行数**: `364`
- **职责**: 本地真机 Chrome 调试端口启动控制条（`.real-chrome-launch-bar` 完整版与紧凑版）样式。
- **真实使用状态**: `ACTIVE`（被 `RealChromeLaunchBar.tsx` 导入）。
- **目录与命名评判**: 浏览器自动化宿主桥接 UI，建议归入 `domains/atlas/features/platform-auth/` 或宿主共享浏览器控制组件目录。
- **全局样式污染与令牌分裂缺陷（精确 1-based 行号）**:
  - `L80-94`: **P1 全局无前缀类名污染 Bug**——在顶层直接定义完全无组件作用域限定的 `.status-dot`、`.status-dot.green`、`.status-dot.gray`（强制 `width: 8px; height: 8px; border-radius: 50%; display: inline-block`）！一旦该 CSS 被加载，整个 Desktop Agent OS 任何工作区（简历、终端、设置、状态栏）只要使用了常见类名 `.status-dot` 就会被意外篡改尺寸与颜色！
  - `L6, L14-18, L63-67`: 使用 `--surface-secondary` / `--border-subtle` 与 `.dark` 类选择器（与宿主 `--color-panel` / `[data-theme="dark"]` 令牌体系不一致），并写死 `#181d24`、`#272f3d` 暗色背景色。
- **更优替代方案**: 立即将 `.status-dot` 限定为 `.real-chrome-launch-bar .status-dot`（或改用 `.real-chrome-status-dot`），并统一替换为主设计系统 `--color-*` 语义变量。

### 215. `apps/web/src/components/atlas/recruitment-accounts.css`
- **行数**: `164`
- **职责**: 招聘账号连接与内嵌登录引导弹窗（`RecruitmentAccountsPanel.tsx`）样式。
- **真实使用状态**: `ACTIVE`（被 `RecruitmentAccountsPanel.tsx` 导入）。
- **目录与命名评判**: 应与 `PlatformAuthHub` 一并归入 `domains/atlas/features/platform-auth/`。
- **CSS 耦合与响应式缺陷（精确 1-based 行号）**:
  - `L1, L4, L158`: 选择器强行绑死祖先链 `.atlas-workspace.atlas-command-center .atlas-settings-dialog...`，导致账号管理面板一旦脱离 `.atlas-workspace`（例如从全局系统设置或简历搜岗弹窗打开）即丢失宽度、高度网格与错误换行样式！
  - `L31, L162-164`: 4 列平台网格仅在视口 `@media (max-width: 630px)` 下折为 2 列，未使用 `@container` 容器查询。
- **更优替代方案**: 解耦 `.atlas-workspace.atlas-command-center` 祖先链依赖，使弹窗样式自包含，并改用 `@container` 控制网格列数。

### 216. `apps/web/src/components/atlas/resume-discovery.css`
- **行数**: `1,266`
- **职责**: “按简历搜岗位”智能发现面板（`AtlasResumeDiscovery.tsx`）与后台巡检弹窗（`BackgroundJobWatch.tsx`）全套样式——含画像条件表单、学历门槛徽章、覆盖率折叠卡、企业分组岗位列表、技能匹配标签及精选外企/自定义 ATS 监控名录（Boutique Watchlist）。
- **真实使用状态**: `ACTIVE`（被 `AtlasResumeDiscovery.tsx` 与上层 `BackgroundJobWatch.tsx` 同时导入）。
- **大文件拆分方案（>=600 行具象拆解，目标单文件 <=340 行）**:
  1. `domains/atlas/features/resume-discovery/styles/discovery-criteria-form.css`（~260 行）：迁出输入双列网格、偏好勾选胶丸、学历友好度徽章与主操作按钮（原 `L1-247, L1245-1249`）。
  2. `domains/atlas/features/resume-discovery/styles/discovery-results-header.css`（~330 行）：迁出折叠面板通用摘要头、KPI 统计条、不可用告警框、查询词芯片与发现进度卡（原 `L248-639`）。
  3. `domains/atlas/features/resume-discovery/styles/discovery-company-cards.css`（~340 行）：迁出企业分组卡片、折叠岗位项、技能标签、出差证据条、详情预览与未核实线索列表（原 `L640-898, L1061-1244`）。
  4. `domains/atlas/features/watchlist/boutique-watchlist.css`（~180 行）：迁出 `BoutiqueWatchlistPanel.tsx` 专属的 `.ard-watchlist-*` 样式及减动效规则（原 `L899-1060, L1251-1266`）。
- **目录与命名评判**: 1,266 行单文件同时承载了搜岗表单、企业结果流与独立子组件 `BoutiqueWatchlistPanel` 的样式，且被宿主级 `BackgroundJobWatch.tsx` 跨层引用。
- **暗色对比度、重复规则与减动效缺陷（精确 1-based 行号）**:
  - `L106, L161`: 使用 `margin-top: 8px !important` 与 `margin: 0 !important` 对抗文件自身 `L8` 的 `.atlas-resume-discovery p` 后代规则。
  - `L111, L126, L148, L153, L158, L417, L756, L955, L1014, L1084, L1120, L1198`: **暗色模式 WCAG 对比度缺陷**——全文件无任何 `[data-theme="dark"]` 适配，上述 12 处徽章/提示文字全部写死面向白底设计的深绿 `#047857` / `#0f766e`、深琥珀 `#b45309`、深玫红 `#be123c` 配 `rgba(..., 0.08)` 极淡透明底；在深色主题（`--color-panel: #141923`）下深绿/深红文字溶入深色背景，对比度跌至 `~2.6:1–3.1:1`（远低于 WCAG AA `4.5:1` 标准）！
  - `L797-799` vs `L840-843`: 同一选择器 `details.ard-company-jobs > .ard-job-item:first-of-type` 在相隔 40 行处被拆成两段重复书写。
  - `L1055-1059, L1245-1249`: `.ard-watchlist-grid` 与 `.ard-inputs` 仅使用视口 `@media (max-width: 640px/580px)`，嵌在桌面端窄抽屉内不会自动切为单列。
  - `L1251-1266`: 仅声明 `@media (prefers-reduced-motion: reduce)`，缺失 `html[data-reduce-motion="true"]` 与 `.os-desktop[data-reduced-motion="true"]`，且遗漏了禁用 `:hover` / `:active` 的 `transform: none`（`L92, 189, 207`）。
- **更优替代方案**: 按上述 4 文件拆分；使用 `light-dark(#047857, #34d399)`（或语义状态令牌 `--color-success-ink` / `--color-warning-ink` / `--color-danger-ink`）修复深色模式徽章可读性；改用 `@container` 容器查询并补齐宿主减动效规则。

### 217. `apps/web/src/components/atlas/resume-prefill.ts`
- **行数**: `231`
- **职责**: 从当前激活的简历版本（`ProjectedResume`）或事实库（`FactBase`）中无损提取搜索默认目标岗位、意向城市（自动区分国内省市 vs 全球/纯远程）、高频技术栈芯片与期望年薪标签。
- **真实使用状态**: `PARTIAL_DEAD_EXPORT`（被 `AtlasWorkspace.tsx` 与 `lib/resume-discovery-criteria.ts` 导入；导出类型 `ResumePrefillSuggestion` 外部零显式引用）。
- **目录与命名评判**: 跨简历域与岗位域的数据映射器，已被 `apps/web/src/lib/resume-discovery-criteria.ts` 引用，应迁至 `apps/web/src/lib/resume-prefill.ts`。
- **逻辑死字段与地域/币种硬编码缺陷（精确 1-based 行号）**:
  - `L71, L121-124, L226`: **恒为 `undefined` 的死字段 Bug**——`L71` 写死 `const countryCode: string | undefined = undefined;`，全函数 231 行没有任何一处对其赋值（即便 `L122` 进入 `mode = "global"` 海外地址分支，如简历填写 `"San Francisco, US"` 或 `"Singapore"`，也从未解析国家代码），最后在 `L226` 原样返回恒为 `undefined` 的 `countryCode`，导致海外简历打开 Atlas 时无法自动预选目标国家！
  - `L41-42, L49, L62`: 多语言字段固定优先取 `.zh || .en`，忽略用户当前激活的简历语言/UI 语言。
  - `L80-93`: 将香港/澳门/台湾简历地点强制设为 `mode = "domestic"` 且 `chinaSelection = { provinceCode: "HK" | "MO" | "TW" }`，但下游国内三大招聘平台与 `china-administrative` 省市级联表在猎聘/51Job/LinkedIn 的地区编码体系中常将港澳台归入海外/跨境渠道，易造成渠道漏检。
  - `L205-212, L218, L229`: 无条件假定 `factBase.profile.salaryRange.minK` 为“人民币月薪（千元）× 12 个月折算人民币万元年薪”（`期望年薪 ≥ ${salaryMinWan}万`），若海外用户录入美元/欧元薪资会产生荒谬折算；且摘要兜底硬编码中文 `"未提供简历画像"`。
- **更优替代方案**: 在 `mode === "global"` 分支接入国家/城市解析为 `countryCode` 赋真值；按 `salaryRange.currency` 区分币种与计薪周期，按 `locale` 生成摘要文案。

### 218. `apps/web/src/components/atlas/reverse-office-lookup.ts`
- **行数**: `613`
- **职责**: 多源办公地址反查客户端与两阶段乐观并发确认编排器——组装同企业已知办公点线索、按需水合浏览快照完整 JD 证据、调用 `/api/network/reverse-office-lookup(-batch)` 与高德 Key 管理接口，并以确定性 SHA-256 幂等键执行“晋升地点类型 → 确认门牌 WGS-84 坐标”两步可审计提交。
- **真实使用状态**: `PARTIAL_DEAD_EXPORT`（被前端 `AtlasReverseOfficePanel.tsx`、`AtlasAddressEnrichment.tsx` 及**服务端 `apps/web/server/network-proxy.ts`** 导入；`buildReverseLookupInputForJob` 无外部直接调用，`buildReverseOfficeIdempotencyKeys` 与 `collectKnownCompanyOffices` 仅测试引用）。
- **大文件拆分方案（>=600 行具象拆解，目标单文件 <=260 行）**:
  1. `domains/atlas/features/reverse-office/lookup-payload-builder.ts`（~255 行）：迁出反查候选/结果契约类型、匿名企业过滤、`collectKnownCompanyOffices` 与 `buildReverseLookupInputWithEvidence`（原 `L1-259`）。
  2. `domains/atlas/features/reverse-office/lookup-network-client.ts`（~80 行）：迁出单条/批量反查 HTTP 请求与高德 API Key 状态读写函数（原 `L261-326`）。
  3. `domains/atlas/features/reverse-office/confirm-reversed-office.ts`（~280 行）：迁出确定性幂等键派生与 `confirmReversedOfficeCandidate` 两阶段 CAS 提交恢复状态机（原 `L328-613`）。
- **目录与命名评判**: 单文件超过 600 行，把纯数据清洗、无鉴权网关请求和 `job-service` 乐观锁事务状态机耦合在一起，且被服务端 `network-proxy.ts` 反向引用类型。
- **性能、网络鉴权与地域硬编码缺陷（精确 1-based 行号）**:
  - `L142-187, L197, L203, L207`: **批量反查时的 $O(K \times (C + L + J))$ 重复全表线性扫描**——`buildReverseLookupInputForJob` 未使用 `getDatasetIndex(data)`，每次调用都执行 `data.companies.find`、`data.locations.find`、`data.listings.find`，并在 `collectKnownCompanyOffices` 内每次新建 `new Map(data.locations.map(...))` 并遍历全量 `data.jobs`；当 `AtlasAddressEnrichment` 为数十个待补全岗位批量构建请求体时产生平方级重复遍历开销。
  - `L265, L282, L311, L317`: **网关请求缺失鉴权头与 Origin 绑定**——尤其是 **`PUT /api/network/amap-key`（`L317` 修改本机高德 API Key 持久化配置）**，直接发起裸 `fetch("/api/network/amap-key", { method: "PUT", ... })`，不附带任何 Bearer Token / Session CSRF 保护头，也不支持非根同源网关地址。
  - `L464, L547, L579, L595`: **单次确认门牌触发 2–3 次全量数兆岗位快照重复下载**——`confirmReversedOfficeCandidate` 在正常无冲突路径下先调一次 `await client.browseSnapshot()`（`L464`），完成 `confirmOfficeAddress` 拿到包含最新 `officeReceipt.location` 与 `officeReceipt.revision` 的回执后，在 `L579` **又无条件重新全量拉取一次 `await client.browseSnapshot()`**！若用户连续确认 10 个候选地址，浏览器会重复拉取并解析 20 次全库快照。
  - `L178, L476`: 国别缺失时硬编码回退 `"CN"`（`loc.countryCode ?? "CN"`），将未知国籍海外企业地点强标为中国。
- **更优替代方案**: 按上述 3 模块拆分；接入 `getDatasetIndex(data)` 将单岗位载荷构建降至 $O(1)$；`confirmReversedOfficeCandidate` 可选传入调用方当前内存快照避免 `L464` 预拉取，并在成功后直接基于 `officeReceipt.location` 局部合并更新而不必在 `L579` 重拉全库；为 `/api/network/*` 写接口补齐同源会话/令牌鉴权。

### 219. `apps/web/src/components/atlas/service-client.ts`
- **行数**: `439`
- **职责**: 本机认证岗位服务（`/api/v1/*`）全功能强类型 RPC 客户端——内置流式 UTF-8 字节上限读取器（默认 32MB）、幂等键校验、响应契约 Zod 解析及双向交叉不变量断言（覆盖地图参考点、重复岗位归并/撤销、地点与门牌确认/撤销、来源发现/注册/预览/同步、核对卡片导入与实际控制人覆盖）。
- **真实使用状态**: `PARTIAL_DEAD_EXPORT`（被 24 个生产文件与 19 个测试文件广泛导入；`AtlasRegisterSourceSchema`、`AtlasSourceListSchema`、`AtlasSourcePreviewSchema`、`AtlasSourceSyncSchema` 4 个导出外部零引用）。
- **目录与命名评判**: 作为 24 个模块依赖的核心客户端基石，不应混在 UI 组件文件夹 `components/atlas/` 中，应迁至 `domains/atlas/transport/service-client.ts` 并按子域拆解。
- **序列化判等脆弱性与代码组织缺陷（精确 1-based 行号）**:
  - `L129`: 在文件第 129 行中间位置插入 `import { ... } from './preview-origin'`，违背顶层统一导入规范。
  - `L232, L268, L354`: **键序敏感的 `JSON.stringify` 响应交叉校验脆弱性**——在 `previewMerge`（`L232`）、`previewRevokeMerge`（`L268`）和 `geocodeCandidates`（`L354`）中直接用 `JSON.stringify(result.input) !== JSON.stringify(query)` 校验服务端回显输入是否与客户端一致！一旦服务端序列化或 Zod 解析后的对象字段顺序与客户端稍有出入（尤其含可选字段时），合法响应会被客户端直接误杀抛出 `AtlasSourceServiceError("invalid-response")`！
  - `L126, L132-137, L142-161, L184-198, L216-434`: 全部 30 余处客户端校验与网络异常消息均硬编码纯中文文案。
- **更优替代方案**: 将 `import` 移回文件首部；用键序无关的结构化深度相等断言替代 `JSON.stringify` 判等；将 220 行的巨型 `createAtlasSourceClient` 按领域拆分为 `reconciliation`、`locations`、`sources`、`imports` 四个可组合子客户端，清理 4 个死导出 Schema。

### 220. `apps/web/src/components/atlas/snapshot-sync.ts`
- **行数**: `75`
- **职责**: 维护按连接隔离的串行化快照增量同步流（自动协商分页增量 `/api/v1/dataset/sync-page` → `/api/v1/dataset/sync` → 旧版全量导出降级，保证绝不提交半截基线游标）。
- **真实使用状态**: `ACTIVE`（被 `browse-reader.ts` 与 `compute-worker.ts` 导入；2 个测试引用）。
- **目录与命名评判**: 核心同步状态机设计精良，应迁入 `domains/atlas/transport/snapshot-sync.ts`。
- **架构越界与取消排队延迟缺陷（精确 1-based 行号）**:
  - `L2-5`: 跨 App 相对路径 `../../../../job-service/src/dataset-sync-contract` 越界直连后端源码。
  - `L25-26, L71`: 后到的 `read(..., { signal })` 无条件排队挂在 `state.tail.then(...)` 之后；若前一个长基线同步正在耗时下载，而第二个排队请求绑定的 `signal` 已经触发 `abort`，第二个请求仍必须干等前一个请求彻底跑完后才能走到 `L26` 抛出 `AbortError`。
- **更优替代方案**: 将 `dataset-sync-contract` 迁入 `@better-me/opportunities`；在等待 `state.tail` 阶段用 `Promise.race([state.tail, abortPromise(options.signal)])` 让已取消的调用方立即快速失败返回，同时不影响 `state.tail` 队列本身。

### 221. `apps/web/src/components/atlas/snapshot-transport.ts`
- **行数**: `122`
- **职责**: 提供带字节预算上限（默认 96MB）、严格 UTF-8 解码与标准信封（`{ ok: true, requestId, value }`）校验的底层快照 HTTP 传输读取器及旧版全量导出回退适配器。
- **真实使用状态**: `ACTIVE`（被 `baseline-reader.ts`、`snapshot-sync.ts`、`browse-reader.ts`、`client.ts` 及 `lib/resume-job-source.ts` 导入；1 个测试引用）。
- **目录与命名评判**: 底层传输基础设施，应迁入 `domains/atlas/transport/snapshot-transport.ts`。
- **错误状态码丢失与内存分配缺陷（精确 1-based 行号）**:
  - `L4`: 跨 App 相对路径 `../../../../job-service/src/dataset-baseline-contract` 越界导入。
  - `L23`: `Uint8Array.from(chunks.flatMap(chunk => [...chunk]))` 将每个二进制分块的全部字节展开为 JS 装箱 `number[]` 数组再拷贝回 `Uint8Array`（虽有 4,096 字节上限兜底，但属于典型反模式，直接用 `TextDecoder` 流式 `decode(chunk, { stream: true })` 即可零装箱解码）。
  - `L65-67`: **丢弃 HTTP 状态码（`connection-recovery.ts` 正则匹配中文的根因）**——`throw new AtlasClientError("http-error", ...)` 仅把 `response.status` 拼进中文自然语言句子里而未作为数值属性存入 `AtlasClientError`，迫使上层用正则解析中文文案判断 5xx。
- **更优替代方案**: 为 `AtlasClientError` 传入数值 `response.status`；`readSmallToolError` 改用流式 `TextDecoder`；下沉 `dataset-baseline-contract` 至共享包。

### 222. `apps/web/src/components/atlas/source-catalog.css`
- **行数**: `12`
- **职责**: 公开招聘来源目录预设包面板（`SourceCatalogPanel.tsx`）样式。
- **真实使用状态**: `ACTIVE`（被 `SourceCatalogPanel.tsx` 导入）。
- **目录与命名评判**: 12 行半压缩 CSS，应格式化展开并随来源管理组件迁入 `domains/atlas/features/sources/`。
- **CSS 特异性缺陷（精确 1-based 行号）**:
  - `L10-11`: `.atlas-catalog-select` 与 `> input` 连用 3 个 `!important`（`display: flex !important; flex-direction: row !important; width: auto !important`），纯粹为了对抗父容器 `sources-panel.css:1` 中宽泛的 `.atlas-sources-panel label` 与 `.atlas-sources-panel :is(input,...)` 后代选择器污染。
- **更优替代方案**: 收窄 `sources-panel.css` 表单控件选择器或改用 `:where()` 降低基础特异性，移除 3 处 `!important`。

### 223. `apps/web/src/components/atlas/source-catalog.ts`
- **行数**: `80`
- **职责**: 在前端校验并导出仓库内置公开招聘源目录 `config/sources/catalog.json`（限制初始状态必须为禁用待审），提供“在华外企精选”一键包过滤与已安装来源端点去重比对。
- **真实使用状态**: `PARTIAL_DEAD_EXPORT`（被 6 个组件导入；`CHINA_MNC_DEFAULT_SCOPE` 与 `SourceCatalogSchema` 仅测试引用）。
- **目录与命名评判**: 来源目录领域模型，应归入 `domains/atlas/features/sources/source-catalog.ts`。
- **未捕获 URL 解析崩溃、启动开销与地域硬编码缺陷（精确 1-based 行号）**:
  - `L40`: 模块顶层在 import 阶段同步对整份 `catalogJson` 执行重型 `SourceCatalogSchema.parse(catalogJson)`（含多重 `superRefine` 与 URL 校验）。
  - `L41-42`: 硬编码 `CHINA_MNC_PACK_TAG = "在华外企精选"` 与上海首位的 `CHINA_MNC_DEFAULT_REGIONS = ["上海", "北京", "深圳", "苏州", "杭州", "成都", "Remote-APAC"]`，无多地区预设包抽象。
  - `L66` + `L72`: **未捕获 `new URL()` 同步崩溃 Bug**——`sourceCatalogIdentity(source)` 在 `source.entryUrl` 非空时直接调用 `const url = new URL(source.entryUrl)` 而无 `try / catch`！在 `availableCatalogEntries`（`L72`）中会对用户本地已安装的 `installed` 来源列表逐个调用 `sourceCatalogIdentity`；一旦用户配置中存在任何一条格式异常或含模板占位符的 `entryUrl`，`new URL()` 会直接抛 `TypeError: Invalid URL` 导致整个来源目录面板渲染崩溃！
- **更优替代方案**: 在 `sourceCatalogIdentity` 中为 `new URL(source.entryUrl)` 增加 `try / catch` 安全回退至原始 trim 字符串；将精选包抽象为可配置的多区域 `SourceCatalogPack[]` 注册表。

### 224. `apps/web/src/components/atlas/sources-panel.css`
- **行数**: `1`
- **职责**: 来源注册、探测、JSON 导入与同步管理总面板（`AtlasSourcesPanel.tsx`）样式。
- **真实使用状态**: `ACTIVE`（被 `AtlasSourcesPanel.tsx` 导入）。
- **目录与命名评判**: 3.4KB 样式被压成单行 `1` 行文件，完全无法做行级代码评审与合并冲突消解。
- **逻辑 / CSS 缺陷（精确 1-based 行号）**:
  - `L1`: 内部含 3 处 `!important`（`margin-top:14px!important`、`flex-direction:row!important`、`width:16px!important`），且 `.atlas-sources-panel label` / `input` 后代规则污染了内嵌子组件 `SourceCatalogPanel`；三列网格 `.atlas-sources-grid` 依赖视口 `@media(max-width:820px/480px)` 而非 `@container`。
- **更优替代方案**: 格式化还原多行 CSS，用 CSS Modules 或 `@container` 重构表单网格并清零全部 `!important`。

### 225. `apps/web/src/components/atlas/use-atlas-commute-housing.ts`
- **行数**: `762`
- **职责**: 通勤透镜与买房/租房甜点区总控 React Hook——管理多个人锚点（住处/伴侣工作地）、通勤交通方式与出发时段偏好、高德 L2 精确路线按需防抖批量拉取、岗位列表通勤过滤与排序、等时圈生成、甜点区评分计算及地图选点状态协同。
- **真实使用状态**: `PARTIAL_DEAD_EXPORT`（被 `AtlasWorkspace.tsx` 导入；导出的 3 个类型 `AtlasCommuteState`、`MappableJobSummary`、`UseAtlasCommuteHousingOptions` 外部零显式引用）。
- **大文件拆分方案（>=600 行具象拆解，目标单文件 <=220 行）**:
  1. `domains/atlas/features/commute/commute-dataset-selectors.ts`（~160 行）：迁出纯函数 `usableCommuteOfficeLocation`、`filterDatasetJobIdsByCommute` 与 `selectMappableHousingJobs`（原 `L41-108, L548-608`）。
  2. `domains/atlas/features/commute/use-commute-anchors-and-shortlist.ts`（~220 行）：迁出 `useAtlasCommuteState`、多租户存储重水合监听、锚点/房源增删改查及地图拾取快捷键状态（原 `L110-145, L185-220, L238-391`）。
  3. `domains/atlas/features/commute/use-commute-l2-quotes.ts`（~140 行）：迁出高德可用性探测、有界 LRU `l2QuotesMap` 状态与按需批量拉取路线副作用（原 `L202-203, L222-236, L393-475`）。
  4. `domains/atlas/features/commute/use-atlas-commute-housing.ts`（~210 行）：轻量门面组合 Hook，计算 `commuteByJobId`、`displayedVisibleItems`、`isochrones`、`sweetSpots` 与 `commuteOverlay`（原 `L476-547, L610-762`）。
- **目录与命名评判**: 762 行的超级复合 Hook 直接平铺在 `components/atlas/` 下，且向上反向导入 `./prototypes/types`（`L39`）。
- **P0 多租户状态串号、React 状态机反模式与内存缺陷（精确 1-based 行号）**:
  - `L112-114, L185, L264, L295`: **P0 切号后旧用户私密住处坐标跨账号覆写 Bug**——`anchors`、`activeAnchorId`、`prefs` 与 `housingCandidates` 仅在组件首次挂载时通过 `useState(() => load*())` 读取一次 `privateStorage`，**完全没有监听登录用户 `ownerId` / Principal 切换事件重新水合状态**！当用户在桌面端不卸载 `AtlasWorkspace` 直接切换账号后，React 内存中依然保留着账号 A 的私人家庭住址和租房收藏；一旦账号 B 新增或点击同步任何锚点（`L264, L295`），`saveAnchors([candidate, ...prev])` 就会把账号 A 的全部私密住处坐标直接持久化写入账号 B 的 `privateStorage`！
  - `L112-113`: 挂载初始化时连续两次调用 `loadAnchors()`（`L112` 一次，`L113` `loadActiveAnchorId(loadAnchors())` 又重复读取并跑一遍 `localStorage` + Zod 解析）。
  - `L293-302, L309-316`: **严重 React 非纯 State Updater 反模式**——在 `setAnchors((prev) => { ... })` 的纯计算回调内部，直接同步调用了 `saveAnchors`（写 `localStorage`）、`setActiveAnchorId`、`saveActiveAnchorId` 以及 `applyActiveAnchorToWorkspace`（内部又连调 `setAnchor`、`setLatitude`、`setLongitude` 三个外部 `setState` 并修改 `syncingInternalRef.current = true`）！在 React 18 StrictMode 双重调用更新函数时会导致存储双写与跨组件状态撕裂警告。
  - `L202, L459-465, L474`: **`l2QuotesMap` 无上限增长与 Effect 自触发循环**——拉取 L2 通勤路线的 `useEffect`（`L407-474`）把 `l2QuotesMap` 放进了自己的依赖数组（`L474`），每次 `setL2QuotesMap`（`L459`）更新都会立即重跑该 Effect；且 `l2QuotesMap` 无任何容量淘汰上限。
  - `L225`: 硬编码裸 `fetch("/api/network/amap-key")`，重复实现 `reverse-office-lookup.ts:310` 的 `fetchAmapKeyStatus`。
  - `L163` vs `L255, L363, L561, L597`: 明明参数已传入 `locale: "zh" | "en"`（`L163`），内部却依然硬编码中文 `"地图参照点"`、`"我的住处"`、`` `¥${item.monthlyRentCny}/月` `` 与 `"企业"`！
- **更优替代方案**: 监听当前认证用户 `ownerScope` 变化立即重置并重新水合 `anchors / prefs / housingCandidates / l2QuotesMap`；将 `setAnchors` 回调拆回事件处理函数顶层先算新数组再顺序触发存储与关联 `setState`；用 `useRef` 缓存已请求键避免 `l2QuotesMap` 自触发 Effect 并加 LRU 上限；按 `locale` 本地化锚点与租金单位。

### 226. `apps/web/src/components/atlas/use-atlas-job-evidence.ts`
- **行数**: `67`
- **职责**: 当数据集处于轻量 `browseSnapshot` 投影模式且用户点选单个岗位时，按需异步拉取该岗位的完整 JD 描述、薪资、观测记录与原始快照证据，并合并回当前视图数据集。
- **真实使用状态**: `ACTIVE`（被 `AtlasWorkspace.tsx` 导入）。
- **目录与命名评判**: React Hook 应归入 `domains/atlas/hooks/use-atlas-job-evidence.ts`。
- **数据表覆写丢失与跨包越界缺陷（精确 1-based 行号）**:
  - `L3`: 跨 App 相对路径 `../../../../job-service/src/browse-contract` 越界导入。
  - `L58-63`: **全库 `snapshots` 表被单岗位快照直接清空覆盖 Bug**——在构造合并数据集 `merged` 时，`jobs`、`companies`、`locations`、`compensations`、`listings`、`observations` 前 6 张表都严谨使用了 `mergeById(data.*, detail.*)` 做增量合并，唯独第 63 行写成了 **`snapshots: detail.snapshots`**（漏调 `mergeById`）！一旦 `data.snapshots` 中原先带有其他岗位或已水合岗位的快照引用，点选任意一个岗位水合证据就会把整张 `data.snapshots` 表直接替换成仅剩当前这一个岗位的几条快照，破坏全局数据集引用完整性！
  - `L34`: 兜底报错文案硬编码中文 `"岗位完整来源暂未读取，请重新打开。"`。
- **更优替代方案**: 将 `L63` 修复为 `snapshots: mergeById(data.snapshots, detail.snapshots)`；将 `browse-contract` 下沉至 `@better-me/opportunities`。

### 227. `apps/web/src/components/atlas/use-atlas-map-references.ts`
- **行数**: `156`
- **职责**: 为仅有国别与城市名但缺少精确经纬度的办公地点异步请求城市级分布参考坐标（支持大数据集按 1,000 条分批请求或卸载至 `compute-worker` 后台计算，以及页面交互期的 `deferCommit` 延迟提交）。
- **真实使用状态**: `PARTIAL_DEAD_EXPORT`（被 `AtlasWorkspace.tsx` 导入；导出类型 `AtlasMapReferencesInput` 仅测试引用）。
- **目录与命名评判**: 应迁入 `domains/atlas/hooks/use-atlas-map-references.ts`。
- **分批判定错位与国际化缺陷（精确 1-based 行号）**:
  - `L80-83, L90-91`: **分批条件与请求范围维度错位**——`const chunked = snapshotData.locations.length > MAP_REFERENCE_BATCH_SIZE` 检查的是总地点数 `snapshotData.locations.length` 而非真正需要解析城市参考点的 `eligibleIds.length`！当总地点数为 `950` 而其中真正缺坐标的仅 `5` 个时，`!chunked` 分支（`L91`）不传 `locationIds: eligibleIds` 导致服务端白白遍历全部 950 条地点；反之当总地点数为 `1,500` 但缺坐标的仅 `10` 个时，`L81` 在 `offloadToWorker` 分支又按 `1,500` 虚估批次超时时间。
  - `L108, L131-136, L152`: 全部取消、超时、404、409 版本过期提示均硬编码中文。
- **更优替代方案**: 统一按 `eligibleIds.length` 决定分批与超时，并在单批请求中也显式传入 `locationIds: eligibleIds` 减少服务端无效扫描。

### 228. `apps/web/src/components/atlas/use-atlas-pane-layout.ts`
- **行数**: `28`
- **职责**: 基于 `ResizeObserver` 测量嵌入宿主中的 Atlas 工作区实际像素宽度（区别于浏览器总视口宽度），划分为 `"wide" (>=900px) | "medium" (>=600px) | "narrow" (<600px)` 三档布局状态。
- **真实使用状态**: `ACTIVE`（被 `AtlasWorkspace.tsx` 与 `AtlasWorkbench.tsx` 导入；1 个测试引用）。
- **目录与命名评判**: 简洁实用，应迁入 `domains/atlas/hooks/use-atlas-pane-layout.ts`。
- **冗余监听微小缺陷（精确 1-based 行号）**:
  - `L21-25`: 在 `ResizeObserver` 已成功创建并 `observer.observe(element)` 的现代浏览器中，仍无条件额外注册了 `window.addEventListener("resize", measure)`，导致拖拽浏览器窗口边缘时每一帧同步触发两次 `element.getBoundingClientRect()` 强制布局读取。
- **更优替代方案**: 仅在 `!observer`（测试环境无 `ResizeObserver` 降级）时才挂载 `window` `resize` 监听器，并在 `ResizeObserver` 回调中直接读取零重排开销的 `entry.contentRect.width` 替代 `getBoundingClientRect().width`。

### 229. `apps/web/src/components/atlas/use-background-enrichment.ts`
- **行数**: `197`
- **职责**: 轮询观测服务端后台自动补全队列进度（自适应指数退避、页面隐藏暂停轮询、检测到新 `revision` 时自动单飞拉取最新浏览快照并防止旧快照回滚覆盖前台最新写入）。
- **真实使用状态**: `PARTIAL_DEAD_EXPORT`（被 `AtlasWorkspace.tsx` 与 `AtlasBackgroundEnrichmentStatus.tsx` 导入；导出类型 `BackgroundEnrichmentInput` 仅测试引用）。
- **目录与命名评判**: 状态收敛与生命周期清理扎实，应归入 `domains/atlas/hooks/use-background-enrichment.ts`。
- **`NaN` 零延迟死循环轮询隐患（精确 1-based 行号）**:
  - `L135-136` + `L169`: **`Date.parse` 返回 `NaN` 触发 `0ms` 紧密死循环轮询 Bug**——在 `nextDelay()` 中，`const retryAt = status?.nextRetryAt ? Date.parse(status.nextRetryAt) - Date.now() : Infinity; return Math.min(idleDelay, Math.max(1_500, retryAt));`。根据 IEEE 754 规范，若服务端或代理返回了非标准日期字符串使 `Date.parse(status.nextRetryAt)` 为 `NaN`，则 **`Math.max(1_500, NaN)` 返回 `NaN`**，进而 **`Math.min(idleDelay, NaN)` 返回 `NaN`**！随后 `L169` 执行 `setTimeout(() => { void poll(); }, NaN)`——浏览器会将 `NaN` 延迟强制归零为 **`0ms` 立即执行**，瞬间把本应退避的后台轮询打成每秒数十次的无限洪水请求！
  - `L26-28`: 错误提示常量硬编码中文。
- **更优替代方案**: 在 `L135` 显式校验 `const parsedMs = status?.nextRetryAt ? Date.parse(status.nextRetryAt) : NaN; const retryAt = Number.isFinite(parsedMs) ? parsedMs - Date.now() : Infinity;` 彻底杜绝 `NaN` 传播。

### 230. `apps/web/src/components/atlas/use-computed-metadata.ts`
- **行数**: `49`
- **职责**: 派生当前数据集的覆盖率统计与 AI 相关性穿透岗位 ID 列表（支持 Web Worker 异步卸载与主线程同步回退，并在打字/拖拽期保持上一版同作用域覆盖率不闪烁）。
- **真实使用状态**: `ACTIVE`（被 `AtlasWorkspace.tsx` 导入）。
- **目录与命名评判**: 应迁入 `domains/atlas/hooks/use-computed-metadata.ts`。
- **序列化键与国际化缺陷（精确 1-based 行号）**:
  - `L18`: 每次组件重绘都同步执行 `const key = JSON.stringify(options)` 作为 `useMemo` / `useEffect` 依赖键，既依赖属性构造顺序，又在高频悬停重绘时产生无谓字符串分配。
  - `L40`: 异常兜底硬编码中文 `"岗位统计计算失败，请重试连接。"`。
- **更优替代方案**: 直接按 `options` 明确的几个标量/元组字段拆解依赖项（或使用规范化稳定哈希键），并接入 i18n 错误文案。

### 231. `apps/web/src/components/atlas/use-harvest-recovery.ts`
- **行数**: `62`
- **职责**: 将 `HarvestRecoveryController` 桥接为 React 声明式 Hook（绑定当前 `endpoint + token` 连接生命周期，串行化旧控制器 `dispose()` 排空后再启动新连接断点恢复）。
- **真实使用状态**: `ACTIVE`（被 `AtlasWorkspace.tsx` 导入；1 个测试引用）。
- **目录与命名评判**: 应归入 `domains/atlas/features/harvest/use-harvest-recovery.ts`。
- **Promise 链累积与国际化缺陷（精确 1-based 行号）**:
  - `L35`: `draining.current = Promise.all([draining.current, controller.dispose()]).then(() => {});` 在长会话多次切换连接/开关时会不断嵌套延长 `draining.current` Promise 引用链；在 `.finally()` 完成后未重置为静态已决 `RESOLVED_PROMISE`。
  - `L42`: 未连接抛错硬编码中文 `"尚未连接可保存采集断点的本机索引。请先连接后重试。"`。
- **更优替代方案**: 在排空完成后将 `draining.current` 归位为共享 `Promise.resolve()` 释放闭包链引用，错误改为结构化错误码。

### 232. `apps/web/src/components/atlas/workbench-layout.ts`
- **行数**: `96`
- **职责**: 定义 Atlas 三栏工作台（`map` / `jobs` / `detail`）的持久化布局数据结构、预设权重比例、带最小像素宽度约束的权重分配算法（`allocatePaneSizes`）、双栏分割条拖拽重算与换序纯函数。
- **真实使用状态**: `PARTIAL_DEAD_EXPORT`（被 `AtlasWorkbench.tsx` 导入；`PANE_IDS` 与 `PaneValues` 两个导出外部零显式引用）。
- **目录与命名评判**: 算法紧凑纯洁，应随 `AtlasWorkbench.tsx` 归入 `domains/atlas/components/workbench/workbench-layout.ts`。
- **除零 `NaN` 网格崩溃隐患与重复求值（精确 1-based 行号）**:
  - `L38-39`: 在 `parseWorkbenchLayout` 中同一行连续 4 次重复执行 `PANE_IDS.reduce((n, key) => n + data.weights[key], 0)` 求同一权重总和，未提取局部变量。
  - `L56-59` + `L95`: **零权重除零导致 `NaNpx` 炸毁整个工作台 CSS Grid 布局隐患**——在 `allocatePaneSizes` 的 `while (pending.size)` 循环中，`const mass = [...pending].reduce((n, index) => n + weights[ids[index]!], 0);` 未检查 `mass <= 0`！若外部调用方或未来状态变更传入了全 `0` / 非正数权重，`remaining * weights[...] / mass` 计算出 `NaN`；由于 `NaN < PANE_MIN_WIDTH[...]` 为 `false`，`constrained.length` 为 `0`，循环直接走 `L59` 把 `sizes[index] = NaN` 写入结果数组，最终 `paneGridTemplate`（`L95`）输出非法的 **`"NaNpx 14px NaNpx"`** 令整个三栏工作台宽度塌陷消失！
- **更优替代方案**: 在 `L56` 增加 `if (!(mass > 0)) { const even = remaining / pending.size; ... }` 均分兜底守卫，提取 `totalWeight` 局部变量，并移除未外部使用的导出。


---

## Batch 4 阶段总结：FactEditor + ResumeStudio + components/resume/*（简历工作台与事实库编辑域）

### 1. 领域模型撕裂与工作台状态管理（`FactBase` vs `isolatedFactBase`、99-Prop 上帝面板与高频重排风暴）
- **99-Prop 上帝容器与脆弱手写 `memo` 比较器（`ResumeStudioPane.tsx:42-56, 263-363, 949-961, 981-991`）**：`ResumeStudioPaneProps` 堆积了 **99 个顶层扁平属性**，将文档事实编辑、多视图切换、ATS 英文预设、伴随式写作 Copilot、JD 定制替换、导出预检及全局弹窗回调全部经由 `App.tsx` 透传；为压制重绘，文件手写了 3 个自定义 `React.memo` 比较器，不仅只单向遍历 `Object.keys(next)`（未校验 `Object.keys(prev).length === Object.keys(next).length`），且在 `L953` 写入 `if (!nextVis && prev.active && next.active) return true`，导致面板隐藏期间即便文档或选中视图已变更也会阻断内部同步。
- **单视图独立措辞（`isolatedFactBase`）与版本快照预览脱节（`VersionHistoryPanel.tsx:99-100` + `ResumeRefactorCanvas.tsx:222`）**：`VersionHistoryPanel.tsx:99-100` 回放历史快照时直接执行 `projectResume(selected.document.factBase, view)`，既未回退 `?? selected.document.resumeViews[0]`，也未调用 `resolveResumeFactBase(selected.document.factBase, view)`，导致包含 `isolatedFactBase` 的定制简历版本在历史对比面板中渲染出错误的共享基础事实；更严重的是 `ResumeRefactorCanvas.tsx:222` 调用 `compileAndVerifyRefactorPlan` 时会触发 `resume-agent-context.ts:809-811` 无条件抹除所有视图的 `isolatedFactBase`。
- **同步重排循环与富文本区间偏移隐患（`ResumeLayoutQuickControls.tsx:184-216`、`TextFormattingField.tsx:178, 213, 350`）**：`ResumeLayoutQuickControls.tsx` 的「自动缩进至 N 页」（`fitToPages`）在异步 `for` 循环中最多连续 **9 次**调用 `applyLayout` → `onViewChange`，每次都在真实 React 树触发全量 `App` 状态更新、`projectResume` 投影与 IndexedDB 草稿持久化，而非在离屏/本地状态完成二分测量后一次性提交；`TextFormattingField.tsx` 在渲染函数体内同步调用 `setColorSelection(null)`（`L178`），且在执行动词快捷改写或插入脚手架（`L213, L350`）时未本地重算 `TextStyleRange[]` 偏移，强依赖上层控制器事后修补。

### 2. 开源通用 Desktop Agent OS 视角：多租户存储泄漏、浏览器直连 LLM 绕过治理与创始人画像硬编码
- **裸调浏览器 `window.localStorage` 破坏多租户隔离（`ClaimKindSelector.tsx:39-56`、`ResumePreview.tsx:46, 88, 365`）**：项目已设计基于租户作用域的 `privateStorage`（`lib/identity.ts`），但 `ClaimKindSelector.tsx` 将用户自定义经历分类词条直接写入全局 `localStorage.getItem/setItem("betterme_custom_claim_kinds")`，`ResumePreview.tsx` 将预览联动开关写入全局 `"betterme.preview.follow.v1"`，同机切换不同 `ownerId` 账号时发生跨租户配置串号；而 `ResumeWritingCopilot.tsx:981` 则在文件最后一行写 `import { privateStorage as localStorage, ... }` 遮蔽全局标识符，极易引发维护误判。
- **前端弹窗直连第三方 LLM 绕过 `agent-host` 运行时与预算治理（`ResumeImportModal.tsx:256-267, 379`）**：简历导入模态框未走受 `Account Dispatch Budget`、`ExecutionLease` 与审计日志管控的 `agent-host` 通道，而是在浏览器端直接调用 `parseResumeWithVisionAiWithDiagnostics` / `parseResumeWithTextAiWithDiagnostics`；且 `L379` 判定 `canUseAi = llmConfig.provider !== "gemini" || Boolean(llmConfig.apiKey.trim())`，当 `provider` 为 OpenAI / Anthropic / DeepSeek 且 `apiKey` 为空时仍错误判定 `canUseAi === true`。
- **创始人个人调试语料、单一行业偏见与地域/币种硬编码**：
  1. `FactEditor.tsx:928-959` 修改期望薪资任意一端时在 `L935` 与 `L952` **强制覆写 `currency: "CNY"`**（即便用户导入的是 `"USD"` / `"EUR"` 文档也会在改数瞬间被篡改为人民币），并硬编码 `+86 138-0000-0000`（`L1911`）与 `"Industrial Software Engineer · Industrial AI Practitioner"`（`L1836`）。
  2. `ResumeWritingCopilot.tsx:27, 214` 的无意义寒暄过滤正则直接硬编码了开发者本人调试对话原句 `/^(...|那现在这里是闭环了吗.*)$/i`；`ResumeWritingExamples.tsx:7, 10` 四条写作范例中有两条绑定 `.NET` / `C#/.NET`。
  3. `ExportCompliancePrecheckPopover.tsx:174` 硬编码真实外企客户名 `"NXP / 恩智浦"`，`VersionHistoryPanel.tsx:30-32, 119, 184` 与 `DomesticDeliveryPanel.tsx:13, 44, 101` 硬编码 `Asia/Shanghai`（北京时间）与国内三大招聘平台（BOSS 直聘 / 51job / 猎聘）。
  4. `FactEditor.tsx:1457-1478` 与 `ResumeImportModal.tsx:201-214` 均绕过了 `lib/resume-image.ts:42` 的 `readResumeImage`（魔数签名 + 50MP 像素炸弹校验），直接用 `FileReader.readAsDataURL` 将任意尺寸原始图片以无压缩 Base64 塞入 `FactBase.profile.avatarUrl`，撑爆 IndexedDB 快照与 JSON 备份体积。

### 3. CSS 架构碎片化、懒加载跨组件样式黑洞与 A4 打印分页漂移
- **跨组件样式被困在懒加载弹窗 CSS 中（`skill-evidence-atlas.css:440-495` vs `TextFormattingField.tsx:310-357`）**：经构建产物与全仓检索交叉核实，`FactEditor` 核心输入框 `TextFormattingField` 使用的 `.bm-inline-bubble`（选中文字快捷改写浮泡）与 `.bm-scaffold-strip` / `.bm-scaffold-chip`（STAR 脚手架芯片）样式规则竟被写在 `skill-evidence-atlas.css:440-495` 中！由于 `SkillEvidenceAtlas` 是按需懒加载弹窗（打包入独立的 `SkillEvidenceAtlas-*.css`），用户在未打开过「技能证据图谱」弹窗前，在事实编辑器中选中文本弹出的快捷改写工具条完全处于无样式裸奔状态。
- **12 套模板主题 CSS 与 Cesium Widgets CSS 过早全量注入（`ResumeThemeStyles.tsx:1-16`、`AtlasSkillConstellation.tsx:9`）**：`ResumeStudioPane.tsx:671` 一旦挂载预览即渲染 `<ResumeThemeStyles />`，一次性静态导入全部 12 个外部移植模板家族 CSS；`AtlasSkillConstellation.tsx:9` 在模块顶层静态 `import "cesium/Build/Cesium/Widgets/widgets.css"`，即便尚未进入懒加载的 `cesium-scene.ts` 也强行拉入庞大 Cesium 样式表。
- **屏幕 A4 分页参考线与真实 `@media print` 分页高度失准（`ResumePreview.tsx:129-130, 792` vs `resume-paper.css:220`）**：`ResumePreview` 按固定 `A4_PAGE_HEIGHT_PX = 1122.5` 在含上下内边距的 `.resume-document` 上切分虚线；而打印态 `resume-paper.css:220` 将 `.resume-document` 的 `padding` 清零并改由每页独立的 `@page { margin }` 承担页边距，导致第 2 页及后续页在每页交界处累计 `2 × pageMargin` 的可用高度差，多页简历出现「屏幕显示 1.95 页、实际导出 PDF 溢出到第 3 页」的偏差；同时 `ResumePreview.tsx:577-578` 用 `eslint-disable` 强行屏蔽 Hook 依赖检查，漏掉了 `resume.themeOverrides`，导致用户调整主题色/字阶覆盖项后打印样式表 `printCss` 停留在旧缓存值。

---

## Batch 4 逐文件台账（Files 233–279 · 47 files, 16,284 lines）

### 233. `apps/web/src/app-shell/ResumeStudioPane.tsx`
- **行数**: `992`
- **职责**: 简历工作台主面板容器，编排顶部 `ResumeStudioHeader`、左侧 `FactEditor` / `ResumeDesignPanel` / `ResumeWritingCopilot` / `ResumeReplacementEditor` 标签页切换、右侧 `ResumePreview` 画布、12 套移植模板样式注入、实时事实草稿与防抖持久化文档的桥接（`liveEditorDoc`）以及后台巡检提示卡片栈。
- **真实使用状态**: `ACTIVE`（被 `apps/web/src/App.tsx` 作为简历主工作区挂载；`test_ref_count: 0`，缺少针对该 992 行编排层的直接组件单测）。
- **大文件拆分方案（>=600 行具象拆解，目标单文件 <=320 行）**:
  1. `domains/resume/studio/ResumeStudioPane.tsx`（~280 行）：仅保留双栏工作台骨架布局、左右分栏拖拽/折叠编排与子模块装配（原 `L530-947` 主体框架）。
  2. `domains/resume/studio/useLiveEditorDocument.ts`（~130 行）：迁出 `liveEditorDoc` 草稿缓冲、外部版本回滚同步与 `editorLocaleMode` 派生逻辑（原 `L440-528`）。
  3. `domains/resume/studio/useDeferredStudioMounts.ts`（~140 行）：迁出 `previewMounted` 延迟帧挂载、`hasSavedOpenWritingNotes` 会话恢复探测与后台预热逻辑（原 `L68-120, L380-439`）。
  4. `domains/resume/studio/ResumeStudioNoticeStack.tsx`（~190 行）：迁出导入复核横幅、合规提示、JD 定制替换顶栏条与提示卡片组及手写 `memo` 包装清理（原 `L42-67, L122-261, L680-780`）。
- **目录与命名评判**: 放在 `app-shell/` 下承担了过多 `resume` 领域专属状态编排（如 `editorLocaleMode`、写作便签 JSON 嗅探、模板样式挂载），应下沉至 `domains/resume/studio/`，`app-shell` 仅保留轻量路由槽位。
- **逻辑 / 性能 / 记忆化缺陷（精确 1-based 行号）**:
  - `L42-56, L949-961, L981-991`: 3 处自定义 `memo` 比较函数仅遍历 `for (const k of Object.keys(next))` 比较 `prev[k] !== next[k]`，未检查 `prev` 是否拥有已被移除的键；且 `L953` 在 `!nextVis && prev.active && next.active` 时直接返回 `true` 冻结子树，若后台 Agent 在面板隐藏期间更新了 `doc` 或 `activeResume`，恢复显示前内部派生态会滞后。
  - `L70-78`: `hasSavedOpenWritingNotes` 未调用 `JSON.parse` 校验结构，而是对 `privateStorage.getItem(...)` 返回原始字符串直接做 `raw.includes('"state":"open"')` 子串嗅探，若用户笔记正文恰好包含该字面量会误判打开写作面板。
  - `L263-363`: `ResumeStudioPaneProps` 高达 99 个属性，缺乏按领域拆分的 Context 或 Controller 对象契约。
  - `L463`: `editorLocaleMode` 仅在首次挂载用 `() => previewResume.locale` 初始化，当用户切换到不同 `locale` 的另一份 `ResumeView`（而 `FactEditor` 处于折叠或 Design 面板激活态）时，`editorLocaleMode` 不会自动跟随新视图的 `locale`。
  - `L669-673`（`L671` `<ResumeThemeStyles />`）: `previewMounted` 为真时无条件挂载 `<ResumeThemeStyles />`，一次性拉取全部 12 套外部模板家族 CSS。
- **更优替代方案**: 引入类型安全的 `ResumeStudioContext`（拆分为 `DocumentStore`、`PreviewViewStore`、`CopilotBridge` 三个细粒度 Context/Selector Hook），将 Props 从 99 个收敛至 `<10` 个，删除脆弱的 `Object.keys` 全量浅比较器。

### 234. `apps/web/src/components/AtlasSkillConstellation.css`
- **行数**: `64`
- **职责**: 技能岗位星图（`AtlasSkillConstellation`）的容器卡片、顶部指标栏、多候选消歧列表与底部图例样式。
- **真实使用状态**: `ACTIVE`（被 `AtlasSkillConstellation.tsx:8`、`CareerAnalysisPanel.tsx` 及 2 个测试文件引用）。
- **目录与命名评判**: 组件专有样式与大批平铺文件混放在顶层 `src/components/`，且命名使用 PascalCase（同目录多数 CSS 为 kebab-case，风格不一），应随组件迁入 `domains/atlas/skill-constellation/atlas-skill-constellation.css`。
- **样式与主题缺陷（精确 1-based 行号）**:
  - `L23, L27, L44`: 硬编码深色十六进制背景与边框（`#101e29ed`、`#173039`、`#0d1822`），未接入工作区亮/暗主题语义令牌，浅色模式下呈现突兀黑框。
- **更优替代方案**: 统一改用设计系统表面与边框 CSS 变量（`var(--surface-elevated)` / `var(--atlas-surface-glass)`），保持与 `map3d.css` 视觉令牌一致。

### 235. `apps/web/src/components/AtlasSkillConstellation.tsx`
- **行数**: `155`
- **职责**: 基于 Cesium 渲染「简历技能 ↔ 市场岗位簇」三维星图面板，通过 `useScopedAuthority` 校验租户与会话租约，在点击星图节点后查询本地岗位池并支持重名岗位候选消歧。
- **真实使用状态**: `ACTIVE`（被 `CareerAnalysisPanel.tsx` 及 2 个测试文件引用）。
- **目录与命名评判**: 属于职业分析/Atlas 交叉视图，不应平铺在顶层 `components/`。
- **逻辑 / 打包体积 / 国际化缺陷（精确 1-based 行号）**:
  - `L9`（**首屏/分包 CSS 膨胀**）: 虽然 `L23` 使用 `await import("../lib/skill-constellation/cesium-scene")` 动态懒加载 Cesium 运行时，但 `L9` 却在模块顶层静态 `import "cesium/Build/Cesium/Widgets/widgets.css"`，导致只要父面板 `CareerAnalysisPanel` 被加载就立即解析整套 Cesium 原生控件 CSS。
  - `L57, L62, L68, L100, L105, L119-150`: 组件内 100% 硬编码纯中文 UI 文案与 `aria-label`（如 `"技能岗位星图"`、`"身份、会话或授权版本已变化，旧岗位选择没有采用。"`），完全未接入 `useUiLocale` / `t()`。
- **更优替代方案**: 将 `cesium/Build/Cesium/Widgets/widgets.css` 下沉至 `cesium-scene.ts` 动态导入边界内部，补齐中英双语词条映射。

### 236. `apps/web/src/components/AtsDiagnosticTool.tsx`
- **行数**: `302`
- **职责**: ATS（Applicant Tracking System）简历解析度与 JD 关键词匹配诊断面板，提供一键载入当前简历或中/英文示例、总分环与五维拆解进度条、命中/缺失关键词对照及优化建议列表。
- **真实使用状态**: `ACTIVE`（被 `main.tsx`、`GlobalWorkspaceOverlays.tsx`、`PublicLanding.tsx` 3 处生产入口引用；`test_ref_count: 0`，UI 层无单测覆盖）。
- **目录与命名评判**: 应归入 `domains/resume/ats/AtsDiagnosticTool.tsx`。
- **逻辑 / 交互响应性能缺陷（精确 1-based 行号）**:
  - `L30-31`: `useState(initialResumeText)` 与 `useState(initialJdText)` 仅消费首次挂载初值；当用户在外部切换了激活的 JD 或简历视图并重新切回已挂载的诊断工具时，内部状态不会随 props 更新；且 `L50-52` 的 `loadActiveResume()` 只重置 `resumeText` 而不刷新 `initialJdText`。
  - `L33-36`: 在每次按键触发 `resumeText` / `jdText` 变化时，主线程同步无节流执行 `useMemo(() => diagnoseAtsResume(...), [resumeText, jdText, locale])`（内部对百余个词条反复 `new RegExp` 全文扫描），粘贴长篇 JD 或快速输入时阻塞输入框帧率。
- **更优替代方案**: 使用 `useDeferredValue(resumeText)` 与 `useDeferredValue(jdText)` 解耦文本输入与重型正则诊断计算，并在外部 `initialJdText` 切换且用户未手改草稿时自动同步。

### 237. `apps/web/src/components/ClaimKindSelector.tsx`
- **行数**: `343`
- **职责**: 事实要点（Claim）类型选择器（支持 STAR 情境/任务/行动/结果、职责、技术架构、量化成果等预设分类，以及用户新建/删除自定义多巴胺配色标签）。
- **真实使用状态**: `ACTIVE`（被 `FactEditor.tsx:167` 引用；`test_ref_count: 0`）。
- **目录与命名评判**: 属于事实库编辑器专属子控件，应迁至 `domains/resume/fact-editor/ClaimKindSelector.tsx`。
- **逻辑 / 多租户隔离 / 类型安全 / 无障碍缺陷（精确 1-based 行号）**:
  - `L39-56`（**多租户存储串号**）: 直接调用全局 `localStorage.getItem("betterme_custom_claim_kinds")` 与 `localStorage.setItem(...)` 而非租户隔离的 `privateStorage`，不同本地账户共享甚至互相覆盖自定义分类。
  - `L15, L21-37, L164, L204, L237`（**死字段导致英文界面纯中文渲染**）: `PresetKindOption` 定义并填写了全部 `enLabel`（`L15, L21-37`），但组件渲染触发器（`L164, L204`）和下拉项（`L237`）始终只读取中文 `opt.label`，`enLabel` 在全文件零读取！
  - `L228`（**持久化数据污染与不安全强转**）: 点击预设项时调用 `handleSelect(opt.label)` 传入冗长中文展示文本（如 `"STAR · 情境 (Situation)"`）而非稳定的枚举键 `opt.id`（`"star-s"`），迫使 `FactEditor.tsx:170` 执行 `nextKind as FactClaimKind` 伪造类型强转，将展示层中文文案直接固化进 `FactBase` 领域 JSON。
  - `L72, L149-156`: 生成了 `const listboxId = useId()` 却未绑定到触发按钮的 `aria-controls={listboxId}`。
  - `L257-284`: 自定义分类行在 `<div role="option">` 内嵌套删除 `<button>`，且外层 `div` 缺少 `tabIndex` 与键盘 `Enter`/`Space` 处理，纯键盘用户无法选择自定义分类。
- **更优替代方案**: 存储稳定的 `opt.id`（保留对旧文档中文 label 的向后兼容映射），改用 `privateStorage` 按租户隔离自定义分类，并根据 `locale` 切换渲染 `opt.enLabel` / `opt.label`。

### 238. `apps/web/src/components/ClaimOwnershipSelector.tsx`
- **行数**: `344`
- **职责**: 事实要点的贡献角色归属选择器（`owned` 主导负责 / `built` 核心共建 / `participated` 参与协作），支持 Portal 浮层定位、视口翻转碰撞检测、方向键/Home/End 完整键盘导航与关联面试追问提示。
- **真实使用状态**: `ACTIVE`（被 `FactEditor.tsx` 引用，并由 `tests/claim-ownership-selector.test.tsx` 覆盖）。
- **目录与命名评判**: 应与 `claim-ownership-selector.css` 一同归入 `domains/resume/fact-editor/`。
- **逻辑 / 滚动性能缺陷（精确 1-based 行号）**:
  - `L154-159`: 浮层展开期间在 `window` 上注册捕获阶段 `scroll`（`true`）与 `resize` 监听器，每次任意容器滚动事件触发都同步执行 `getBoundingClientRect()` 并立即 `setPopupPos(...)`，未用 `requestAnimationFrame` 合并同一帧内的高频滚动回调。
- **更优替代方案**: 用 `requestAnimationFrame` 节流 `handleReposition`（或迁移至统一的 Floating UI 定位原语），避免编辑器快速滚动时产生同步布局抖动。

### 239. `apps/web/src/components/DomesticDeliveryPanel.tsx`
- **行数**: `115`
- **职责**: 国内招聘平台人工投递辅助面板，生成投递检查回执草稿（账号、收件人、在线简历/附件核对与实际投递时间登记）。
- **真实使用状态**: `ACTIVE`（被 `OpportunityWorkspace.tsx` 引用；`test_ref_count: 0`）。
- **目录与命名评判**: 属于 `opportunities` 投递执行域子面板，不应放在顶层 `components/`，应迁至 `domains/opportunities/delivery/ChannelDeliveryPanel.tsx`。
- **逻辑 / 开源地域锁定缺陷（精确 1-based 行号）**:
  - `L13, L40, L44`: 硬编码仅支持中国大陆三家招聘平台 `PLATFORMS = { boss: "BOSS 直聘", "51job": "51job", liepin: "猎聘" }`，对 LinkedIn、Greenhouse、Lever、Workday、Wellfound 等全球通用招聘渠道直接告警阻断。
  - `L24, L33-34, L59`（**死状态分支**）: 声明了 `[error, setError] = useState("")` 并在 `L59` 渲染 `{error && <p role="alert">{error}</p>}`，但 `L33` 当 `onPrepare(...)` 返回 `false` 时根本未设置错误消息，`setError` 全文件仅被调用过 `setError("")` 清空，`role="alert"` 永远不可达。
  - `L101`: `<input type="datetime-local">` 标签硬编码要求填写 `"北京时间 / Beijing time"`，未读取系统 `Intl.DateTimeFormat().resolvedOptions().timeZone`。
  - `L106`: 投递回执列表使用数组下标 `key={index}`。
- **更优替代方案**: 抽象为插件化渠道投递适配器（`DeliveryChannelProvider`），补齐 `onPrepare` 失败时的明确错误反馈，并按 ISO-8601 带本地时区偏移存储核实时间戳。

### 240. `apps/web/src/components/ExportCompliancePrecheckPopover.tsx`
- **行数**: `275`
- **职责**: PDF/Markdown 导出前合规与质量预检浮层，汇总 NDA 客户敏感词脱敏规则增删、命中项警告、断链/异常链接扫描与一键忽略导出开关。
- **真实使用状态**: `ACTIVE`（被 `ResumePreview.tsx` 引用；`test_ref_count: 0`）。
- **目录与命名评判**: 应迁至 `domains/resume/export/ExportCompliancePrecheckPopover.tsx`。
- **逻辑 / 交互误关 Bug / 开源偏见（精确 1-based 行号）**:
  - `L93-97`（**点击浮层空白/复制文本即意外关闭 Bug**）: 根 `<div role="dialog">` 绑定了 `onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) onClose(); }}` 且根容器无 `tabIndex={-1}`。当用户在浮层内点击任何非聚焦纯文本元素（例如尝试选中复制 `L159` 的 NDA 命中句或 `L259` 的异常 URL `<span>`）时，`e.relatedTarget` 变为 `null`，浮层会瞬间自动关闭！同时组件未绑定 `Escape` 键关闭处理。
  - `L62`: 新建脱敏规则使用 ``id: `rule-${Date.now()}` ``，批量或程序化快速添加同毫秒规则时存在 ID 碰撞风险（应使用 `crypto.randomUUID()`）。
  - `L174`: 输入框占位符硬编码特定企业客户名 `"输入客户名，如 NXP / 恩智浦"`。
- **更优替代方案**: 用 `pointerdown` 外部点击监听 + `keydown` (`Escape`) 替代脆弱的 `onBlur` `relatedTarget` 判断，改用通用占位符（如 `"Acme Corp"`）与 `crypto.randomUUID()`。

### 241. `apps/web/src/components/FactEditor.tsx`
- **行数**: `1,992`
- **职责**: 简历结构化事实库（`FactBase`）核心可视化编辑器，涵盖个人信息与头像裁剪/粘贴、求职意向与期望薪资、工作/项目经历卡片、STAR 事实要点增删改排序、富文本高亮/动词增强、教育经历、技能标签以及与右侧预览画布的双向滚动/聚焦联动。
- **真实使用状态**: `ACTIVE`（被 `ResumeStudioPane.tsx`、`vite.config.ts` 手工分包等 6 处生产文件及 7 个测试文件引用）。
- **大文件拆分方案（>=600 行具象拆解，目标单文件 <=360 行）**:
  1. `domains/resume/fact-editor/FactEditor.tsx`（~340 行）：仅保留分节导航骨架、中/英/双语模式栏与顶层子面板装配（原 `L990-1120, L1740-1992` 外层结构）。
  2. `domains/resume/fact-editor/FactProfilePanel.tsx`（~290 行）：迁出个人资料表单、联系方式、社交链接及接入安全图片压缩的头像上传控件（原 `L895-922, L1450-1525, L1790-1945`）。
  3. `domains/resume/fact-editor/FactCareerGoalsCard.tsx`（~220 行）：迁出目标岗位、个人特质与多币种期望薪资编辑器（原 `L835-985`）。
  4. `domains/resume/fact-editor/FactExperienceCard.tsx`（~290 行）：迁出单段工作/项目经历头部元数据、技术栈标签与卡片折叠/排序控制（原 `L470-765`）。
  5. `domains/resume/fact-editor/FactClaimItem.tsx`（~350 行）：迁出单条 Claim 文本域、`ClaimKindSelector`、`ClaimOwnershipSelector`、指标徽章与审计问题跳转高亮（原 `L120-468, L766-833`）。
  6. `domains/resume/fact-editor/useEditorPreviewFollow.ts`（~260 行）：迁出左编右看双向锚点追踪、外部 `focusRequest` / `issueNavigationRequest` 滚动定位与脉冲动画清理（原 `L1045-1448`）。
  7. `domains/resume/fact-editor/fact-mutations.ts`（~240 行）：迁出 `FactBase` 不可变增删改移纯函数，脱离 React 闭包便于独立单测（原 `L1526-1738`）。
- **目录与命名评判**: 近 2,000 行的核心领域编辑器单文件平铺在 `src/components/`，职责严重过载，必须拆分为 `domains/resume/fact-editor/` 模块目录。
- **逻辑 / 数据篡改 / 内存与性能缺陷（精确 1-based 行号）**:
  - `L928-959`（**P1 用户币种静默篡改 Bug**）: 期望薪资输入框不仅默认回退 `20`–`28` 并写死静态单位 `K / CNY`（`L958`），更在修改 `minK`（`L935`）或 `maxK`（`L952`）的 `onChange` 中**硬编码写入 `currency: "CNY"`** 而非保留 `salaryRange?.currency ?? "CNY"`，导致导入或手写 JSON 中的 `"USD"` / `"EUR"` / `"GBP"` 薪资数据一旦调整数字即被静默篡改为人民币！
  - `L788-789, L1969`（**`React.memo` 缓存击穿**）: 将整张 `textStyles` 字典原样传给每一个 `FactExperienceCard`（`L1969`）；用户在任意单条要点中添加加粗或高亮色时，`textStyles` 根引用变化会导致页面内**所有**工作/项目经历卡片的 `memo` 全部失效重绘。
  - `L856-873, L885-900, L909-917`: 可编辑的 `targetRoles`、`traits`、`links` 动态输入框列表全部使用 `key={index}`，删除中间项时会导致受控输入焦点与 DOM 选区错位。
  - `L1050-1052`: 定义了 `isIssueField` 辅助函数却从未在 JSX 中接入高亮样式，仅用 `void isIssueField` 压制未读告警，审计问题字段级定位视觉反馈半途而废。
  - `L1457-1478, L1487-1512`（**未校验超大 Base64 注入 & 全局粘贴劫持**）: `readAvatar` 未调用 `lib/resume-image.ts` 的 `readResumeImage`（缺失魔数校验、像素上限校验与尺寸缩放），可将 10MB 原图直接编码进 `FactBase`；且 `L1487-1512` 在 `window` 上监听 `paste`，只要当前焦点落在整个左侧编辑器滚动容器 `scrollerRef` 内，任何剪贴板带图粘贴（如从聊天软件复制图文混合文本）都会调用 `e.preventDefault()` 并意外替换掉用户简历头像！
  - `L1836, L1911`: 硬编码创始人行业头衔占位符 `"e.g. Industrial Software Engineer · Industrial AI Practitioner"` 与中国手机号前缀 `"+86 138-0000-0000"`。
- **更优替代方案**: 保留并开放 `salaryRange.currency` 币种选择器（结合 `Intl.NumberFormat`）；将头像粘贴限制在头像控件显式聚焦或悬停区域内并强制经过 Canvas 缩略（如限制 `<=512×512` WebP/JPEG，`<=80KB`）；按 `exp.id` 预切片 `expTextStyles` 避免全表卡片重绘。

### 242. `apps/web/src/components/HighlightColorPicker.tsx`
- **行数**: `64`
- **职责**: 富文本局部文字色彩标记调色盘（提供 6 种柔和荧光色与清除色彩按钮）。
- **真实使用状态**: `ACTIVE`（被 `TextFormattingField.tsx` 引用；`test_ref_count: 0`）。
- **目录与命名评判**: 应归入 `domains/resume/fact-editor/HighlightColorPicker.tsx`。
- **逻辑 / UI 裁切缺陷（精确 1-based 行号）**:
  - `L43`: `<div role="dialog">` 作为绝对定位内联子元素直接渲染在工具条按钮内部，既未使用 Portal 脱离父级 `overflow: hidden` / 窄分栏容器，也无视口右边缘碰撞翻转与 `Escape` 关闭支持，在窄屏分栏下极易被编辑器侧边裁切。
- **更优替代方案**: 复用项目统一的 Portal 浮层定位钩子并补齐 `Escape` 键盘关闭支持。

### 243. `apps/web/src/components/LazyResumeImportModal.tsx`
- **行数**: `44`
- **职责**: `ResumeImportModal` 的 `React.lazy` 包装器，在重型 PDF/DOCX/裁剪代码块加载期间显示原生 `<dialog>` 加载占位框。
- **真实使用状态**: `ACTIVE`（被 `GlobalWorkspaceOverlays.tsx` 引用；`test_ref_count: 0`）。
- **目录与命名评判**: 应归入 `domains/resume/import/LazyResumeImportModal.tsx`。
- **逻辑 / DOM 异常隐患（精确 1-based 行号）**:
  - `L21-23`: `useEffect(() => { loadingDialog.current?.showModal(); }, [])` 未先判断 `if (loadingDialog.current && !loadingDialog.current.open)`；在 React `<StrictMode>` 双重挂载效应或状态重入下，对已处于 `open` 态的 `<dialog>` 再次调用 `showModal()` 会抛出 `DOMException: InvalidStateError`。
- **更优替代方案**: 调用前统一加上 `!dialog.open` 守护，并处理用户按 `Escape` 触发 `cancel` 事件时的取消导入回调。

### 244. `apps/web/src/components/ResumeDesignPanel.tsx`
- **行数**: `135`
- **职责**: 简历版式设计面板，整合 ATS 英文一键预设卡片、按来源分组的 119 套模板画廊筛选、`ResumeThemePanel` 主题选择及模块顺序拖拽/上下移与显隐开关。
- **真实使用状态**: `ACTIVE`（被 `ResumeStudioPane.tsx`、`workspace-preload.ts` 及 5 个测试文件引用）。
- **目录与命名评判**: 应迁至 `domains/resume/design/ResumeDesignPanel.tsx`。
- **逻辑 / 渲染性能与触控体验缺陷（精确 1-based 行号）**:
  - `L78, L92`: 每次渲染都在 `TEMPLATE_SOURCES.map` 内线性过滤 119 项 `RESUME_TEMPLATES.filter(...)`（`L78`），并在每个卡片内执行 `RESUME_TEMPLATES.findIndex(...)`（`L92`，$O(N^2)$ 查找），未用静态预分组字典或 `useMemo` 缓存。
  - `L105`: 模块排序仅绑定桌面 HTML5 `draggable` 事件，触屏/平板模式下无法拖拽（仅能依赖右侧上下按钮）。
- **更优替代方案**: 在 `template-catalog.ts` 预构建按 `source` 分组的静态只读索引表与序号映射，消除渲染期重复遍历。

### 245. `apps/web/src/components/ResumeImportModal.tsx`
- **行数**: `1,269`
- **职责**: 多格式简历导入工作流模态框，支持 PDF / DOCX / Markdown / 纯文本 / BetterMe JSON / 图片 OCR 与视觉大模型解析、多页渲染图区域手绘裁剪头像（`PageCropperModal`）、规则解析与 AI 解析诊断比对、字段级勾选采纳与核对 JSON 导出。
- **真实使用状态**: `ACTIVE`（被 `LazyResumeImportModal.tsx` 动态导入，被 2 个测试文件引用）。
- **大文件拆分方案（>=600 行具象拆解，目标单文件 <=340 行）**:
  1. `domains/resume/import/ResumeImportModal.tsx`（~320 行）：仅保留导入步骤状态机（上传 → 提取 → 解析比对 → 确认落库）与 `<dialog>` 容器（原 `L90-415` 核心编排）。
  2. `domains/resume/import/ImportDropzoneAndExtractView.tsx`（~300 行）：迁出文件拖拽上传区、多页缩略图预览与原始提取文本检视面板（原 `L416-715`）。
  3. `domains/resume/import/ImportParsedReviewPanel.tsx`（~310 行）：迁出 AI vs 规则解析诊断对比卡、模块勾选合并表单与核对 JSON 下载器（原 `L716-1002`）。
  4. `domains/resume/import/PageCropperModal.tsx`（~340 行）：独立迁出页面图像区域裁剪器组件并补齐 Pointer Events 支持（原 `L1004-1269`）。
- **目录与命名评判**: 1,269 行复合工作流与独立图像裁剪器挤在同一文件中，应拆入 `domains/resume/import/`。
- **逻辑 / 治理绕过 / 性能与交互缺陷（精确 1-based 行号）**:
  - `L256-267, L379`（**绕过 `agent-host` 治理 & 空 Key 误判**）: 在渲染进程直接发起 `parseResumeWithVisionAiWithDiagnostics` / `parseResumeWithTextAiWithDiagnostics` 外部模型请求，脱离后端 `Account Dispatch Budget` 与统一凭据代理；且 `L379` 写成 `const canUseAi = llmConfig.provider !== "gemini" || Boolean(llmConfig.apiKey.trim())`，导致选择 OpenAI/Anthropic/DeepSeek 且未填 Key 时按钮仍可点击并在请求时报错。
  - `L201-214`: `handleAvatarUpload` 未经 `readResumeImage` 校验文件魔数与像素尺寸，直接 `FileReader.readAsDataURL` 注入状态。
  - `L364-365, L374`: 下载核对 JSON 时在 `a.click()` 后同一微任务立即同步调用 `URL.revokeObjectURL(url)`（`L365`），在 Safari / WebKit 下会因异步下载尚未启动导致空文件或下载失败；且 `L374` 文件名后缀硬编码中文 `"-解析核对.json"`。
  - `L1034-1044, L1057-1082`（**裁剪拖拽主线程卡顿 & 触屏失效 & `Escape` 误关外层**）: `PageCropperModal` 在拖拽选框的每个 `mousemove` 像素变化时都触发 `cropBox` 状态更新，进而驱动 `L1034` 的 `useEffect` 同步新建 Canvas 并编码 DataURL 预览图（每秒数十次 Base64 编码）；`L1046-1092` 仅绑定 `mousedown`/`mousemove`（不支持 Pointer/Touch 事件）；且内部弹层未拦截 `Escape` 冒泡，按 `Escape` 本想退出头像裁剪却直接关闭了整个外层导入 `<dialog>`！
  - `L1234`: 中文文案明显笔误 `t("比例: 自由自由", "Ratio: free")`（重复了“自由”）。
- **更优替代方案**: AI 解析统一经由 `agent-host` 受控任务接口派发；`PageCropperModal` 拖拽过程仅更新 CSS 选框坐标，待 `pointerup` 时再执行一次 Canvas 裁剪编码，拦截内层 `Escape` 事件并延时 `setTimeout(() => URL.revokeObjectURL(url), 1000)`，修正 `"比例: 自由"` 文案。

### 246. `apps/web/src/components/ResumeLayoutQuickControls.tsx`
- **行数**: `532`
- **职责**: 预览工具栏弹出的版式微调快捷面板，提供紧凑/标准/舒展三档密度预设、页边距/正文字号/行高/段距/条目间距滑块以及「自动缩进至 N 页 / 一页纸」自适应拟合功能。
- **真实使用状态**: `PARTIAL_DEAD_EXPORT`（主组件 `ResumeLayoutQuickControls` 被 `ResumePreview.tsx` 与 `tests/resume-layout-quick-controls.test.tsx` `ACTIVE` 引用；但导出常量 `RESUME_DENSITY_PRESETS`（`L30`）全仓零外部导入，仅文件内部自用）。
- **目录与命名评判**: 应随 `resume-layout-quick-controls.css` 归入 `domains/resume/preview/`。
- **逻辑 / 连续全量重绘风暴缺陷（精确 1-based 行号）**:
  - `L184-216`（**P1 9 连发全局状态与 IndexedDB 写放大风暴**）: `fitToPages` 在 `for (let i = 0; i < candidates.length; i++)` 循环中，每尝试一档候选布局都直接调用 `applyLayout(candidate)` → `onViewChange(...)`，随后 `await nextFrame()` 等待整棵 `App` 组件树重渲染与 DOM 重排后再读取 `paperEl.getBoundingClientRect().height`。若遍历完全部 9 个候选档位，单次点击会连续触发 **9 次顶层 `App` 状态变更、9 次 `projectResume` 全量投影与高频 IndexedDB 草稿写入队列**，造成明显界面闪烁与历史脏草稿。
- **更优替代方案**: 在 `fitToPages` 执行期间直接临时覆写离屏克隆节点（或当前 `paperEl` 的内联 CSS 变量 `--resume-font-size` / `--resume-line-height` / `--resume-section-gap`）做同步/单帧二分高度探测，找到最优参数后**仅调用 1 次** `onViewChange` 提交最终结果；去掉 `RESUME_DENSITY_PRESETS` 的冗余 `export`。

### 247. `apps/web/src/components/ResumePreview.tsx`
- **行数**: `830`
- **职责**: 简历实时 A4 预览与导出中心，集成缩放与空格抓手平移、ATS 英文合规清单条、版式快捷控制、导出前合规预检、浏览器打印/桌面原生 PDF 导出/Markdown 下载、页数计算与虚线分页指示器以及编辑联动滚动高亮。
- **真实使用状态**: `ACTIVE`（被 `ResumeStudioPane.tsx`、`GlobalWorkspaceOverlays.tsx` 及 7 个测试文件引用）。
- **大文件拆分方案（>=600 行具象拆解，目标单文件 <=310 行）**:
  1. `domains/resume/preview/ResumePreview.tsx`（~290 行）：仅保留 A4 缩放画布容器、`ResizeObserver` 页数测量、分页参考线与 `<ResumeTemplate />` 宿主（原 `L115-160, L740-830` 核心画布）。
  2. `domains/resume/preview/ResumePreviewToolbar.tsx`（~260 行）：迁出顶部缩放组、联动开关、ATS 预设芯片、版式按钮与导出 `SplitButton` 菜单（原 `L585-738`）。
  3. `domains/resume/preview/usePreviewScrollFollow.ts`（~150 行）：迁出左编右看与右点左跳的锚点聚焦同步及偏好持久化（原 `L85-114, L360-475`）。
  4. `domains/resume/preview/useResumeExportActions.ts`（~150 行）：迁出桌面原生 PDF 导出、浏览器 `window.print` 注入、Markdown 下载与导出合规门控逻辑（原 `L476-584`）。
- **目录与命名评判**: 应迁至 `domains/resume/preview/ResumePreview.tsx`。
- **逻辑 / 多租户泄漏 / 分页失准 / Stale Memo 缺陷（精确 1-based 行号）**:
  - `L46, L88, L365`（**多租户存储隔离绕过**）: 直接读写裸 `window.localStorage` 的 `"betterme.preview.follow.v1"`，未走 `privateStorage`。
  - `L129-130, L792`（**A4 屏幕分页虚线与实际导出 PDF 页数偏差**）: 屏幕态 `.resume-document` 将上下边距作为容器首尾一次性 `padding`，组件用总高度直接除以固定 `A4_PAGE_HEIGHT_PX = 1122.5` 绘制分页线；但实际打印/导出 PDF 时（`resume-paper.css:220`），`@page { margin }` 会在**每一页**的上下两端扣除页边距，导致第 $k$ 页（$k \ge 2$）的真实内容容量比屏幕虚线少算 $(k-1) \times 2 \times \text{pageMargin}$，多页简历极易发生实际 PDF 比预览多出一截尾巴页的现象。
  - `L562-563`: 桌面 PDF 导出构造默认文件名 `${candidateName}-${resume.locale}.pdf` 时，未像 `resume-markdown-download.ts:8` 那样清洗 `resume.profile.displayName` 中的 `/ \ : * ? " < > |` 非法路径字符。
  - `L577-578`（**被 `eslint-disable` 掩盖的陈旧打印 CSS Bug**）: 显式添加 `// eslint-disable-next-line react-hooks/exhaustive-deps` 后，将 `printCss = useMemo(() => getResumePrintCss(resume), [resume.templateId, resume.themeId, resume.layout, resume.locale])` 的依赖锁死为 4 项，漏掉了 `getResumePrintCss`（`lib/resume-print.ts:5`）内部实际读取的 `resume.themeOverrides` 字段！当用户自定义了主色或字体覆盖而未改 `themeId` 时，打印注入的 CSS 仍为旧值。
- **更优替代方案**: 补全 `resume.themeOverrides` 到 `printCss` 依赖数组并删除 `eslint-disable`；将 `FOLLOW_PREFERENCE_KEY` 迁入 `privateStorage`；按 `@page` 每页净内容区高度（`1122.5 - 2 * pageMarginPx`）精确计算屏幕分页参考线位置，并统一复用文件名消毒工具函数。

### 248. `apps/web/src/components/ResumeProposalAdoption.tsx`
- **行数**: `99`
- **职责**: 职业能力任务工作流中的简历改写提案采纳对比卡，调用 `applyResumeProposal` 预览采纳前后的简历渲染差异并提供「采纳进当前简历」按钮。
- **真实使用状态**: `ACTIVE`（被 `CareerCapabilityTask.tsx` 引用；`test_ref_count: 0`）。
- **目录与命名评判**: 应归入 `domains/resume/proposals/ResumeProposalAdoption.tsx`。
- **逻辑 / 硬编码与冗余导入缺陷（精确 1-based 行号）**:
  - `L7`: `import "./resume-design.css"` 在本组件内并未使用其中类名，白白增加跨模块样式耦合。
  - `L16, L59-96`: 全组件 100% 硬编码纯中文文案（零 `t()` 国际化支持）。
  - `L96`: 预览对比强行硬编码 `templateId="zh-classic"` 且回退取 `document.resumeViews[0]!`，忽略用户当前激活的 `ResumeView` 模板、语言及 `isolatedFactBase`。
- **更优替代方案**: 读取当前激活 `ResumeView` 的 `templateId` / `locale` 与 `resolveResumeFactBase` 进行真实所见即所得对比，并接入双语 `t()`。

### 249. `apps/web/src/components/ResumeReplacementEditor.tsx`
- **行数**: `204`
- **职责**: 面向目标 JD 的单版本简历要点定制替换编辑器，在 `activeResume.isolatedFactBase` 上按岗位材料与用户补充生成并写回有证据支撑的替换措辞，支持回读审计与下载定制版 Markdown。
- **真实使用状态**: `ACTIVE`（被 `ResumeStudioPane.tsx`、`use-career-task-bridge.ts` 及 `tests/resume-replacement-readback.test.tsx` 引用）。
- **目录与命名评判**: 应归入 `domains/resume/replacement/ResumeReplacementEditor.tsx`。
- **逻辑 / 国际化与联动脆弱性（精确 1-based 行号）**:
  - `L125`: 错误兜底分支硬编码纯中文 `"无法核对这些材料。"`，未包裹 `t()`。
  - `L150-154`: 直接拼接自由对话消息发往 `defaultFreeChatTaskClient`，注意其产出的 `isolatedFactBase` 目前会被 `ResumeRefactorCanvas` 的 `compileAndVerifyRefactorPlan`（`resume-agent-context.ts:809-811`）在全局重构时无提示清空，两套改写机制缺少冲突保护提示。
- **更优替代方案**: 在全局重构执行前检测当前文档是否存在含 `isolatedFactBase` 的定制视图并提供「保留独立定制视图 / 同步合并」选项；补齐 `L125` 的英文翻译。

### 250. `apps/web/src/components/ResumeThemePanel.tsx`
- **行数**: `49`
- **职责**: 简历配色与字体主题切换面板（遍历 `RESUME_THEMES` 展示色卡与衬线/无衬线/等宽字样，并根据 `supportsResumeTheme` 禁用自带固定配色的外部移植模板）。
- **真实使用状态**: `ACTIVE`（被 `ResumeDesignPanel.tsx` 与 `tests/resume-theme-ui.test.tsx` 引用）。
- **目录与命名评判**: 小巧清晰，应随设计面板迁入 `domains/resume/design/ResumeThemePanel.tsx`。
- **细节瑕疵（精确 1-based 行号）**:
  - `L43`: 不兼容提示文案写死回退假设 `"当前模板自带固定视觉风格；切回经典单栏等核心模板即可启用墨绿主题"`（英文写死 `"Forest theme"`），与用户实际选中的目标主题名称脱节。
- **更优替代方案**: 动态带入当前所选或默认主题的本地化名称，避免固定写死 `"墨绿主题 / Forest"`。

### 251. `apps/web/src/components/ResumeTranslationDialog.tsx`
- **行数**: `287`
- **职责**: 简历事实库一键中文→英文 AI 翻译审阅模态框，支持分阶段进度插画展示、逐字段原文/现有译文/新译文三栏勾选比对与批量落库。
- **真实使用状态**: `ACTIVE`（被 `GlobalWorkspaceOverlays.tsx` 与 `tests/resume-translation-dialog.test.tsx` 引用）。
- **目录与命名评判**: 应迁至 `domains/resume/translation/ResumeTranslationDialog.tsx`。
- **逻辑 / 单向语言锁定与 `<dialog>` 隐患（精确 1-based 行号）**:
  - `L50`: `node?.showModal()` 未做 `if (node && !node.open)` 防重入检查。
  - `L79, L91, L94, L116, L138`: 异常与空状态提示语硬编码纯中文（如 `"当前简历没有可翻译的中文内容"`），未接入 `t()`。
  - `L60-145`: 架构上写死单向 `zh -> en` 翻译，不支持国际用户从英文或其他母语向目标求职语种双向互译。
- **更优替代方案**: 抽象为参数化 `{ sourceLocale, targetLocale }` 的通用多语种事实库互译工作流，并补齐 `!node.open` 守护与双语错误消息。

### 252. `apps/web/src/components/ResumeWritingCopilot.tsx`
- **行数**: `981`
- **职责**: 伴随式简历深挖与写作 Copilot 面板，基于当前聚焦经历/要点自动建立关联便签，引导用户补充真实业务细节（拒绝无根据编造指标），执行本地零 LLM 文本审校（`reviewResumeEdition`）并支持一键将核实后的表达写入 `FactBase`。
- **真实使用状态**: `ACTIVE`（被 `App.tsx`、`ResumeStudioPane.tsx`、`GlobalWorkspaceOverlays.tsx` 及 10 个测试文件引用）。
- **大文件拆分方案（>=600 行具象拆解，目标单文件 <=300 行）**:
  1. `domains/resume/copilot/ResumeWritingCopilot.tsx`（~270 行）：仅保留面板主视图框架、锚点连线几何挂载与空状态引导（原 `L720-980` 外层容器）。
  2. `domains/resume/copilot/useWritingCopilotController.ts`（~260 行）：迁出便签持久化读写、追问轮次状态机、补充事实提取与采纳写回逻辑（原 `L18-340, L540-718`）。
  3. `domains/resume/copilot/WritingNoteReviewCard.tsx`（~260 行）：迁出候选表达对照编辑器、真实材料追问输入框与审校提示条（原 `L430-538, L870-975` 内层表单）。
  4. `domains/resume/copilot/WritingToolbarAndSettings.tsx`（~190 行）：迁出顶部来源切换器、自动跟随开关与便签历史抽屉（原 `L342-429, L735-868`）。
- **目录与命名评判**: 近千行复合交互与持久化控制器混杂在顶层 `components/`，应迁至 `domains/resume/copilot/`。
- **逻辑 / 个人调试语料泄漏 / 国际化残缺 / 代码规范缺陷（精确 1-based 行号）**:
  - `L981`（**文件末尾反向遮蔽导入**）: 在文件最后一行（第 981 行）放置 `import { privateStorage as localStorage, privateStorageEvent } from "../lib/identity"`，利用 ES Module 声明提升在整个 980 行文件内静默重名遮蔽浏览器全局 `localStorage`，严重违反可读性与静态审计直觉。
  - `L27, L214`（**创始人个人聊天调试原句硬编码进源码**）: 两处 `filler` 过滤正则直接硬编码了开发者当时在对话框里随口敲下的调试问句 `那现在这里是闭环了吗.*`（`/^(没有|没问题|...|ok|okay|那现在这里是闭环了吗.*)$/i`），属于必须清理的个人开发痕迹。
  - `L261-265, L284, L352-360, L371, L394, L447-456, L469, L493, L509-511, L527-529, L628, L678, L740, L747-749, L759, L884-916, L923-926, L936-955`: 组件虽局部引入了 `locale`，但仍有 **40 余处**按钮、标签与 `aria-label` 硬编码为纯中文，英文界面下呈现严重中英混杂。
  - `L925-926, L945-947`: 使用静态全局 DOM `id="writing-proposal"` 与 `id="writing-answer"` 而非 `useId()`，若主栏与浮层同时挂载实例会产生重复 ID 破坏无障碍关联。
- **更优替代方案**: 将 `privateStorage` 显式原名导入置于文件顶部；删除个人调试问句正则并合并 `L27` 与 `L214` 两份重复的 `filler` 常量；改用 `useId()` 生成表单控件 ID 并补齐全部英文词条。

### 253. `apps/web/src/components/ResumeWritingExamples.tsx`
- **行数**: `20`
- **职责**: 为 `ResumeWritingCopilot` 提供 4 条来自高校就业指导中心的外部简历动词与量化表达参考链接。
- **真实使用状态**: `ACTIVE`（被 `ResumeWritingCopilot.tsx` 引用；`test_ref_count: 0`）。
- **目录与命名评判**: 纯静态常量数据文件却使用 `.tsx` 扩展名（内部无任何 JSX），应改为 `domains/resume/copilot/writing-examples.ts`。
- **逻辑 / 行业偏见与外链脆弱性（精确 1-based 行号）**:
  - `L7, L10`: 仅有的 4 条全局写作示例中，有 2 条在标题/摘要中硬编码了 `.NET` 与 `C#/.NET` 工程场景，暴露出强烈的单一技术栈定做痕迹；且 `L10` 硬编码带年月路径的外部高校 PDF 直链（`.../2026/07/...`），长期极易 404 断链。
- **更优替代方案**: 改为技术栈中立的跨行业 STAR 写作正面/反面内置速查卡，不再依赖易失效的外部高校 PDF 直链。

### 254. `apps/web/src/components/RichResumeText.tsx`
- **行数**: `18`
- **职责**: 将纯文本按 `TextStyleRange[]` 切片安全渲染为带加粗（`<strong>`）、斜体（`<em>`）与荧光背景色（`<mark>`）的 React 节点序列（零 `dangerouslySetInnerHTML`，天然防 XSS）。
- **真实使用状态**: `ACTIVE`（被 `ResumeTemplate.tsx` 与 `tests/highlight-color-ui.test.tsx` 引用）。
- **目录与命名评判**: 简洁安全，应归入 `domains/resume/rendering/RichResumeText.tsx`。
- **细节检视（精确 1-based 行号）**:
  - `L9`: 静态文本分段渲染使用 `key={index}`（因仅包含无状态纯文本 `span`/`strong`/`mark` 节点，运行期安全，改为 `${segment.start}-${segment.end}` 更具语义稳定性）。
- **更优替代方案**: 使用区间起止偏移 `${segment.start}-${segment.end}` 作为稳定 `key`。

### 255. `apps/web/src/components/SkillEvidenceAtlas.tsx`
- **行数**: `339`
- **职责**: 「技能 ↔ 经历事实证据」关联矩阵图谱弹窗，自动盘点 `FactBase.skills` 中哪些技能在工作/项目要点中有实证支撑、哪些属于“无经历佐证的孤立堆砌词”，支持搜索筛选、点击跳转对应经历卡片或补充证据。
- **真实使用状态**: `ACTIVE`（被 `GlobalWorkspaceOverlays.tsx` 动态加载；`test_ref_count: 0`）。
- **目录与命名评判**: 应随样式表迁入 `domains/resume/evidence-atlas/SkillEvidenceAtlas.tsx`（且命名易与地图域 `Atlas` 混淆，建议更名为 `SkillEvidenceMatrixModal.tsx`）。
- **逻辑 / 无障碍焦点陷阱缺失（精确 1-based 行号）**:
  - `L162-175`: 使用普通 `<div role="dialog" aria-modal="true">` 自绘模态遮罩，虽支持 `Escape` 关闭，但**既未实现 Tab / Shift+Tab 焦点陷阱（Focus Trap），也未在打开时移入焦点、关闭时归还触发按钮焦点**，键盘焦点可直接穿透到背景被遮挡的整个工作台。
- **更优替代方案**: 迁移至原生 HTML `<dialog>`（通过 `showModal()` 获得浏览器级顶层焦点锁定与 `inert` 背景隔离）或接入设计系统标准 `Modal` 原语。

### 256. `apps/web/src/components/TagListEditor.tsx`
- **行数**: `407`
- **职责**: 支持多巴胺彩色胶囊与素雅模式双风格的可编辑标签列表组件（用于技能栈、经历技术标签的增删、双击行内改名与退格删除）。
- **真实使用状态**: `PARTIAL_DEAD_EXPORT`（主组件 `TagListEditor` 被 `FactEditor.tsx` 与 `tests/tag-list-editor.test.tsx` `ACTIVE` 引用；但导出的 `DOPAMINE_PALETTES`（`L13`）与 `getDopaminePalette`（`L112`）在生产与测试代码中外部导入均为 `0`）。
- **目录与命名评判**: 通用标签输入控件，可下沉至 `design-system/TagListEditor.tsx` 或 `domains/resume/fact-editor/`。
- **逻辑 / 中文输入法（IME）误提交与竞态 Bug（精确 1-based 行号）**:
  - `L260, L346`（**CJK 输入法回车上屏误提交 Bug**）: 行内改名输入框（`L260`）与末尾新增标签输入框（`L346`）监听 `onKeyDown` 处理 `e.key === "Enter"` 时，**未检查 `if (e.nativeEvent.isComposing || e.keyCode === 229) return;`**！中文/日文用户使用拼音输入法按下回车确认英文词根或候选字上屏时，会直接截断半成品拼音并错误提交标签。
  - `L260-268, L346-354`: 按下 `Enter` 提交后若触发输入框卸载或失焦，`onKeyDown` 与随后的 `onBlur` 缺乏统一的提交锁，快速操作时存在重复触发变更的竞态。
  - `L226, L228, L229, L240, L335`: 使用了 Tailwind CSS 中根本不存在的非法原子类名 `py-0.8`（编译后完全无效，沦为空类名）。
  - `L249, L306`: 可增删改顺序的标签列表使用 `key={idx}`。
- **更优替代方案**: 为所有 `Enter` 快捷键统一加上 `!e.nativeEvent.isComposing` 守卫，将 `py-0.8` 修正为合法间距类（如 `py-1` 或 `py-[3px]`），并以标签内容或稳定项 ID 作为 `key`。

### 257. `apps/web/src/components/TextFormattingField.tsx`
- **行数**: `370`
- **职责**: 带富文本区间标注与内联写作辅助的多行文本域控件，支持选中文本弹出加粗/斜体/荧光色工具条、快捷动词增强替换及底部 STAR 空白填空脚手架插入。
- **真实使用状态**: `ACTIVE`（被 `FactEditor.tsx` 与 `tests/highlight-color-ui.test.tsx` 引用）。
- **目录与命名评判**: 应归入 `domains/resume/fact-editor/TextFormattingField.tsx`。
- **逻辑 / 渲染期副作用 / 懒加载 CSS 丢失缺陷（精确 1-based 行号）**:
  - `L178`（**React 渲染函数内同步 `setState`**）: 在组件函数体顶层直接执行 `if (colorSelection && colorSelection.text !== value) setColorSelection(null)`，触发 React 渲染中二次同步重跑，应通过派生有效选区 `const activeSelection = colorSelection?.text === value ? colorSelection : null` 零状态更新消除。
  - `L213, L350, L359`（**内联改写未同步重算 `TextStyleRange[]` 偏移**）: 执行内联快捷动词替换或插入底部脚手架时仅调用 `onChange(nextText)`，未通过 `onStylesChange` 平移后续已标注的高亮/加粗区间偏移（完全仰赖上层 `use-resume-document-controller.ts:204` 的 `rebaseViewTextStyles` 文本启发式猜测；一旦前缀替换改变了内部长度或组件独立复用，原有高亮区间即错位到错误字词上）。
  - `L310-357`（**跨组件样式定义在未加载的懒加载弹窗 CSS 中**）: 渲染 `.bm-inline-bubble`（`L310`）与 `.bm-scaffold-strip` / `.bm-scaffold-chip`（`L350`），但本文件未导入任何对应 CSS；这两个类的唯一定义竟位于懒加载弹窗 `skill-evidence-atlas.css:440-495`（构建后位于独立异步包 `SkillEvidenceAtlas-*.css`），导致用户未打开过技能证据弹窗前，编辑器选中文字工具泡完全丢失定位、圆角、阴影与按钮样式！
- **更优替代方案**: 将 `.bm-inline-bubble` 与 `.bm-scaffold-*` 样式抽回与 `TextFormattingField.tsx` 同目录的 `text-formatting-field.css` 并显式导入；用派生判断替代渲染期 `setColorSelection(null)`，并在已知替换起止下标 `[selStart, selEnd]` 处确定性平移 `ranges`。

### 258. `apps/web/src/components/VersionHistoryPanel.tsx`
- **行数**: `232`
- **职责**: 文档版本历史与时间点快照抽屉，支持创建命名检查点、浏览自动保存/导入/恢复记录、右侧实时预览选中历史版本、整份回滚及单字段精细恢复。
- **真实使用状态**: `ACTIVE`（被 `GlobalWorkspaceOverlays.tsx` 及 3 个版本历史测试文件引用）。
- **目录与命名评判**: 应归入 `domains/resume/history/VersionHistoryPanel.tsx`。
- **逻辑 / `isolatedFactBase` 预览失真 / 硬编码时区缺陷（精确 1-based 行号）**:
  - `L99-100`（**历史快照预览丢失定制版 `isolatedFactBase` & 视图回退缺失**）: `const view = selected.document.resumeViews.find((item) => item.id === selected.document.activeResumeId)` 未加 `?? selected.document.resumeViews[0]` 兜底；且 `L100` 直接调用 `projectResume(selected.document.factBase, view)` 而非 `projectResume(resolveResumeFactBase(selected.document.factBase, view), view)`，导致带有 `isolatedFactBase` 的历史岗位定制版简历在回滚前预览中展示的是未定制的基础事实库！
  - `L30-32, L119, L184`: `formatVersionTime`、默认检查点时间戳与面板说明文案全部硬编码锁死 `timeZone: "Asia/Shanghai"`（`"北京时间 · Asia/Shanghai（UTC+8）"`），全球其他时区用户看到的历史保存时间与系统本地时钟不符。
- **更优替代方案**: 调用 `resolveResumeFactBase` 并补充 `resumeViews[0]` 回退；默认使用运行环境本地时区（`Intl.DateTimeFormat(locale, ...)` 不强传 `"Asia/Shanghai"`），仅在确定性单测中支持可选 `timeZone` 参数注入。

### 259. `apps/web/src/components/claim-ownership-selector.css`
- **行数**: `575`
- **职责**: `ClaimOwnershipSelector` 触发徽章、Portal 弹出菜单、三档归属配色及暗色主题适配样式表。
- **真实使用状态**: `ACTIVE`（被 `ClaimOwnershipSelector.tsx:16` 唯一引用）。
- **目录与命名评判**: 应随组件迁入 `domains/resume/fact-editor/claim-ownership-selector.css`。
- **样式膨胀与令牌碎片化问题（精确 1-based 行号）**:
  - `L1-575`: 单个小型三选一下拉控件独占 575 行 CSS（比组件 TSX 本身还长 231 行），内部为亮/暗两套主题手写大量重复的硬编码十六进制渐变与阴影色板，未复用设计系统 `Popover` / `StatusPill` 语义表面令牌。
- **更优替代方案**: 用 CSS 自定义属性（`--ownership-accent`）合并 `owned` / `built` / `participated` 三组重复规则块，可将体积压缩至 `<=180` 行。

### 260. `apps/web/src/components/preview-pan.css`
- **行数**: `131`
- **职责**: 定义预览画布抓手拖拽光标样式（`L1-9`），以及一键翻译完成后的纸张淡入与字段高亮脉冲动画（`L11-131`）。
- **真实使用状态**: `ACTIVE`（被 `ResumePreview.tsx:26` 引用）。
- **目录与命名评判**: 职责名不副实——文件名为 `preview-pan.css`，但 93% 的篇幅（120 行）都是翻译揭示动效样式，应拆回各自的 `preview-canvas.css` 与 `translation-reveal.css`。
- **无障碍动效违例（精确 1-based 行号）**:
  - `L116, L120, L123`: 在 `@media (prefers-reduced-motion: reduce)` 媒体查询块内反而使用 `!important` 强制开启 `180ms` / `800ms` 关键帧动画与过渡，违背系统“减少动态效果”无障碍偏好的初衷（`reduce` 模式下应缩短为瞬时状态或静态高亮边框，更不应加 `!important` 锁死动画）。
- **更优替代方案**: 在 `prefers-reduced-motion: reduce` 下设置 `animation: none; transition: none;` 并直接呈现静态高亮态。

### 261. `apps/web/src/components/preview-toolbar.css`
- **行数**: `491`
- **职责**: `ResumePreview` 顶部悬浮/停靠工具栏、缩放按钮组、页数指示器及响应式断点布局样式。
- **真实使用状态**: `ACTIVE`（被 `App.tsx`、`ResumePreview.tsx` 及 5 个测试文件引用）。
- **目录与命名评判**: 应迁至 `domains/resume/preview/preview-toolbar.css`（无需在 `App.tsx` 顶层全局重复导入）。
- **死样式滞留与跨壳层魔数耦合（精确 1-based 行号）**:
  - `L27-33, L59, L95-190`（**死 CSS 遗留**）: `.preview-template-control select`、`.preview-export`、`.preview-export-split`、`.preview-export-menu` 等近百行旧版原生 `<select>` 与手写导出下拉菜单样式在 `ResumePreview.tsx` 迁移至设计系统 `<SplitButton>` 后已无任何 TSX 消费者，徒增样式表体积。
  - `L415-426`: 通过向上耦合祖先类名 `.os-desktop` 与 `.agent-layout` 硬编码 `padding-right: 124px` / `92px` 来躲避右上角窗口控制按钮，一旦外层桌面壳层调整顶栏宽度即发生错位重叠。
- **更优替代方案**: 删除 `L27-33, L59, L95-190` 已废弃选择器；由外层 Desktop Window Header 通过 CSS 变量 `--window-controls-safe-inset` 下发安全内边距，解除子组件对 `.os-desktop` 的反向耦合。

### 262. `apps/web/src/components/resume-design.css`
- **行数**: `640`
- **职责**: 跨组件大杂烩样式表，混杂了 `FactEditor` 分节卡片与表单样式、`ResumeDesignPanel` 模板筛选与模块排序样式、`AtsEnglishChecklist` 顶部检查条样式、滑块控件以及左右联动绿色高亮框样式。
- **真实使用状态**: `ACTIVE`（被 `App.tsx`、`ResumePreview.tsx`、`ResumeProposalAdoption.tsx`、`FactEditor.tsx`、`DesktopShell.tsx`、`workspace-preload.ts` 6 处生产文件引用）。
- **大文件拆分方案（>=600 行具象拆解，目标单文件 <=260 行）**:
  1. `domains/resume/fact-editor/fact-editor.css`（~240 行）：迁出事实库编辑器表单、经历卡片头与折叠区样式（原 `L1-245`）。
  2. `domains/resume/design/resume-design-panel.css`（~250 行）：迁出设计面板密度控件、模块拖拽行与滑块样式（原 `L246-399, L448-575`）。
  3. `domains/resume/ats/ats-english-checklist.css`（~65 行）：迁出 `.bm-ats-check-*` 专属样式并由 `AtsEnglishChecklist.tsx` 就近导入（原 `L401-446`）。
  4. `domains/resume/preview/preview-follow-highlight.css`（~85 行）：迁出编辑联动锚点高亮与脉冲焦点环样式（原 `L576-640`）。
- **目录与命名评判**: 命名误导且耦合度极高（连 `DesktopShell.tsx` 与 `App.tsx` 都被迫全局导入 `resume-design.css`），必须按组件归属拆解。
- **样式冲突与跨浏览器不一致缺陷（精确 1-based 行号）**:
  - `L302-332`: `.resume-design-panel .template-source-filters button` 与 `template-gallery.css:27-32` 重复定义同一组筛选胶囊的激活态背景与边框，依赖文件导入先后顺序决定胜负。
  - `L535-550`: 自定义 `input[type="range"]` 滑块在 `::-webkit-slider-thumb` 定义为 `16px × 16px`，而在 `::-moz-range-thumb` 却写为 `12px × 12px`，Chrome/Safari 与 Firefox 触控热区和视觉比例不一致。
  - `L598-605`: 连续堆砌 8 处 `!important`（如 `outline: 2.5px solid #10b981 !important`、`z-index: 5 !important`）强行压制模板内部样式。
- **更优替代方案**: 按上述 4 个独立文件就近按需导入，统一 WebKit/Firefox 滑块尺寸为 `16px`，并用独立浮层 Overlay 框绘制联动高亮以消除对模板 DOM 的 `!important` 侵入。

### 263. `apps/web/src/components/resume-job-discovery-dialog.css`
- **行数**: `206`
- **职责**: 简历驱动岗位发现对话框、`JobSearchConversation` 与 `BackgroundJobWatch` 共用的检索条件胶囊、进度横幅及岗位卡片列表样式。
- **真实使用状态**: `ACTIVE`（被 `JobSearchConversation.tsx`、`ResumeJobDiscoveryDialog.tsx`、`BackgroundJobWatch.tsx` 3 个组件共用）。
- **目录与命名评判**: 被 3 个机会检索组件共享却以单个弹窗命名且平铺在 `components/`，应迁至 `domains/opportunities/discovery/job-discovery-shared.css`。
- **GPU 合成层滥用与定位陷阱（精确 1-based 行号）**:
  - `L55-58`: 在滚动主体容器上同时声明 `isolation: isolate; transform: translate3d(0, 0, 0); backface-visibility: hidden; will-change: scroll-position;`。强制 `translate3d` 不仅使容器内任何 `position: fixed` 子弹层退化为相对于该滚动框裁切，且常驻 `will-change: scroll-position` 在长列表下持续占用额外 GPU 光栅化纹理内存。
- **更优替代方案**: 移除无必要的 `transform: translate3d(0,0,0)` 与常驻 `will-change: scroll-position`，保持标准文档流合成与子浮层视口定位能力。

### 264. `apps/web/src/components/resume-job-recommendations.css`
- **行数**: `65`
- **职责**: 简历侧栏匹配岗位推荐卡片流（`.rjr-*`）紧凑双栏/单栏自适应（`@container`）样式。
- **真实使用状态**: `ACTIVE`（被 `ResumeJobRecommendations.tsx:9` 直接导入；注：分片索引 `prod_refs` 因前缀子串匹配同时列出了同名 `.ts` 文件引用，实际 CSS 消费者为 `ResumeJobRecommendations.tsx`）。
- **目录与命名评判**: 使用 `@container` 响应式设计合理，应随组件迁入 `domains/opportunities/recommendations/`。
- **可读性与无障碍字号缺陷（精确 1-based 行号）**:
  - `L9-12, L23, L28-45`: 摘要、公司名、匹配理由与页脚大量硬编码 `font-size: 10px` 甚至 `9px`，低于桌面高分屏与 Windows 非 Retina 显示器下的最小可读性下限（建议正文辅助信息不低于 `11px`–`12px`）。
- **更优替代方案**: 接入设计系统最小字阶令牌 `--text-xs`（`11px`/`12px`），避免小于 `11px` 的微缩文字。

### 265. `apps/web/src/components/resume-layout-quick-controls.css`
- **行数**: `490`
- **职责**: `ResumeLayoutQuickControls` 弹出面板的密度档位分段器、参数微调滑块行、自动缩页操作栏与窄屏底部抽屉适配样式。
- **真实使用状态**: `ACTIVE`（被 `ResumeLayoutQuickControls.tsx:28` 唯一引用）。
- **目录与命名评判**: 应随组件迁至 `domains/resume/preview/resume-layout-quick-controls.css`。
- **内联定位与媒体查询 `!important` 对抗（精确 1-based 行号）**:
  - `L455-460`: 为在移动端覆盖 `ResumeLayoutQuickControls.tsx:383-388` 写入 DOM 的内联 `style={{ top, left }}`，在窄屏媒体查询中被迫用 `left: 12px !important; right: 12px !important; top: auto !important; bottom: 16px !important` 强行推翻 JS 坐标。
- **更优替代方案**: 将 JS 计算坐标通过 CSS 变量（`style={{ "--popover-top": ..., "--popover-left": ... }}`）传入桌面规则，移动端媒体查询即可自然接管定位，实现零 `!important`。

### 266. `apps/web/src/components/resume-paper.css`
- **行数**: `241`
- **职责**: 核心自研 6 套简历模板（`zh-classic`、`zh-modern`、`en-ats` 等）的 A4 纸张版心、排版变量映射、列表孤行控制（`break-inside: avoid`）与 `@media print` 打印重置规则。
- **真实使用状态**: `ACTIVE`（被 `App.tsx`、`CareerLayoutPanel.tsx`、`career-final-export.tsx`、`evals/resume-quality/*` 及 5 个测试文件引用）。
- **目录与命名评判**: 核心排版基础样式，应归入 `domains/resume/rendering/resume-paper.css`。
- **屏幕预览与打印分页模型不一致（精确 1-based 行号）**:
  - `L218-221`: 注释虽明确指出打印时清零 `.resume-sheet.resume-document` 的 `padding: 0 !important` 以免与 `@page { margin }` 重复叠加边距，但这直接导致**屏幕连续流（只在整张长纸首尾加一次 `padding`）**与**打印分页流（每张 A4 纸上下各扣一次 `@page` 边距）**的纵向累计高度公式不等价，触发 `ResumePreview.tsx:129, 792` 在第 2+ 页的分页线失准。
- **更优替代方案**: 在屏幕预览的多页指示器计算中显式扣除每道跨页缝的 `2 × --resume-page-margin`，或在屏幕态采用按页分块（Paged.js / CSS 模拟页间距槽）渲染，使屏幕分页位置与 Chromium PDF 打印引擎 1:1 对齐。

### 267. `apps/web/src/components/resume-replacement.css`
- **行数**: `25`
- **职责**: `ResumeReplacementEditor` 定制替换编辑器的主操作按钮与前后对比栏左边框样式。
- **真实使用状态**: `ACTIVE`（被 `ResumeReplacementEditor.tsx:20` 引用）。
- **目录与命名评判**: 极简文件，应随组件迁入 `domains/resume/replacement/`。
- **主题硬编码缺陷（精确 1-based 行号）**:
  - `L14, L22`: 硬编码森林绿十六进制色 `#305942` 与 `#558768`，未跟随工作区强调色变量 `--ui-accent` 或暗色模式对比度补偿。
- **更优替代方案**: 改用设计系统 `<Button variant="primary">` 与 `var(--ui-accent)` 令牌，甚至可直接内聚消除此 25 行独立 CSS 文件。

### 268. `apps/web/src/components/resume-theme-compatibility.ts`
- **行数**: `15`
- **职责**: 判断给定 `ResumeTemplateId` 是否支持切换 BetterMe 主题色板（`supportsResumeTheme`）及推导推荐默认主题 ID（`recommendedThemeForTemplate`）。
- **真实使用状态**: `ACTIVE`（被 `ResumeThemePanel.tsx` 与 `ResumeTemplate.tsx` 引用；`test_ref_count: 0`）。
- **目录与命名评判**: 纯领域元数据规则函数放在 `components/` 下不当，应并入模板注册表 `domains/resume/templates/template-catalog.ts`。
- **脆弱子串正则猜测缺陷（精确 1-based 行号）**:
  - `L10-14`: `recommendedThemeForTemplate` 用 `/engineering|harvard|sb2nov|ink|mono|academic/.test(templateId)` 对模板 ID 做模糊英文单词子串匹配来猜测默认主题，新增模板一旦命名偶然包含 `ink`（如 `pink-creative` 或 `linkedin-modern`）就会被误归入极简黑白墨水主题！
- **更优替代方案**: 在 `ResumeTemplateDefinition` 元数据契约上直接声明显式类型化字段 `supportsTheme: boolean` 与 `defaultThemeId: ResumeThemeId`，彻底消灭基于 ID 字符串正则的脆弱推断。

### 269. `apps/web/src/components/resume-themes.css`
- **行数**: `99`
- **职责**: 定义导出简历纸张的各套配色/字体主题 CSS 变量集（`L1-70`），同时混入了工作台侧边栏 `ResumeThemePanel` 选择器按钮 UI 样式（`L71-99`）。
- **真实使用状态**: `ACTIVE`（被 `App.tsx` 与 `services/career-final-export.tsx` 引用）。
- **目录与命名评判**: 将「导出 PDF 需要注入的纸张主题变量」与「编辑器 UI 面板按钮样式」揉在同一文件，导致 `career-final-export.tsx` 导出纯净简历时被迫附带无关的工作台 UI 规则。
- **字体栈缺陷（精确 1-based 行号）**:
  - `L88`: `.theme-sample-mono` 声明 `font-family: Consolas, "Microsoft YaHei", monospace;`——在 macOS / Linux（无 Windows 专有 `Consolas`）上会命中第 2 顺位非等宽中文字体 `"Microsoft YaHei"` 或回退失真，导致等宽主题字样示例变成比例字体。
- **更优替代方案**: 拆分为纯纸张契约 `resume-paper-themes.css` 与面板 UI `resume-theme-panel.css`；等宽字体栈修正为 `ui-monospace, "SFMono-Regular", Menlo, Monaco, Consolas, monospace`。

### 270. `apps/web/src/components/resume-translation-dialog.css`
- **行数**: `777`
- **职责**: `ResumeTranslationDialog` 模态框完整样式表，包含顶栏、四阶段 SVG/CSS 拟物状态插画动效、原文/旧译/新译对照网格、胶囊徽章与响应式折叠规则。
- **真实使用状态**: `ACTIVE`（被 `ResumeTranslationDialog.tsx:22` 唯一引用）。
- **大文件拆分方案（>=600 行具象拆解，目标单文件 <=280 行）**:
  1. `domains/resume/translation/translation-dialog-shell.css`（~260 行）：保留 `<dialog>` 容器、头部、底部操作栏及与设计系统对齐的按钮/状态令牌（原 `L1-265`）。
  2. `domains/resume/translation/translation-stage-illo.css`（~230 行）：独立迁出扫描/翻译中/核对完成阶段装饰插画与微动效关键帧（原 `L266-510`）。
  3. `domains/resume/translation/translation-review-list.css`（~280 行）：迁出字段分组卡片、`.rt-pair` 对比网格与移动端单列断点规则（原 `L511-777`）。
- **目录与命名评判**: 样式文件（777 行）体积达到对应 TSX 组件（287 行）的 **2.7 倍**，大量重复造轮子手写按钮与徽章样式，应拆入 `domains/resume/translation/` 并复用设计系统原语。
- **CSS Grid / Subgrid 移动端破相隐患（精确 1-based 行号）**:
  - `L543-556, L721`: 桌面端 `.rt-pair` 采用双列并配合子项 `grid-row: span 2` / `subgrid` 对齐左右段落标题与正文；但 `L721` 移动端媒体查询将 `.rt-pair` 改为单列 `grid-template-columns: minmax(0, 1fr)` 时，未重置子项的 `grid-row: span 2` 跨行轨道声明，在窄屏下会导致隐式网格行高拉扯与卡片间距错乱。
- **更优替代方案**: 在 `@media (max-width: ...)` 单列模式下显式重置子卡片 `grid-row: auto`，并用设计系统 `Button` 与 `StatusPill` 削减约 200 行重复控件 CSS。

### 271. `apps/web/src/components/resume-writing-copilot.css`
- **行数**: `143`
- **职责**: 伴随式写作 Copilot 面板、修订前后 Diff 块（`<del>`/`<ins>`）、状态徽章及内嵌 `ProjectUnderstandingPanel` 覆盖样式。
- **真实使用状态**: `ACTIVE`（被 `ResumeWritingCopilot.tsx`、`ResumeStudioPane.tsx` 及 2 个测试文件引用）。
- **目录与命名评判**: 应迁至 `domains/resume/copilot/resume-writing-copilot.css`。
- **暗色模式可读性故障与跨组件侵入（精确 1-based 行号）**:
  - `L99, L103-104, L107, L115-120`（**暗色主题对比度破相**）: 状态徽章与提示框背景使用了半透明 `color-mix(in srgb, #10b981 15%, var(--color-panel))`，但文字颜色却硬编码为仅适配白底的深墨绿 `#065f46`、深酒红 `#9f1239` 与深靛蓝 `#4338ca`！在暗色主题深灰底板（`--color-panel` 为深色）上呈现「深底深字」，对比度严重不足几乎不可读。
  - `L14-42`: 通过后代选择器 `.writing-agent-scroll .understanding-panel` 强行覆写另一独立组件 `ProjectUnderstandingPanel` 的内部 `max-height`、`overflow` 与边框结构。
- **更优替代方案**: 为状态文字改用主题自适应语义色令牌（或 `[data-theme="dark"]` 下切换亮色字阶 `#6ee7b7` / `#fda4af` / `#a5b4fc`），并通过 `ProjectUnderstandingPanel` 的显式 `variant="embedded"` 属性替代跨组件 CSS 覆写。

### 272. `apps/web/src/components/skill-evidence-atlas.css`
- **行数**: `508`
- **职责**: `SkillEvidenceAtlas` 模态框双栏技能树与证据矩阵样式（`L1-439`），外加被错误塞入尾部的 `TextFormattingField` 内联选中浮泡与脚手架样式（`L440-508`）。
- **真实使用状态**: `ACTIVE`（**仅**被懒加载组件 `SkillEvidenceAtlas.tsx:16` 导入）。
- **目录与命名评判**: 严重跨组件错位放置！P3-2 迭代开发时图省事将编辑器通用内联写作气泡样式追加到了这个懒加载弹窗 CSS 末尾。
- **懒加载导致的生产级样式丢失 Bug（精确 1-based 行号）**:
  - `L440-495`（**P1 跨 chunk 样式黑洞**）: `.bm-inline-bubble`（`L441-478`）与 `.bm-scaffold-chip` / `.bm-scaffold-strip`（`L480-495`）全仓仅在 `TextFormattingField.tsx:310-357` 中消费，而 `TextFormattingField` 属于主编辑区 `FactEditor` chunk，`skill-evidence-atlas.css` 则随 `SkillEvidenceAtlas` 被 Vite 打入独立的异步懒加载 CSS chunk（已核实构建产物 `SkillEvidenceAtlas-DLH_tyEf.css`）。用户在正常编辑简历但未点开过「技能证据图谱」弹窗时，`.bm-inline-bubble` 完全无样式；此外 `L452` 隐式依赖 `design-system/primitives.css` 中的全局关键帧 `bm-pop-in`。
- **更优替代方案**: 立即将 `L440-508` 剥离迁入 `TextFormattingField` 专属同级样式文件 `text-formatting-field.css`，使懒加载弹窗 CSS 仅服务于弹窗自身。

### 273. `apps/web/src/components/template-catalog.ts`
- **行数**: `70`
- **职责**: 汇总 BetterMe 核心模板与 8 个社区/开源移植模板子目录（BetterMe 自研、RenderCV、JSON Resume、NewFuture、Community 含 best-resume-ever / Deedy / billryan / RickOsborne 等共 119 套模板元数据），提供 `RESUME_TEMPLATES`、`TEMPLATE_SOURCES` 与 `getResumeTemplate(id)` 查询入口。
- **真实使用状态**: `ACTIVE`（被 `ResumeDesignPanel.tsx`、`ResumePreview.tsx`、`ResumeTemplate.tsx`、`ResumeTemplatePicker.tsx`、`TemplateThumbnail.tsx` 等 7 处生产模块与 3 个测试文件引用）。
- **目录与命名评判**: 应迁至 `domains/resume/templates/template-catalog.ts`。
- **静态全量导入与非空断言风险（精确 1-based 行号）**:
  - `L2-9`: 顶层静态导入全部 8 个子目录的 119 套完整元数据对象数组，且缺少 `columnCount` / `supportsTheme` / `defaultThemeId` 等结构化版式元数据（迫使 `ats-diagnostics.ts:772` 与 `resume-theme-compatibility.ts:10` 在外围手写 ID 字符串黑名单猜测模板特性）。
  - `L64`: `return RESUME_TEMPLATES.find((template) => template.id === id)!` 使用 `!` 非空断言而无默认模板回退（`?? RESUME_TEMPLATES[0]!`）；一旦旧存档或插件传入已下线/拼写偏差的 `templateId`，运行时直接返回 `undefined` 引发下游读取 `.name` 崩溃。
- **更优替代方案**: 为 `getResumeTemplate` 增加安全回退 `?? RESUME_TEMPLATES[0]!`，并在模板定义契约中补齐 `layoutColumns: 1 | 2` 与 `supportsTheme: boolean` 权威字段。

### 274. `apps/web/src/components/template-gallery.css`
- **行数**: `238`
- **职责**: 模板选择器画廊网格、A4 微缩预览舞台卡片、悬浮放大遮罩及来源过滤胶囊样式。
- **真实使用状态**: `ACTIVE`（被 `App.tsx`、`ResumeDesignPanel.tsx`、`ResumeTemplatePicker.tsx` 引用）。
- **目录与命名评判**: 应迁至 `domains/resume/templates/template-gallery.css`（无需在 `App.tsx` 根级全量导入）。
- **重复选择器冲突（精确 1-based 行号）**:
  - `L27-32, L205`: `.template-source-filters button[aria-pressed="true"]` 及暗色 `.template-card-stage` 与 `resume-design.css:302-332` 存在重复与属性覆盖冲突，两套样式表共同挂载时产生隐式层叠顺序依赖。
- **更优替代方案**: 将所有模板画廊与来源筛选器样式唯一收口到 `template-gallery.css`，从 `resume-design.css` 中彻底删除重复规则。

### 275. `apps/web/src/components/usePreviewPan.ts`
- **行数**: `84`
- **职责**: 为 `ResumePreview` 画布提供「按住空格键 + 鼠标拖拽」的 Figma/Photoshop 式平移浏览交互 Hook。
- **真实使用状态**: `ACTIVE`（被 `ResumePreview.tsx` 引用；`test_ref_count: 0`）。
- **目录与命名评判**: Hook 文件混放在 `components/` 下，应迁至 `domains/resume/preview/usePreviewPan.ts`。
- **全局空格键误拦截 Bug（精确 1-based 行号）**:
  - `L30-32`: 在全局 `window` `keydown` 监听中通过 `(canvas.contains(document.activeElement) || canvas.matches(":hover"))` 判断是否调用 `event.preventDefault()` 接管 `Space` 键。当用户鼠标指针恰好停留在右侧预览画布上方（`canvas.matches(":hover")` 为真），但刚关闭某个弹窗导致焦点回落到 `document.body` 或点击了非输入框按钮（想按空格触发页面操作/关闭提示）时，空格键会被预览画布全局吞掉；在部分触控笔/混合触屏浏览器中 `:hover` 伪类甚至会在移开后粘滞。
- **更优替代方案**: 仅当预览容器自身或其内部获得焦点（`canvas.contains(document.activeElement)`）或指针显式移入（通过受控 `pointerenter`/`pointerleave` 布尔引用且排除 `activeElement` 为外部交互控件 `BUTTON`/`A`/`SUMMARY`/`[role="menuitem"]`）时才接管 `Space`。

### 276. `apps/web/src/components/agent-workspace/ResumeRefactorCanvas.tsx`
- **行数**: `492`
- **职责**: Agent 协作工作区中的「整份简历重构方案画布」，展示模块级诊断评分、逐条要点重构前后 Diff 勾选、字数预算自动裁剪开关、实时编译验证结果及一键写入正式简历或复制 Markdown 方案。
- **真实使用状态**: `PARTIAL_DEAD_EXPORT`（主组件 `ResumeRefactorCanvas` 被 `AgentCompanion.tsx` 与 `AgentReplyActionsCard.tsx` `ACTIVE` 引用；但导出函数 `formatRefactorPlanMarkdown`（`L167`）无任何外部模块或单测导入，且 `test_ref_count: 0`）。
- **目录与命名评判**: 放在 `components/agent-workspace/` 位置尚可，可进一步按领域插件化归入 `domains/resume/agent-canvases/`。
- **逻辑 / 破坏定制视图数据与纯中文硬编码缺陷（精确 1-based 行号）**:
  - `L222`（**联动触发定制版 `isolatedFactBase` 全量丢失**）: 调用 `compileAndVerifyRefactorPlan(doc, plan, selectedIds, ...)`，该函数在 `lib/resume-agent-context.ts:809-811` 会将当前文档**所有** `resumeViews` 的 `isolatedFactBase` 强制清空为 `undefined`，且画布 UI 没有任何“此操作将覆盖您已单独定制的岗位简历视图”二次确认或警告！
  - `L167-194`: `formatRefactorPlanMarkdown` 导出的 Markdown 标题与段落标签全部写死中文（`"# 简历重构执行方案"`、`"- 定位重塑："` 等），未读取当前 UI 或简历 `locale`。
- **更优替代方案**: 当 `doc.resumeViews.some(v => Boolean(v.isolatedFactBase))` 为真时在画布顶部显著提示并提供“仅更新共享基础事实并保留定制版 / 新建重构视图”安全策略；支持按 `locale` 输出中/英文重构方案 Markdown。

### 277. `apps/web/src/components/resume/AtsEnglishChecklist.tsx`
- **行数**: `65`
- **职责**: 在英文简历预览画布顶部展示可折叠的 ATS 关键规范检查条（单栏结构、无第一人称、强动作动词开头、量化比例、联系方式完整度等通过/未通过徽章）。
- **真实使用状态**: `ACTIVE`（被 `ResumePreview.tsx` 引用；`test_ref_count: 0`）。
- **目录与命名评判**: 位于 `components/resume/` 职责单一干净，但全仓仅把 3 个文件放进了 `components/resume/`，其余 40+ 个简历组件仍散落在外层 `components/`，迁移未完成。
- **样式耦合瑕疵（精确 1-based 行号）**:
  - `L1-65`: 组件所使用的 `.bm-ats-check-*` 样式未就近放在同目录，而是寄生在巨石文件 `components/resume-design.css:401-446` 中。
- **更优替代方案**: 将 `resume-design.css:401-446` 抽至同级 `AtsEnglishChecklist.css` 并由本组件直接导入，补齐组件单测。

### 278. `apps/web/src/components/resume/ResumeStudioHeader.tsx`
- **行数**: `451`
- **职责**: 简历工作台顶栏组件，承载多简历版本（`ResumeView`）下拉切换、新建/复制/删除版本、当前版本行内重命名、ATS 英文预设快捷开关、JSON 备份导入导出、版本历史入口与辅助工具菜单。
- **真实使用状态**: `ACTIVE`（被 `ResumeStudioPane.tsx` 与 `tests/ats-english-preset.test.tsx` 引用）。
- **目录与命名评判**: 位于 `components/resume/` 合理，应统一收口至 `domains/resume/studio/ResumeStudioHeader.tsx`。
- **逻辑 / 魔术字符串重命名陷阱与菜单无障碍缺陷（精确 1-based 行号）**:
  - `L210, L387-388`（**`"Default"` 魔术名状态翻转陷阱**）: 当 `activeResume.name === "Default"` 时，输入框受控 `value` 被动态映射展示为本地化文本 `t("我的简历", "My resume")`（`L387`）。一旦用户在输入框中按一次退格键想微调名称，受控输入传入 `onRename` 的字符串瞬间从底层 `"Default"` 突变为展示态截断后的 `"我的简"`（或 `"My resum"`）；反之，若英文用户真的想把某份简历命名为 `"Default"`，保存后切回中文界面又会被强行显示成 `"我的简历"`！
  - `L183, L187`: 菜单打开后用 `menuRef.current?.querySelector<HTMLButtonElement>("button")?.focus()` 盲抓首个 `<button>`，若首个按钮处于 `disabled` 态则焦点落空。
  - `L307-339, L375-445`: 下拉容器声明了 `role="menu"` 与子项 `role="menuitem"`，但未实现 WAI-ARIA Menu 规范要求的 `ArrowDown` / `ArrowUp` / `Home` / `End` 方向键焦点游走。
- **更优替代方案**: 在创建默认视图时直接按初始 locale 写入真实名称（或用独立的布尔标志 `isDefaultUnnamed?: boolean` 区分，首次编辑即清除标志），不再劫持字面量 `"Default"`；为 `role="menu"` 补齐方向键焦点导航与 `:not(:disabled)` 首项聚焦。

### 279. `apps/web/src/components/resume/ResumeThemeStyles.tsx`
- **行数**: `16`
- **职责**: 无 DOM 输出的纯样式挂载组件（`return null`），一次性静态导入 12 个开源移植模板家族的 CSS 文件（`rendercv-themes.css`、`jsonresume-themes.css`、`best-resume-themes.css`、`lppl-community-themes.css`、`cc-community-themes.css`、`rickosborne-theme.css` 等）。
- **真实使用状态**: `ACTIVE`（被 `ResumeStudioPane.tsx:39` 动态 `lazy` 导入并在 `L671` 挂载）。
- **目录与命名评判**: 临时打包聚合垫片。
- **打包分片与全局选择器污染隐患（精确 1-based 行号）**:
  - `L1-15`: 只要用户进入简历工作台（哪怕全程只用内置的 `zh-classic` 或 `en-ats` 模板），该组件也会把 **12 套外部第三方模板家族的全量 CSS** 一股脑捆绑进同一个 chunk 下载并注入全局 `<head>`，既增加解析开销，又扩大跨模板类名冲突风险。
- **更优替代方案**: 按当前激活的 `template.source`（如 `"rendercv"`、`"newfuture"`、`"jsonresume"`、`"community"`）在模板适配器级按需动态 `import()` 对应家族的那 1 份 CSS，将非激活家族的 11 份样式表彻底移出常规会话加载路径。

---

## Batch 6 阶段总结：简历与机会领域服务层（lib/* + services/*）

### 1. 核心数据丢失与状态同步隐患（`isolatedFactBase` 静默抹除、跨文档 Undo 污染与不完整引用稳定器）
- **P0 定制版简历数据静默丢失（`resume-agent-context.ts:809-811`）**：项目支持在单个 `ResumeView` 上维护面向特定 JD 的 `isolatedFactBase`（由 `applyResumeProposal` `L579-582` 或 `ResumeReplacementEditor` 写入）。然而 `compileAndVerifyRefactorPlan` 在编译应用重构计划时，对**全部** `currentDoc.resumeViews` 执行 `v.isolatedFactBase ? { ...v, isolatedFactBase: undefined, updatedAt: now } : ...`，一刀切清空用户所有历史定制版本的独立事实措辞，造成不可逆的局部定制数据丢失。
- **跨文档 Undo 栈串号、备份恢复误标与未清理定时器（`use-resume-document-controller.ts:54-68, 143-152, 361-385, 433-512`）**：
  1. **跨文档 Undo 污染**：当用户执行新简历导入替换（`handleImportResumeSuccess` `L361-385`）、JSON 文件全量加载（`handleFileSelected` `L433-494`）或重置示例数据（`resetDemo` `L496-512`）替换整个 `BetterMeDocument` 时，均未清空 `docUndo` 回滚快照，若在 10 秒窗口内点击撤销会将旧文档快照强行覆盖到新 `documentId` 会话上；且 `L143, L148-152` 的 `undoTimerRef` 在组件卸载时无 `clearTimeout` 清理，更严峻的是该 **603 行核心控制器拥有 `0` 个直接单元测试**。
  2. **备份恢复快照类型误标（`L472`）**：`handleFileSelected` 解析完整 BetterMe 备份 JSON（`parseDocumentJson`）恢复文档时，向版本历史写入的来源标签硬编码为 `"import"` 而非契约定义的 `"restore"`，污染版本审计轨迹。
  3. **视图引用稳定器字段遗漏（`L45-68`）**：`stabilizeSyncedResumeViews` 声称仅在字段未变时复用旧 `ResumeView` 引用，但相等性判断只比对了 `id`、`name`、`templateId`、`locale`、`updatedAt`、`isolatedFactBase` 与 `textStyles` 7 个属性，漏掉了 `layout`、`themeId`、`themeOverrides`、`sectionOrder`、`sectionVisibility`、`profileVisibility`、`resumePreset`、`targetJdId`、`careerTaskReceipt` 等核心视图字段（但凡某处更新这些字段而未同步递增毫秒级 `updatedAt`，新变更就会被旧引用静默吞掉）。

### 2. 分层架构倒置（`lib -> components` 反向依赖）、硬编码后门 Token 与跨租户缓存串号
- **`lib/*` 底层服务反向导入 `components/*` UI 内部模块**：`resume-job-connection.ts:1-2`、`resume-job-recommendations.ts:3`、`resume-job-source.ts:3-4` 与 `resume-replacement-materials.ts:2` 均从 `../components/atlas/*` 或 `../components/JdMatchDrawer` 反向导入连接会话、中国省市表、快照传输与类型契约，导致通用领域服务层无法脱离 UI 组件层独立运行或抽包。
- **硬编码静态 Bearer Token 回退（`services/job-search-preview.ts:14`）**：`Authorization` 请求头写成 `"Bearer " + (readRuntimeConnection()?.agentToken || "better-me-agent-token")`，当运行时连接未就绪时不阻断请求，反而回退发送硬编码明文共享口令 `"better-me-agent-token"`。
- **跨租户 `localStorage` 与模块级 `Map` 内存泄漏/串号（`ats-english-preset.ts:17-41, 56-83`、`resume-job-source.ts:12, 40-42, 79-82`）**：
  1. `ats-english-preset.ts` 用裸 `window.localStorage`（`"betterme.ats-en-preset-restore.v1"`）存储切入 ATS 英文预设前的原版排版快照，且模块顶层 `memorySnapshots = new Map()`（`L56`）永不淘汰、切换用户账号或多标签页修改时不失效——事实上该还原快照理应直接作为 `ResumeView` 文档 Schema 内的可同步字段随 IndexedDB/SQLite 持久化，而非藏在单浏览器旁路缓存中（换设备或导出备份后即无法还原原排版）。
  2. `resume-job-source.ts:12, 40` 的模块级 `recentCandidates` 缓存键 `JSON.stringify([endpoint, token, terms, area])` 未纳入当前 `ownerId` 与身份租约代数（`authority.generation`），同实例共享 token 场景下存在跨租户候选池复用隐患。

### 3. 个人化规则渗透领域引擎（`.NET / C#` 特权分流、创始人简历正则与全中文异常契约）
- **`.NET / C#` 专属硬编码特权逻辑（`resume-discovery-criteria.ts:45-50`、`proactive-resume-intake.ts:50-63, 347`）**：`primaryResumeSkills`（`resume-discovery-criteria.ts:48-49`）在提取简历核心检索技能时写死：`const dotnetSkill = /^(?:c#|csharp|\.net(?: core| framework)?|dotnet)$/i`，**唯有当第一项技能是 C#/.NET 时才保留前 2 项技能用于岗位检索，其他任何语言/职业（Java、Python、Rust、前端、产品、设计）一律被强行截断为只取第 1 项技能**！
- **创始人个人原版简历词条硬编码进通用诊断引擎（`resume-agent-context.ts:158-215`）**：`buildCareerDiagnosticSnapshot` 直接针对开发者本人早期英文/中文简历原句写死正则：匹配 `Position:\s*C#` 并提示 `"易被当作单一语言上位机工具人，建议升级为 Full-Stack Software Engineer (.NET / React / Vue)"`（`L158-159`）、匹配语法病句 `'3 year work experience'`（`L161-163`）、匹配第 3 页仅剩教育背景 `page 3`（`L172-175`）、对 `plc|siemens s7|modbus|wpf|上位机` 打上“强工控/现场交付”负面标签（`L193-201`）以及匹配拼写错误 `'Vocation Education'`（`L208-213`）；下游 `proactive-resume-intake.ts:197-200, 237` 又用中文正则 `/超短期经历/`、`/大专学历/` 二次解析这些中文自然语言诊断字符串，形成脆弱的散文耦合链。
- **底层服务层普遍抛出纯中文 `Error` 并挂载整棵 DOM 子树观察器**：`resume-copilot.ts`、`resume-image.ts`、`resume-import-json.ts`、`resume-job-connection.ts`、`resume-translation.ts`、`resume-views.ts`、`job-search-preview.ts` 全部抛出纯中文硬编码 `Error` 消息（无错误码、无 locale 参数）；`resume-writing-observer.ts:257-262` 在 `.agent-layout`（甚至回退 `document.body`）上挂载 `{ childList: true, attributes: true, subtree: true }` 全子树 `MutationObserver`，导致整个桌面 OS 任意角落的每次 hover 类名或气泡变动都唤醒写作几何重测回调。

---

## Batch 6 逐文件台账（Files 280–300 · 21 files, 4,895 lines）

### 280. `apps/web/src/lib/ats-diagnostics.ts`
- **行数**: `984`
- **职责**: 纯前端 ATS 简历解析与评分引擎，提供五维评分（版式结构、联系方式、动作动词与人称、量化结果、JD 关键词覆盖度）、中英双语改进建议、英文 ATS 实时检查清单（`evaluateEnglishAtsChecklist`）及内置演示样本。
- **真实使用状态**: `PARTIAL_DEAD_EXPORT`（`diagnoseAtsResume`、`evaluateEnglishAtsChecklist` 与示例常量被 `AtsDiagnosticTool.tsx`、`ResumePreview.tsx`、`AtsEnglishChecklist.tsx` 及 `tests/ats-diagnostics.test.ts` `ACTIVE` 引用；但导出函数 `isMultiColumnTemplate`（`L796`）外部生产与测试导入均为 `0`）。
- **大文件拆分方案（>=600 行具象拆解，目标单文件 <=360 行）**:
  1. `domains/resume/ats/ats-contracts.ts`（~95 行）：迁出诊断报告、评分维度与英文清单接口类型定义（原 `L1-95`）。
  2. `domains/resume/ats/ats-lexicons.ts`（~160 行）：迁出中英文强动作动词词表、技术关键词词典、章节别名与预编译正则缓存表（原 `L96-180, L770-805`）。
  3. `domains/resume/ats/ats-keyword-matcher.ts`（~140 行）：迁出 JD 关键词分词提取、特殊符号（`C#`、`C++`、`.NET`、`Node.js`）词边界预编译匹配器（原 `L181-310`）。
  4. `domains/resume/ats/ats-diagnostic-engine.ts`（~360 行）：保留五维打分与改进建议组装主流程 `diagnoseAtsResume`（原 `L311-769`）。
  5. `domains/resume/ats/ats-english-checklist.ts`（~130 行）：迁出面向结构化 `ProjectedResume` 的 `evaluateEnglishAtsChecklist`（原 `L806-910`）。
  6. `domains/resume/ats/ats-demo-samples.ts`（~80 行）：迁出中/英文演示简历与 JD 样本文本常量（原 `L911-984`）。
- **目录与命名评判**: 散落在含 140+ 文件的扁平 `src/lib/` 下，应迁入 `domains/resume/ats/`。
- **逻辑 / 正则大小写缺陷 / 高频重编译性能瓶颈（精确 1-based 行号）**:
  - `L140, L463`（**英文第一人称检测大小写漏检与姓名缩写误报 Bug**）: `const FIRST_PERSON_EN_RE = /\b(?:I|me|my|mine|myself)\b/g` **未加 `i` 忽略大小写标志**！导致句首最常见的首字母大写 `"My team..."`、`"Me and..."`、`"Mine..."`、`"Myself"` 全部漏检；同时大写单字母 `\bI\b` 会把英文姓名中间名缩写（如 `"John I. Smith"`）或罗马数字项目分期（`"Phase I"`、`"Tier I"`）全部误判为第一人称代词扣分！
  - `L183-191, L208-210, L630-631`（**每次击键上百次动态 `new RegExp` 重编译**）: `containsKeyword` 在每次调用时动态转义并实例化 `new RegExp(...)`；单次 `diagnoseAtsResume` 先遍历内置百余项技术词库提取 `jdKeywords`（`L209`），随后在 `L630`（`filter(kw => containsKeyword(...))`）和 `L631`（`filter(kw => !containsKeyword(...))`）对同一批 `jdKeywords` **重复扫描两遍**（本可用单次分区循环减半），配合 `AtsDiagnosticTool.tsx:33` 无防抖按键执行，产生大量短命 RegExp 垃圾回收。
  - `L772-803`: 硬编码维护 `MULTI_COLUMN_TEMPLATE_IDS` 集合与前缀猜测逻辑，一旦 `template-catalog.ts` 新增双栏模板极易漏同步。
- **更优替代方案**: 将第一人称正则拆分为句中大小写不敏感 `\b(?:me|my|mine|myself)\b/gi` 与排除罗马数字/点号缩写的代词 `I` 匹配（`/(?<!Phase\s|Part\s|Tier\s|Level\s)\bI\b(?!\.)/g`）；在模块初始化时为静态词表预编译 `Map<string, RegExp>` 并用一次遍历同时产出 `[matchedKeywords, missingKeywords]`；从 `template-catalog.ts` 直接读取 `template.layoutColumns > 1`。

### 281. `apps/web/src/lib/ats-english-preset.ts`
- **行数**: `156`
- **职责**: 实现「一键切换 ATS 英文单栏规范预设」及「一键还原先前模板/主题/模块显隐与版式参数」的状态转换器与快照存储接口。
- **真实使用状态**: `PARTIAL_DEAD_EXPORT`（`isAtsEnglishPresetActive`、`toggleAtsEnglishPreset` 等被 `ResumeDesignPanel.tsx`、`ResumePreview.tsx`、`ResumeStudioHeader.tsx` 及测试引用；但 `defaultAtsEnglishPresetStore`（`L58`）外部零导入，`createMemoryPresetStore`（`L43`）、`activateAtsEnglishPreset`（`L105`）、`deactivateAtsEnglishPreset`（`L130`）仅被测试导入，生产外部导入为 `0`）。
- **目录与命名评判**: 应迁至 `domains/resume/ats/ats-english-preset.ts`。
- **多租户隔离泄漏与旁路状态设计缺陷（精确 1-based 行号）**:
  - `L17-41`（**跨租户 `localStorage` 泄漏**）: 直接调用全局 `window.localStorage.getItem/setItem("betterme.ats-en-preset-restore.v1")` 而非 `privateStorage`。
  - `L56-83`（**模块级内存 `Map` 永不失效**）: `memorySnapshots = new Map<string, AtsEnglishPresetSnapshot>()` 一旦命中即跳过存储重读（`L60`），无容量上限、无账号切换清理、无跨标签页 `storage` 同步。
  - `L85-156`（**状态持久化分层错位**）: 将 `ResumeView` 的排版还原快照保存在浏览器侧旁路缓存而非 `ResumeView.previousPresetSnapshot` 文档字段中，导致用户导出 JSON 备份、跨设备同步或回滚版本历史后，原本开启了 ATS 预设的视图彻底丧失“一键还原原版设计”的能力。
- **更优替代方案**: 将 `presetRestoreSnapshot?: AtsEnglishPresetSnapshot` 正式纳入 `@better-me/core` 的 `ResumeView` Schema，使预设切换成为 100% 纯函数变换并天然随文档备份、多租户 IndexedDB 与版本历史同步，彻底删除 `localStorage` 与 `memorySnapshots`。

### 282. `apps/web/src/lib/preview-follow.ts`
- **行数**: `75`
- **职责**: 定义左编右看（编辑器聚焦 → 预览画布自动平滑定位）锚点查找 `findPreviewAnchorElement` 与目标滚动偏移计算 `getPreviewScrollTop`。
- **真实使用状态**: `ACTIVE`（被 `App.tsx`、`ResumePreview.tsx`、`FactEditor.tsx`、`use-resume-document-controller.ts` 等 7 处生产文件及 5 个测试文件高频引用）。
- **目录与命名评判**: 应归入 `domains/resume/preview/preview-follow.ts`。
- **细节与微优化空间（精确 1-based 行号）**:
  - `L38-45`: 每次滚动/聚焦查询都构造临时展开数组 `[target.anchor, ...(target.fallbackAnchors ?? [])]` 与 `[...root.querySelectorAll(...)]`；且依赖 `CSS.escape`（在部分非浏览器纯 Node 单测环境下若未 polyfill `globalThis.CSS.escape` 需走回退分支）。
  - `L57-69`: `getPreviewScrollTop` 假设外层滚动容器 `canvas` 本身未施加 CSS `zoom`（当前 `ResumePreview.tsx:783` 将 `zoom` 挂在内层 `.resume-preview-scale` 上因此坐标自洽，但函数契约注释未注明此关键前置不变量）。
- **更优替代方案**: 直接迭代 `NodeListOf<HTMLElement>` 避免高频滚动帧分配中间数组，并在 JSDoc 注明 `canvas` 不可设置 CSS `zoom` 的几何契约。

### 283. `apps/web/src/lib/proactive-resume-intake.ts`
- **行数**: `477`
- **职责**: 简历导入后的主动诊断与破冰追问编排器，根据 `buildCareerDiagnosticSnapshot` 识别候选人履历亮点、时间线断档/超短期经历与转型诉求，生成最多 3 个结构化单选/多选定位校准卡片并编译用户答复回执。
- **真实使用状态**: `ACTIVE`（被 `AgentCompanion.tsx`、`ProactiveImportIntakeCard.tsx`、`resume-agent-context.ts` 及 2 个测试文件引用）。
- **目录与命名评判**: 应归入 `domains/resume/intake/proactive-resume-intake.ts`。
- **个人技术栈偏见与自然语言正则强耦合缺陷（精确 1-based 行号）**:
  - `L50-63, L347`: `MODERN_STACK_PATTERNS` 首要罗列 `.NET 8/9`、`ABP vNext`、`Avalonia` 等特定生态词，且 `L347` 转型方向默认首选项写死 `"纯企业级 Web 全栈（.NET / React / Vue）"` / `"Enterprise full-stack (.NET / React / Vue)"`，对非 .NET 开发者（如 Java/Go 后端、移动端、数据科学、非技术岗位）弹出莫名其妙的 `.NET` 全栈选项！
  - `L197-200, L237`（**脆弱散文正则反解析**）: 上游 `buildCareerDiagnosticSnapshot` 本已掌握结构化的经历月份与学历字段，本模块却对上游拼出的中文展示句子做二次正则匹配 `/超短期经历/.test(s)` 与 `/大专学历/.test(s)`（`L237` 还带 `!` 非空断言），上游但凡微调措辞或切换英文即静默断链。
  - `L374-376`: 薪资预期破冰选项硬编码中国一二线月薪档位（`"底线 15–18K"`、`"底线 25K+"`），无币种、年薪/月薪制与地区自适应。
- **更优替代方案**: 让上游诊断快照输出类型化的机器可读信号枚举（如 `{ code: "SHORT_STINT", months: 2, orgId }`），彻底废除对中文诊断散文的正则二次解析；转型方向选项从候选人真实 `FactBase.skills` 与 `targetRoles` 动态生成，去除 `.NET` 硬编码。

### 284. `apps/web/src/lib/resume-agent-context.ts`
- **行数**: `932`
- **职责**: 简历与 Agent 运行时之间的核心桥接与编译器，负责生成简历写作上下文快照、基于 CAS 原文比对安全应用改写提案（`applyResumeProposal`）、构建职业诊断画像（`buildCareerDiagnosticSnapshot`）、文档快速完整性校验以及编译执行整份重构计划（`compileAndVerifyRefactorPlan`）。
- **真实使用状态**: `PARTIAL_DEAD_EXPORT`（被 `App.tsx`、`AgentWorkspace.tsx`、`ResumeWritingCopilot.tsx` 等 **15 个生产文件**与 **12 个测试文件**重度依赖；但导出函数 `auditResumeProposal`（`L54`）外部导入为 `0`，仅文件内部 `L574` 调用）。
- **大文件拆分方案（>=600 行具象拆解，目标单文件 <=240 行）**:
  1. `domains/resume/agent/resume-proposal-cas.ts`（~230 行）：迁出 `auditResumeProposal`、目标引用解析与基于 CAS 乐观锁的 `applyResumeProposal`（原 `L1-130, L490-625`）。
  2. `domains/resume/agent/career-diagnostic-snapshot.ts`（~210 行）：迁出技术栈/时间线/学历结构化诊断构建器并移除个人硬编码语料（原 `L131-355`）。
  3. `domains/resume/agent/document-fast-validator.ts`（~130 行）：迁出文档完整性、必填项与空要点快速校验器（原 `L356-489`）。
  4. `domains/resume/agent/resume-writing-projection.ts`（~150 行）：迁出供 LLM 消费的精简简历上下文序列化投影（原 `L626-710`）。
  5. `domains/resume/agent/refactor-plan-compiler.ts`（~230 行）：迁出 `compileAndVerifyRefactorPlan`、字数预算裁剪与伴随防卫笔记合并逻辑（原 `L711-932`）。
- **目录与命名评判**: 932 行混合了 5 个正交子职责（CAS 写回、履历体检、表单校验、上下文序列化、重构计划编译），必须拆入 `domains/resume/agent/`。
- **P0 数据丢失 Bug / 创始人简历硬编码 / 指标清理与计数逻辑缺陷（精确 1-based 行号）**:
  - `L809-811`（**P0 定制简历视图 `isolatedFactBase` 全量静默抹除 Bug**）: `compileAndVerifyRefactorPlan` 在生成 `nextViews` 时对文档内所有视图无条件执行 `v.isolatedFactBase ? { ...v, isolatedFactBase: undefined, updatedAt: now } : { ...v, updatedAt: now }`，导致用户此前针对不同目标公司精修保存的独立 `isolatedFactBase` 定制版本在一次重构计划应用后全部灰飞烟灭！
  - `L158-163, L172-175, L193-201, L208-213`（**P0 开源阻断：创始人个人简历特征硬编码进核心引擎**）:
    - `L158-159`: 专门匹配 `Position:\s*C#` 并输出 `"目标职位头衔过窄 (如 Position: C#)，易被当作单一语言上位机工具人，建议升级为 Full-Stack Software Engineer (.NET / React / Vue)"`。
    - `L161-163`: 专门匹配创始人英文简历里的语法错误字面量 `'3 year work experience'`。
    - `L172-175`: 专门匹配 `'page 3'` 空白/仅教育尾页特征。
    - `L193-201`: 将 `plc|siemens s7|modbus|wpf|驻场|现场运维|现场调试|上位机` 硬编码定性为负面“强工控/现场交付信号词”（若开源用户正是资深工业自动化/嵌入式/WPF 桌面工程师，该硬编码偏见会直接误导 Agent 贬低并淡化其核心专业竞争力！）。
    - `L208-213`: 专门匹配创始人英文简历拼写错误字面量 `'Vocation Education'` 与大专学历过滤提示。
  - `L768-769`（**陈旧 `claim.metric` 清理失效 Bug**）: 重构要点文本后通过 `!/\d/.test(mod.proposedZh)` 判断新文本是否不再包含数字指标以清空旧 `claim.metric`；一旦新文本虽删去了业务量化指标但含有技术版本号数字（如 `"基于 Vue3 与 HTTP/2 重构网关"`），`/\d/` 仍为 `true`，导致已失效的旧数字徽章（如原先的 `"耗时降低 40%"`）幽灵般残留在 `claim.metric` 上！
  - `L784-785`: 合并面试防卫笔记时，无论 `exists` 是更新已有笔记还是新增笔记，都无条件执行 `companionNotesAdded += 1`，导致回执统计的“新增笔记数”虚高。
- **更优替代方案**: 对含 `isolatedFactBase` 的视图采取保留或按 targetRef 增量合并策略（绝不盲置 `undefined`）；彻底清除所有针对创始人个人简历拼写与工控转全栈经历的硬编码正则，改为与求职者自身 `targetRoles` 对齐的领域中立差距分析；当 `mod` 未显式提供新 `metric` 且原 `claim.metric.value` 不再出现于新文本时即清除 `claim.metric`；仅在 `!exists` 时递增 `companionNotesAdded`。

### 285. `apps/web/src/lib/resume-copilot.ts`
- **行数**: `311`
- **职责**: 伴随式简历写作核心领域逻辑，负责从文档投影抽取可编辑写作源列表 `writingSources`、格式化中英来源标签、构造严格防幻觉写作追问载荷以及调用统一受控任务通道生成修订建议 `generateWritingReply`。
- **真实使用状态**: `ACTIVE`（被 `App.tsx`、`ResumeWritingCopilot.tsx`、`ProjectUnderstandingPanel.tsx`、`CareerInventory.tsx` 等 **14 个生产文件**与 **16 个测试文件**引用）。
- **目录与命名评判**: 应迁至 `domains/resume/copilot/resume-copilot.ts`。
- **逻辑 / 中文字符串往返转译与纯中文异常缺陷（精确 1-based 行号）**:
  - `L52, L54, L170-177`: `writingSources` 在构造数据层对象时将 `label` 硬编码拼成中文 `"个人简介"` 与 `` `${exp.organization} · 要点 ${index + 1}` ``，随后为了支持英文 UI 又不得不在 `L170-177` 的 `formatWritingSourceLabel` 中用正则把 `"个人简介"` 和 `" · 要点 (\d+)$"` 反向替换回 `"Headline"` 与 `"Claim $1"`（若某公司名称本身末尾恰好含 `"· 要点 1"` 或后续改文案即脆弱易碎）。
  - `L295, L297, L309`: `WritingReplyError` 与截断 `Error` 硬编码纯中文错误文案，英文界面下直接向用户弹出中文报错。
- **更优替代方案**: 在 `WritingSource` 上存储结构化元数据 `{ kind: "headline" } | { kind: "claim", organization: string, claimIndex: number }`，在展示层按 `locale` 直接格式化，消除中文字符串拼装再正则拆解的反模式；为 `WritingReplyError` 引入结构化 `code` 以支持双语渲染。

### 286. `apps/web/src/lib/resume-discovery-criteria.ts`
- **行数**: `51`
- **职责**: 从用户 `FactBase` 推导岗位发现与地图检索的预填条件（目标角色词、核心技能词与期望城市）。
- **真实使用状态**: `ACTIVE`（被 `App.tsx`、`AtlasWorkspace.tsx`、`ResumeJobDiscoveryDialog.tsx`、`BackgroundJobWatch.tsx`、`AtlasResumeDiscovery.tsx` 及 `tests/resume-prefill.test.ts` 引用）。
- **目录与命名评判**: 属于简历到机会检索的跨领域映射适配器，应归入 `domains/opportunities/discovery/resume-discovery-criteria.ts`。
- **严重 `.NET` 生态特权偏见与海外地址丢弃 Bug（精确 1-based 行号）**:
  - `L45-50`（**P1 `.NET / C#` 硬编码特权分流 Bug**）: `primaryResumeSkills` 明确写死 `const dotnetSkill = /^(?:c#|csharp|\.net(?: core| framework)?|dotnet)$/i`——如果用户的第 1 个技能匹配 C#/.NET，则返回多个核心技能参与搜索；**否则直接 `return [first]` 丢弃第 2 个及后续所有核心技能**（例如填写 `["TypeScript", "React"]` 或 `["Python", "PyTorch"]` 的用户会被强行砍掉 `"React"` / `"PyTorch"`，仅用单语言裸搜）！
  - `L26`（**非中国城市直接置空丢弃**）: `location: prefill.chinaSelection.provinceCode ? prefill.locationName : undefined`——只要简历填写的居住/意向城市不在中国省级行政区划表内（如 `"Singapore"`、`"Tokyo"`、`"San Francisco"`、`"Remote"`），导出的检索地点直接被抹成 `undefined`！
- **更优替代方案**: 删除 `dotnetSkill` 特殊分支，对所有技术栈/行业一视同仁提取前 $K$（如 $K=2$ 或 $3$）项高权重非空技能；当 `chinaSelection.provinceCode` 为空但原始 `factBase.profile.location` 非空时保留原始全球地点文本。

### 287. `apps/web/src/lib/resume-editorial-review.ts`
- **行数**: `108`
- **职责**: 零 LLM 开销的本地确定性简历文本审校器（`reviewResumeEdition`），检测空泛自我评价套话、主语冗余、缺少结果闭环的职责流水账及中英文标点/空格混排瑕疵。
- **真实使用状态**: `ACTIVE`（被 `App.tsx`、`ResumeWritingCopilot.tsx`、`ResumeStudioPane.tsx` 及 3 个测试文件引用）。
- **目录与命名评判**: 设计克制高效，应归入 `domains/resume/copilot/resume-editorial-review.ts`。
- **英文缩写断句边界瑕疵（精确 1-based 行号）**:
  - `L26`: `splitStatements` 使用正则 `/[\n。；;！？!?]+|(?<=\.)\s+/u` 切分独立陈述句；在英文简历中遇到带句点加空格的常见专有名词或学位头衔缩写（如 `"U.S. market"`、`"B.S. in Computer Science"`、`"Inc. engineering team"`、`"e.g. Redis"`）时，`(?<=\.)\s+` 会将其从缩写句点处错误腰斩成两半残句，引发假阳性语句过短或结构告警。
- **更优替代方案**: 在英文句点切分前排除常见单字母连续缩写与固定缩写词（或改用浏览器原生零依赖 `new Intl.Segmenter(locale, { granularity: "sentence" })` 获得标准 Unicode UAX #29 句子边界切分）。

### 288. `apps/web/src/lib/resume-image.ts`
- **行数**: `66`
- **职责**: 简历图片安全校验与裁剪辅助模块，通过文件头魔数字节（Magic Bytes）精确识别 JPEG/PNG/WebP MIME、限制最大像素面积（`<= 50MP` 防图像解码炸弹）、校验 DataURL 合法性并提供 Canvas 区域裁剪 `cropImageRegion`。
- **真实使用状态**: `PARTIAL_DEAD_EXPORT`（`isValidResumeImageDataUrl` 与 `cropImageRegion` 被 `ResumeImportModal.tsx` 引用，`readResumeImage` 被 `file-parsers.ts` 引用；`resumeImageMime`（`L1`）仅被单测导入；**尤为关键的是 `FactEditor.tsx:1457` 与 `ResumeImportModal.tsx:201` 的头像上传入口均未调用本文件的 `readResumeImage` 安全守卫**）。
- **目录与命名评判**: 安全意识良好的基础模块，应归入 `domains/resume/media/resume-image.ts` 并强制收口所有头像写入路径。
- **国际化与输出尺寸控制缺失（精确 1-based 行号）**:
  - `L10, L15, L45, L52, L56, L61`: 所有校验失败均直接抛出纯中文 `Error`（无英文消息或错误码）。
  - `L42-65`: `readResumeImage` 虽拦截了 `>50MP` 的极端畸形图片，但对通过校验的 `12MP`–`48MP` 手机高清照片仍原封不动调用 `reader.readAsDataURL(file)` 返回原始数 MB 的大体积 Base64 字符串，未在客户端缩放到简历头像实际所需分辨率（如长边 `<= 640px`）。
- **更优替代方案**: 在 `readResumeImage` 中增加可选 `{ maxDimensionPx = 640, quality = 0.86 }` Canvas 等比降采样重编码，并强制 `FactEditor` 与 `ResumeImportModal` 统一接入此唯一入口。

### 289. `apps/web/src/lib/resume-import-json.ts`
- **行数**: `34`
- **职责**: 校验并解析「简历导入核对 JSON」单文件（支持纯 `FactBase` 或带 `{ factBase, rawText, ocrText, warnings }` 包装格式）。
- **真实使用状态**: `ACTIVE`（被 `ResumeImportModal.tsx` 与 `tests/resume-import-json.test.tsx` 引用）。
- **目录与命名评判**: 应归入 `domains/resume/import/resume-import-json.ts`。
- **细节瑕疵（精确 1-based 行号）**:
  - `L9, L15, L19, L31`: 校验异常与警告消息全部硬编码中文。
  - `L24-30`: 直接就地修改 `validation.data.importSource`（虽 `validation.data` 为当次解析新对象，保持纯不可变构造更一致）。
- **更优替代方案**: 返回结构化校验错误码供 UI 层双语展示，并用展开运算构造不可变返回对象。

### 290. `apps/web/src/lib/resume-job-connection.ts`
- **行数**: `16`
- **职责**: 解析简历域访问本地岗位索引服务的连接凭据，若当前无活跃 Atlas 会话且未被开发态显式抑制则自动请求本地开发岗位索引连接。
- **真实使用状态**: `ACTIVE`（被 `JobSearchConversation.tsx`、`ResumeJobDiscoveryDialog.tsx`、`BackgroundJobWatch.tsx`、`resume-job-source.ts` 4 处生产文件引用；`test_ref_count: 0`）。
- **目录与命名评判**: **分层架构倒置**——位于底层 `src/lib/` 却在 `L1-2` 向上导入 `../components/atlas/connection-session` 与 `../components/atlas/dev-job-index`！
- **缺陷（精确 1-based 行号）**:
  - `L1-2`: `lib -> components/atlas` 反向依赖。
  - `L14`: 硬编码纯中文异常 `"岗位服务暂未就绪。"`。
- **更优替代方案**: 将 `connection-session` 与 `dev-job-index` 从 `components/atlas/` 下沉至共享基础设施/服务层 `services/job-index-connection.ts`，理顺单向依赖方向。

### 291. `apps/web/src/lib/resume-job-recommendations.ts`
- **行数**: `262`
- **职责**: 基于候选人 `FactBase` 提取推荐画像（目标角色、技能、标签、意向城市别名），在本地岗位候选池上执行角色/技能/城市多维词法匹配打分、去重与可解释匹配理由生成（`recommendResumeJobsFromPool`）。
- **真实使用状态**: `PARTIAL_DEAD_EXPORT`（`buildRecommendationProfile`、`recommendResumeJobsFromPool` 等被 `ResumeJobRecommendations.tsx`、`resume-job-source.ts` 等 4 处生产文件及 3 个测试文件 `ACTIVE` 引用；但导出的 `recommendationSourceUrl`（`L129`）与旧入口 `recommendResumeJobs`（`L144`）在生产代码中外部导入为 `0`，仅测试文件引用）。
- **目录与命名评判**: `L3` 同样存在 `import ... from "../components/atlas/china-regions"` 的 `lib -> components` 反向依赖；应迁入 `domains/opportunities/recommendations/`。
- **中国地域硬编码与纯中文兜底缺陷（精确 1-based 行号）**:
  - `L3, L85-92`: 城市别名扩展与国家代码推断完全绑定 `matchDisclosedChinaCities`，一旦命中中国城市即打上 `countryCode: "CN"`，对全球其他国家/大都市圈（如 Bay Area、Greater London、Tokyo）无同义区划扩展能力。
  - `L198`: 缺失来源平台标签时硬编码中文 `"来源待核实"`，英文界面下直接透出中文徽章。
- **更优替代方案**: 将地理区域词典抽为独立于 UI 组件的可插拔数据包，支持多语种缺省来源文案并收起仅内部使用的 `recommendationSourceUrl` 导出。

### 292. `apps/web/src/lib/resume-job-source.ts`
- **行数**: `104`
- **职责**: 为简历岗位推荐与发现组件加载本地岗位候选池（优先通过在线岗位索引服务并发多词检索并渐进流式回调 `onUpdate`，失败或未连接时优雅回退至离线快照包 `readAtlasEnvelope`），带模块级 LRU（容量 4）结果缓存。
- **真实使用状态**: `PARTIAL_DEAD_EXPORT`（`loadResumeJobCandidates`、`invalidateResumeJobCandidates` 被 4 个生产组件与 2 个测试 `ACTIVE` 引用；但导出函数 `recommendationPoolFromItems`（`L18`）外部生产与测试导入均为 `0`，`readIndexRecommendationCandidates`（`L31`）生产外部导入为 `0`、仅单测导入 1 次）。
- **目录与命名评判**: `L3-4` 从 `../components/atlas/snapshot-transport` 与 `../components/atlas/local-opportunities` 反向导入领域逻辑，再次印证 `components/atlas/` 内滞留了大量本应属于 `domains/opportunities/` 服务层的数据传输代码。
- **多租户内存缓存键缺失 `ownerId` 缺陷（精确 1-based 行号）**:
  - `L12, L40-42, L79-82`: 模块顶层单例 `recentCandidates = new Map<string, RecommendationSource>()` 使用 `cacheKey = JSON.stringify([endpoint, token, terms, area])`（且无视 `cacheTtlMs` 实际过期时间戳——`options.cacheTtlMs` 在 `L79` 仅被当作布尔开关判断是否写入 Map，**从未记录写入时间并在 `L41` 读取时检查 TTL 是否已过期**！）；此外 `cacheKey` 未绑定当前活跃租户 `ownerId`，登出切换账号时也未自动触发 `invalidateResumeJobCandidates()`。
- **更优替代方案**: 在缓存条目中真实记录 `expiresAt = Date.now() + options.cacheTtlMs` 并在读取时校验过期淘汰；将 `ownerId` 纳入 `cacheKey` 并在身份切换事件中自动调用 `invalidateResumeJobCandidates()`。

### 293. `apps/web/src/lib/resume-markdown-download.ts`
- **行数**: `15`
- **职责**: 将 `ProjectedResume` 经 `renderResumeMarkdown` 渲染为 `.md` Blob 并触发浏览器文件下载。
- **真实使用状态**: `ACTIVE`（被 `ResumePreview.tsx` 与 `ResumeReplacementEditor.tsx` 引用；`test_ref_count: 0`）。
- **目录与命名评判**: 应归入 `domains/resume/export/resume-markdown-download.ts`。
- **文件名退化与 Blob 释放微瑕（精确 1-based 行号）**:
  - `L8-9`: 若 `editionName` 与 `resume.profile.displayName` 均为空（或全部由被替换的特殊字符组成），清洗后 `name` 为空串，生成畸形文件名 `resume-zh-.md`；且 `L13` 在 `link.click()` 后同步执行 `URL.revokeObjectURL(url)`（Safari 异步下载竞态隐患）。
- **更优替代方案**: 增加 `|| "untitled"` 非空回退（`const name = raw.replace(...) || "resume"`），并用 `setTimeout(() => URL.revokeObjectURL(url), 1000)` 安全释放对象 URL。

### 294. `apps/web/src/lib/resume-print.ts`
- **行数**: `14`
- **职责**: 根据 `ProjectedResume` 的页边距（钳制在 `12mm`–`28mm`）与主题纸张底色生成注入打印窗口的 `@page { size: A4; margin: ... }` 样式字符串。
- **真实使用状态**: `ACTIVE`（被 `ResumePreview.tsx`、`career-final-export.tsx`、`evals/resume-quality/*` 及 `tests/resume-print-orphans.test.tsx` 引用）。
- **目录与命名评判**: 纯净小巧，应归入 `domains/resume/export/resume-print.ts`。
- **上下游契约核查（精确 1-based 行号）**:
  - `L4-6`: 函数签名明确声明依赖 `Pick<ProjectedResume, "layout" | "themeId" | "themeOverrides">` 并在 `L6` 将 `resume` 传给 `resolveResumeTheme(resume)`（其内部合并 `themeOverrides`），证实了上游调用方 `ResumePreview.tsx:577-578` 漏写 `resume.themeOverrides` 依赖项确属真实缓存陈旧 Bug。
- **更优替代方案**: 保持本函数纯契约不变，在 `ResumePreview.tsx:578` 修复调用方 `useMemo` 依赖项并支持未来可选 `Letter` 纸幅扩展（北美求职标准为 US Letter `8.5in × 11in` 而非固定硬编码 `A4`！）。

### 295. `apps/web/src/lib/resume-replacement-materials.ts`
- **行数**: `28`
- **职责**: 为 `ResumeReplacementEditor` 汇总生成可用的背景材料列表（目标岗位 JD 抽屉上下文、本地机会库已归档 JD、当前简历可见经历与个人简介材料）。
- **真实使用状态**: `ACTIVE`（被 `ResumeReplacementEditor.tsx` 引用；`test_ref_count: 0`）。
- **目录与命名评判**: `L2` 存在 `import type { DrawerJobContext } from "../components/JdMatchDrawer"` 的 `lib -> components` 反向类型耦合；应随替换编辑器一并迁入 `domains/resume/replacement/`。
- **细节检视（精确 1-based 行号）**:
  - `L2`: 领域类型 `DrawerJobContext` 定义在 UI 组件 `JdMatchDrawer.tsx` 内而非领域契约层。
- **更优替代方案**: 将 `DrawerJobContext` 提取至 `domains/opportunities/contracts.ts`，消除底层模块对 UI 组件文件的类型导入。

### 296. `apps/web/src/lib/resume-translation.ts`
- **行数**: `217`
- **职责**: 简历中译英结构化字段抽取、定位锚点映射、防篡改数字校验（`validTranslation`）、翻译 Prompt 组装、模型 JSON 响应解析及基于原文 CAS 乐观核对的批量译文写回（`applyResumeTranslations`）。
- **真实使用状态**: `PARTIAL_DEAD_EXPORT`（核心抽取/解析/写回函数被 `ResumeTranslationDialog.tsx`、`ResumePreview.tsx`、`FactEditor.tsx`、`GlobalWorkspaceOverlays.tsx`、`use-resume-document-controller.ts` 5 处生产文件及 3 个测试 `ACTIVE` 引用；`translationFieldToPreviewAnchor`（`L35`）仅文件内部 `L67` 与单测调用，生产外部导入为 `0`）。
- **目录与命名评判**: CAS 原文变动防护与数字集合不变量检查（`validTranslation`）设计扎实，应归入 `domains/resume/translation/resume-translation.ts`。
- **单向语种写死、Prompt 拼接与全中文异常缺陷（精确 1-based 行号）**:
  - `L109, L181, L185, L191, L202, L206, L208`: 7 处业务校验异常全部硬编码抛出纯中文 `Error` 字符串。
  - `L114-121`: `translationPrompt` 将待译字段 `JSON.stringify` 直接拼接到自由文本指令末尾并依赖模型自觉返回裸 JSON 数组，未使用 Provider 原生 Structured Outputs（`response_format: json_schema`），偶发 Markdown 代码块包裹或尾部截断时只能报错重来。
  - `L45-105, L195-217`: 字段抽取与写回硬编码只读 `.zh`、只写 `.en`，无法反向用于英文原版简历翻译为中文或其他语言。
- **更优替代方案**: 接入结构化 JSON Schema 输出契约并支持分块并发翻译超长简历；将源语种/目标语种参数化，抛出带 `TranslationErrorCode` 的双语可本地化错误对象。

### 297. `apps/web/src/lib/resume-views.ts`
- **行数**: `33`
- **职责**: 多简历视图（`ResumeView`）的不可变增、复制、重命名与删除纯函数集合。
- **真实使用状态**: `ACTIVE`（被 `App.tsx`、`ResumeStudioHeader.tsx`、`use-resume-document-controller.ts` 及 `tests/resume-views.test.tsx` 引用）。
- **目录与命名评判**: 纯文档视图变换函数，应归入 `domains/resume/document/resume-views.ts`（或直接下沉至 `@better-me/core`）。
- **全中文命名与异常硬编码缺陷（精确 1-based 行号）**:
  - `L6, L21-22`: 抛出的业务错误（`"找不到这份简历，请重新选择。"`、`"至少需要保留一份简历。"`）全部硬编码中文。
  - `L8, L16`: 复制与新建视图时的默认名称无视当前 UI `locale`，一律硬编码生成中文 `` `${source.name} · 副本` ``（`L8`）与 `` `我的简历 ${document.resumeViews.length + 1}` ``（`L16`），英文界面用户点击 "New resume" 或 "Duplicate" 后列表里直接冒出中文标题！
- **更优替代方案**: 为 `createResumeView` / `duplicateResumeView` 传入 `locale: "zh" | "en"`（英文生成 `"My resume N"` 与 `"${source.name} · Copy"`）。

### 298. `apps/web/src/lib/resume-writing-observer.ts`
- **行数**: `383`
- **职责**: 追踪写作 Copilot 激活便签与左侧 `FactEditor` / 右侧 `ResumePreview` 对应 DOM 锚点之间的实时屏幕几何位置，绘制跨栏引导视觉联动，并提供点击跳转聚焦与文本域高亮脉冲。
- **真实使用状态**: `PARTIAL_DEAD_EXPORT`（Hook 与定位函数被 `FactEditor.tsx`、`ResumeWritingCopilot.tsx` 及 3 个测试文件 `ACTIVE` 引用；但导出函数 `highlightWritingField`（`L314`）外部生产与测试导入均为 `0`，`measureWritingGeometry`（`L101`）仅被单测导入 1 次）。
- **目录与命名评判**: 应归入 `domains/resume/copilot/resume-writing-observer.ts`。
- **全局 DOM 子树 `MutationObserver` 性能退化隐患（精确 1-based 行号）**:
  - `L257-262`（**P1 全工作区子树 DOM 监听放大器**）: `const layout = root.closest(".agent-layout") ?? root.ownerDocument.body ?? root;` 随后挂载 `visibility.observe(layout, { childList: true, attributes: true, subtree: true, attributeFilter: ["class", "style", "hidden", "open", "aria-expanded", "data-collapsed"] })`！由于 `.agent-layout` 包裹了**整个应用主界面**（甚至在独立桌面窗口下回退到 `document.body`），用户在聊天框打字流式输出、灵动岛动画切换 `style`/`class`、鼠标悬停任何按钮触发动态类名更新时，都会高频唤醒该 `MutationObserver` 遍历 `records`！
- **更优替代方案**: 废除对 `.agent-layout` / `document.body` 的 `subtree: true` 属性监听；改用针对目标锚点元素自身的 `ResizeObserver` + `IntersectionObserver` 以及分栏折叠状态的 React 显式依赖驱动 `scheduleMeasure`，将无关 UI 交互期间的观察器开销降至 **0**。

### 299. `apps/web/src/lib/use-resume-document-controller.ts`
- **行数**: `603`
- **职责**: 简历文档在前端的最高状态编排控制器 Hook，统一接管 `FactBase` 编辑与富文本区间自动重对齐（`rebaseViewTextStyles`）、10 秒窗口单步撤销（`docUndo`）、多 `ResumeView` 增删改切、翻译结果落库、多格式导入合并/替换、JSON 备份导入导出以及恢复出厂演示简历。
- **真实使用状态**: `ACTIVE`（被 `apps/web/src/App.tsx` 核心挂载；**`test_ref_count: 0`——长达 603 行的最高优先级状态变更中枢没有任何直接单元测试！**）。
- **大文件拆分方案（>=600 行具象拆解，目标单文件 <=240 行）**:
  1. `domains/resume/document/use-resume-document-controller.ts`（~230 行）：仅保留 `FactBase` / `ResumeView` 核心事务变更、按 `documentId` 作用域隔离的 Undo 栈与卸载定时器清理（原 `L125-359, L514-603`）。
  2. `domains/resume/document/use-resume-import-export.ts`（~210 行）：迁出 `handleImportResumeSuccess`、JSON 文件读取/备份恢复 `handleFileSelected`、JSON 导出下载与 `resetDemo` 工作流（原 `L360-513`）。
  3. `domains/resume/document/resume-view-stabilizer.ts`（~110 行）：迁出纯函数 `stabilizeSyncedResumeViews` 与富文本区间联动重算逻辑，并为其编写 100% 分支覆盖的纯函数单测（原 `L1-124`）。
- **目录与命名评判**: 核心领域应用控制器平铺在 `src/lib/` 下，应迁至 `domains/resume/document/`。
- **逻辑 / 跨文档 Undo 污染 / 备份标签误标 / 相等性漏检缺陷（精确 1-based 行号）**:
  - `L45-68`（**`stabilizeSyncedResumeViews` 字段漏检风险**）: 判断前后 `ResumeView` 是否等价从而决定是否直接复用 `prev` 旧引用时，仅对比了 7 个字段（`id`、`name`、`templateId`、`locale`、`updatedAt`、`isolatedFactBase`、`textStyles`），完全遗漏了 `layout`、`themeId`、`themeOverrides`、`sectionOrder`、`sectionVisibility`、`profileVisibility`、`resumePreset`、`targetJdId`、`careerTaskReceipt`！一旦同步逻辑在同一毫秒内或未刷新 `updatedAt` 的路径上修改了版式/主题/模块显隐，新值会被 `prev` 旧引用直接吞没。
  - `L143, L148-152`: `undoTimerRef` 通过 `window.setTimeout` 延迟清空撤销条，但缺少卸载 `useEffect(() => () => clearTimeout(...), [])` 清理。
  - `L361-385, L433-494, L496-512`（**跨文档替换未清空 `docUndo`**）: 导入新简历覆盖当前文档、`handleFileSelected` 载入另一份备份 JSON 或 `resetDemo` 重置示例文档时，均未调用 `setDocUndo(null)` 清理旧文档的撤销句柄，存在跨 `documentId` 误回滚风险。
  - `L472`（**备份恢复动作在版本历史中被错误记为 `"import"`**）: `handleFileSelected` 成功调用 `parseDocumentJson(raw)` 恢复一份完整 BetterMe 历史备份 JSON 时，传给持久化控制器的版本历史事件类型写成了 `"import"` 而非 `"restore"`，导致用户在 `VersionHistoryPanel` 中无法区分“外部简历首次导入”与“完整备份文件恢复”。
- **更优替代方案**: 在所有整份文档替换入口立即清空 `docUndo`（或把 `docUndo` 绑定校验 `undo.documentId === doc.documentId`）；将 `L472` 修正为 `"restore"`；补全 `stabilizeSyncedResumeViews` 的全字段浅比较并建立完整控制器单测套件。

### 300. `apps/web/src/services/job-search-preview.ts`
- **行数**: `26`
- **职责**: 向本地 `agent-host` 发起岗位检索沙箱试算请求（`POST /api/v1/agent/job-search/preview`），并校验返回岗位集合是否为输入候选批次的合法子集。
- **真实使用状态**: `ACTIVE`（被 `JobSearchConversation.tsx` 引用；`test_ref_count: 0`）。
- **目录与命名评判**: 位于 `src/services/` 合理，未来可收口至 `domains/opportunities/services/`。
- **安全凭据硬编码回退与纯中文报错缺陷（精确 1-based 行号）**:
  - `L14`（**硬编码静态 Bearer Token 回退**）: 请求头构造 `Authorization: "Bearer " + (readRuntimeConnection()?.agentToken || "better-me-agent-token")`。在开源桌面端或多租户远端部署中，当运行时安全握手尚未完成或 `agentToken` 缺失时，不应静默回退到众所周知的硬编码后门令牌 `"better-me-agent-token"`。
  - `L17, L23`: HTTP 非 2xx 与候选集合一致性校验失败均抛出硬编码纯中文 `Error`（未读取 UI locale，也未支持传入 `AbortSignal` 取消挂起请求）。
- **更优替代方案**: 当 `readRuntimeConnection()?.agentToken` 缺失时直接快速失败抛出类型化未连接错误（绝不发送硬编码默认口令），增加 `signal?: AbortSignal` 参数并支持双语错误码。


---

## Batch 7 阶段总结：`apps/web/tests/*`（Atlas / Resume / Opportunities 领域测试体系与断言质量审计）

### 1. 测试运行器拓扑、静态门禁盲区与真实纳入状态（Runner Topology & Static Gate Blind Spot）
- **子包级 `test` 脚本缺失与顶层扁平 Glob 锁定（`apps/web/package.json:6-12` + `scripts/run-unit-tests.mjs:16-17`）**：`@better-me/web` 自身没有定义 `"test"` 脚本（执行 `pnpm --filter @better-me/web test` 直接报错）；根仓库 `npm test` 通过 `scripts/run-unit-tests.mjs` 调用 `tsx --tsconfig apps/web/tsconfig.json --test --test-concurrency=4`，**仅匹配单层扁平模式 `apps/web/tests/*.test.ts` 与 `apps/web/tests/*.test.tsx`**（任何子目录测试文件都会被静默漏跑，这也迫使 100+ 个领域测试全部堆砌在同一扁平目录下）。
- **135 个测试与实验台文件（27,624 行）100% 处于 `tsc --noEmit` 与 `ESLint` 零覆盖真空区**：
  1. `apps/web/tsconfig.json:24` 仅声明 `"include": ["src"]`，`apps/web/tsconfig.node.json:13` 仅声明 `"include": ["vite.config.ts", "server"]`；而 `tsx` 基于 `esbuild` 直接剥离类型注解而不执行类型检查。
  2. 根 `package.json:22` 的 `"lint"` 仅扫描 `apps/web/src` 与 `apps/web/server`。
  3. **直接后果**：向生产组件传入早已废弃/不存在的 Props（如 `atlas-map-renderer.test.tsx:495, 563, 580` 向 `MapLibrePrototype` 传 `view: "3d"`，而真实契约为 `visual: { viewMode: "spatial" }`）、用 `as any` 伪造残缺的 `AtlasDataset`/`MapBucket`（`atlas-user-location.test.ts:523, 564, 594`）、以及 DOM 原型链张冠李戴（`atlas-reconciliation-panel.test.tsx:72` 对 `<input>` 强调 `HTMLSelectElement.prototype` setter）在 `pnpm typecheck` 与 `pnpm lint` 中 **100% 静默放行**。
- **135 个文件的运行器纳入全景统计（总计 `27,624` 行）**：
  - `ACTIVE_TEST`（`115` 个文件）：被 `scripts/run-unit-tests.mjs` 纳入常规单测运行。但其中存在两类严重分层失衡：
    - **单测阶段混入重型真实 Chromium E2E**：`resume-official-jobs-entry.test.ts:21-35`、`resume-print-orphans.test.tsx:13-30, 71-73`、`resume-workspace-height.test.ts:6-15` 在 `node:test` 并发单测池中直接通过 `playwright-core` 启动无头 Chrome/Edge（含本机 Chrome channel 硬依赖），拉慢单测反馈环且在无系统 Chrome 的 CI 容器中直接崩溃。
    - **条件环境变量隐藏的半跳过文件**：`atlas-baseline.test.ts:163-236`（6 个用例中跳过 2 个）与 `atlas-compute.test.ts:115-135` 默认跳过规模基准断言。
  - `ACTIVE_TEST (SKIPPED_BY_DEFAULT)`（`2` 个整文件）：`atlas-query-index-scale.test.ts:10-11` 与 `atlas-snapshot-sync-scale.test.ts:13` 全文件挂有 `{ skip: process.env.BETTER_ME_SCALE_BENCH !== "1" }`，常规 `pnpm test` 中实际断言执行数为 `0`。
  - `ORPHANED_TEST` / `MANUAL_DEV_HARNESS`（`1` 个文件）：`apps/web/tests/social-login-preview.ts`（`46` 行）因不含 `.test.` 后缀未被单测发现，且全仓 `package.json` / `scripts/*` 对其 **零引用**。
  - `TEST_HELPER` / `TEST_FIXTURE`（`6` 个文件）：`atlas-legacy-fetch.ts` + `fixtures/*` 5 个文件；其中 `fixtures/atlas-compute-harness.ts` 被仓库级脚本 `scripts/verify-atlas-browse-readonly.ts` 反向依赖。
  - `UI_LAB_FIXTURE`（`11` 个文件）：`tests/ui-lab/*` 共 4 组隔离 Vite 页面（`atlas-desktop`、`resume-layout`、`resume-text`、`resume-writing`）；除 `resume-text.html` 被 `apps/desktop/tests/resume-text-entry.cjs:17`（`test:desktop`）消费外，其余 **3 组共 8 个实验台文件在根 `package.json` 中没有任何自动化回归脚本调用**。
  - **纯 Node 逻辑误用 `.test.tsx` 扩展名**：共 `18` 个文件完全不含 JSX 也未挂载 DOM，却被命名为 `.test.tsx`（如 `atlas-dev-index.test.tsx`、`atlas-client.test.tsx`、`opportunities.test.tsx`、`resume-agent-context.test.tsx`、`resume-image.test.tsx`、`resume-import-json.test.tsx`、`resume-views.test.tsx` 等）。

### 2. 跨包私有边界穿透与核心生产协议失测（Encapsulation Breach & Legacy Protocol Blind Spot）
- **核心集成测试 100% 绕过生产主协议 `/api/v1/atlas/browse`（最高危架构盲区）**：
  - `apps/web/tests/atlas-legacy-fetch.ts:1-13` 专门拦截 `/api/v1/atlas/browse` 返回 `404`，强制降级到旧版全量导出接口 `/api/v1/dataset/export`，并被 **12 个 Atlas UI 测试套件**复用。
  - 更致命的是，`apps/web/tests/atlas-workspace.test.tsx:94, 236` 在 `2,417` 行的 `AtlasWorkspace` 主集成测试中，不仅启用了 `mockLegacyAtlasFetch`，还用 `node:module` `registerHooks` 将 `readAtlasBrowseSnapshot` 强行篡改映射到旧版 `readAtlasSnapshot`。这意味着 **`AtlasWorkspace.tsx` 在生产环境真实运行的 `browse` 分页/懒加载详情主链路，在其核心集成测试中处于 0% 覆盖盲区**。
- **跨应用相对路径直连后端私有实现**：`16` 个前端测试与夹具文件绕过 `@better-me/*` 包导出契约，直接 `import` 后端应用私有源码与测试夹具，包括 `../../job-service/src/{application,http,lifecycle,repository,projection,browse,browse-contract,dataset-sync-contract,reviewed-cards}.ts`、`../../job-service/tests/synthetic-atlas.ts`、`../../agent-host/src/server.ts` 以及 `../../../packages/source-adapters/src/{geocoding,career-discovery}.ts`，导致前后端构建图与内部表结构强耦合。

### 3. 断言质量、Mock 失真与并发脆弱性（Assertion Anti-Patterns & Mock Drift）
- **源码字符串正则与 AST 结构绑架（Source-Text Regex & AST Coupling）**：
  - `atlas-module-recovery.test.tsx:37-79, 290-298` 使用 TypeScript `createSourceFile` 扫描 `App.tsx` 内部 `if (page === "atlas") setAtlasInitialized(true)` 语句形态，并用正则扫描 `vite.config.ts` 的 `exclude` 数组源码文本，任何等价重构都会误报红灯。
  - 至少 **9 个测试文件**直接 `readFileSync` 读取 `.css` / `.tsx` 原文做脆弱正则匹配（`atlas-activity.test.tsx:253-261`、`atlas-empty-experience.test.tsx:281-287`、`atlas-experience.test.tsx:54-68`、`atlas-map-renderer.test.tsx:420-441`、`atlas-readability.test.ts:107-116`、`atlas-view-controls.test.tsx:63-73`、`opportunity-source-panel-ui.test.tsx:231-243`、`resume-punctuation-fix.test.tsx:107-115, 141-145`、`resume-studio-locale-and-tabs.test.tsx:89-100`）。
  - `atlas-harvest-clarity.test.tsx:16-124` 与 `atlas-harvest-progress.test.tsx:86-222` 对 `renderToStaticMarkup` 返回的 HTML 字符串做 `slice`/`matchAll` 正则抠取，而非解析 DOM 断言可访问语义。
- **HappyDOM 模块顶层污染 + CSS 擦除 + 无布局引擎假阳性**：
  - 约 `40` 个 `.test.tsx` 在模块顶层 `new Window()` 覆盖 `globalThis.{window,document,navigator,...}`（其中 `claim-ownership-selector.test.tsx:10-27`、`resume-layout-quick-controls.test.tsx:9-24`、`resume-punctuation-fix.test.tsx:12-24` 甚至未保存/恢复原始 `globalThis` 描述符），同时用 `registerHooks` 将 `.css` 替换为空导出，完全屏蔽了真实层叠上下文遮挡与 `@media print` 样式冲突。
  - `atlas-map-controls-layout.test.ts:27-46`、`atlas-map-density.test.ts:20-26`、`atlas-readability.test.ts:15-32` 不挂载真实 React 组件而手写静态 HTML 模板，且依赖无排版引擎的 HappyDOM `getComputedStyle`（无法计算真实 Flex/Grid 挤压与像素级 `[occluded]` 重叠）。
- **WebGL2 / MapLibre / Cesium 假桩掩盖并固化生产级渲染 Bug**：
  - `atlas-building-3d-scene.test.ts:204-320` 的 `createMockWebGL2` 无条件令 `getShaderParameter`/`getProgramParameter` 返回 `true` 且缺失 `isContextLost()`，既无法捕获 GLSL 语法错误，也彻底漏检 `building-3d-scene.ts:1635` WebGL Context Lost 恢复后旧句柄永久静默失效的严重 Bug；更在 `L396, 550-554, 609` 把 `bindFramebuffer(null)` 与全画布 `[0,0,1200,800]` 视口篡改缺陷反向写成通过断言！
  - `atlas-map-renderer.test.tsx:15-70, 1501-1547` 与 `atlas-map-performance.test.tsx:246-263` 直接 Mock MapLibre 私有字段（`scrollZoom._type`、`_lastWheelEventTime`、`_timeout`、`_onMove`），并在 `L1343` 将重复注册两份相同 Terrarium DEM 源（`basemap:terrain` + `basemap:hillshade-dem`）的资源浪费固化为断言。
- **真时钟 `setTimeout` 硬阻塞与并发端口重绑竞态**：
  - `atlas-harvest-advisor.test.tsx:42, 58` 仅测 800ms 防抖却真实睡眠 `2 × 850ms = 1,700ms`；`atlas-building-3d-scene.test.ts:481-627` 真实睡眠 `1,170ms`；`atlas-map-renderer.test.tsx:1350-1542` 真实睡眠 `1,070ms`；另有十余处 `setTimeout(5..20)` 忙轮询。
  - `atlas-browse-idb-cache.test.ts:166-180` 关闭 `serviceA` 后立即在 `port: Number(portA)` 重绑 `serviceB`，在 `--test-concurrency=4` 并发执行下存在经典 TOCTOU 端口抢占（`EADDRINUSE`）偶发挂死风险。

### 4. 个人隐私泄露与上海/C#/国内平台单用户强耦合（Personal Leaks & Geographic Lock-in）
- **严重作者私人路径与真实履历信息泄露（开源发布阻断项）**：
  1. **`atlas-dev-index.test.tsx:35`**：源码中硬编码断言 `dataDirectory.includes(join("简历", "简历Agent")) === false`，直接暴露作者本机私人中文目录层级。
  2. **`resume-studio-locale-and-tabs.test.tsx:180, 185, 195-196, 416, 439, 444, 478, 483, 498, 507`**：硬编码真实上海建筑机器人雇主名称 `大界智造` / `RoboticPlus.AI` 及作者个人技术栈串 `C# / .NET / WPF / Vue / Python / Docker`。
  3. **`fixtures/resume-recommendations.ts:5-15` + `atlas-resume-discovery.test.tsx:42, 63, 335-451, 536`**：将作者个人求职画像（上海、`C#/.NET`、`RCS` 仓储物流调度、外企偏好、低出差、规避“全日制统招本科”卡学历、以及 `Konecranes|Solidigm|Miltenyi` 特定外企名单）固化为公共测试基线。
- **全方位上海 / 人民币 / 中国招聘平台锁死**：`55+` 个测试文件硬编码上海行政代码 `31/3101/310115`（浦东张江、徐家汇、陆家嘴、闵行紫星路）、人民币符号与水电杂费常数（`¥6,100` / `+180`）、高德 `amap` / `bilibili-ip` / `cn.bing.com`、国内租房（贝壳/链家/自如）与招聘站点（BOSS直聘/51JOB/猎聘），缺乏跨时区、跨币种、南半球/反本初子午线（$\pm 180^\circ$）及英文 UI 的对称验证。

### 5. 10 个超阈值大测试文件（`>=600` 行）拆分方案总览

| 序号 | 原文件路径 | 当前行数 | 拆分后目标子文件数 | 单文件行数上限 | 核心拆分维度 |
| :--- | :--- | :---: | :---: | :---: | :--- |
| 1 | `apps/web/tests/atlas-workspace.test.tsx` | `2,417` | 5（1 Harness + 4 Suites） | `<=480` | 共享探针夹具 / 首屏基线与筛选 / 地图叠栈与办公点核验 / 采集流与恢复 / 三栏工作台与外企视图 |
| 2 | `apps/web/tests/atlas-map-renderer.test.tsx` | `1,589` | 5（1 Harness + 4 Suites） | `<=420` | SyntheticMap 夹具 / 相机交接与拾取 / 3D 楼宇与卫星地形 / 混合定位与周边雷达 / 零重绘 HUD 与滚轮手势 |
| 3 | `apps/web/tests/remediation-atlas-domain.test.ts` | `834` | 3 Suites | `<=310` | 企业属性与诚实地址解析（D-12/D-13） / 二阶段办公点幂等确认（A2） / HTTPS 与 Docker SessionAuth 传输隔离（T9/Step B） |
| 4 | `apps/web/tests/atlas-office-reverse-lookup.test.ts` | `786` | 3 Suites | `<=360` | 招聘页 HTML 解析与公司名清洗 / Tier 1–4 评分与熔断过滤 / 桌面数据目录与 SQLite 双阶段确认 E2E |
| 5 | `apps/web/tests/atlas-commute-housing-ui.test.tsx` | `743` | 3 Suites | `<=450` | 存储迁移与账号隔离（纯 Node `.test.ts`） / 通勤透镜与综合账本面板 / 周边生活圈懒加载卡片 |
| 6 | `apps/web/tests/atlas-detail-locations.test.tsx` | `649` | 3 Suites | `<=340` | 惰性挂载与 CAS 写入重试 / 受控浏览器会话生命周期 / 三栏替换与 SQLite 端到端闭环 |
| 7 | `apps/web/tests/atlas-building-3d-scene.test.ts` | `635` | 2 Suites | `<=390` | 墨卡托投影矩阵与建筑网格拓扑构建 / WebGL2 渲染管线、阴影 FBO 与视口瓦片缓存控制器 |
| 8 | `apps/web/tests/atlas-user-location.test.ts` | `629` | 3 Suites | `<=230` | 定位坐标校验与测地线精度圈 / 浏览器-IP-CoreLocation 客户端与逆地理搜索 / 周边企业雷达聚类与索引富化 |
| 9 | `apps/web/tests/resume-copilot.test.tsx` | `611` | 3 Suites | `<=240` | 伴写纯函数规则与会话持久化（纯 Node `.test.ts`） / 批注导航、选区锚定与折叠交互 / 内核任务账本、ChatGPT 路由与项目理解联动 |
| 10 | `apps/web/tests/atlas-resume-discovery.test.tsx` | `602` | 2 Suites | `<=340` | 简历词条检索、多轮续跑、429 冷却与扩圈交互 / 官方 ATS 看板探针、筛选开关与一键收录匹配 |

---

## Batch 7 逐文件台账（Files 301–435 · 135 files, 27,624 lines）

### 301. `apps/web/tests/atlas-activity.test.tsx`
- **行数**: `261`
- **被测目标**: `apps/web/src/components/atlas/AtlasActivityRail.tsx` 及样式表 `atlas-activity.css` / `atlas-spatial-craft.css`。
- **运行器纳入状态**: `ACTIVE_TEST`（`scripts/run-unit-tests.mjs` 顶层匹配）。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L8-31`: 模块顶层实例化 HappyDOM `Window` 并直接覆盖 `globalThis` 全局对象。
  - `L149-166, L179-199`: 依赖无真实排版引擎的 HappyDOM `getComputedStyle` 验证 popover 显隐与宽度，无法检出真实浏览器层叠遮挡。
  - `L253-261`: 脆弱源码正则反模式——直接 `readFileSync` 读取 `atlas-activity.css` 原文并匹配 `/opacity 180ms/`、`/transition:\s*all/`，与 CSS 书写格式强绑定。
  - `L37-40, L74, L90-143`: 全量硬编码中文状态词（`待命`、`需关注`、`处理中`、`可用`），无英文 locale 断言。

### 302. `apps/web/tests/atlas-address-enrichment.test.tsx`
- **行数**: `538`
- **被测目标**: `AtlasAddressEnrichment.tsx`、`AtlasOfficeAddressConfirmation.tsx` 批量补全办公地址与人工复核工作流。
- **运行器纳入状态**: `ACTIVE_TEST`（接近 600 行阈值，建议后续拆出服务端仓储集成夹具）。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L10-12`: 跨应用边界直接相对导入 `../../job-service/src/{repository,projection,reviewed-cards}.ts` 内部模块。
  - `L14`: 依赖 `atlas-legacy-fetch.ts` 强制让 `/api/v1/atlas/browse` 返回 `404` 走旧版快照回退。
  - `L22-24`: `registerHooks` 将所有 `.css` 抹空为 `export {};`。
  - `L119-122`: 使用 `for (let i = 0; i < 150)` + `setTimeout(5)` 真时钟忙轮询等待异步渲染。
  - `L32-40, L144, L167-169, L195, L381, L389, L403, L498`: 硬编码上海坐标（`31, 121`、邮编 `200000`）与国内 `猎聘` (`liepin.com`) 平台夹具。

### 303. `apps/web/tests/atlas-address-plan-client.test.tsx`
- **行数**: `122`
- **被测目标**: `apps/web/src/components/atlas/service-client.ts`（`planAddressEnrichment` AI 地址补全规划接口客户端）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L1-5`: 完全不含 JSX 或 DOM 操作，却误用 `.test.tsx` 后缀（应改为 `.test.ts`）。
  - `L25-122`: 对非回环拒绝、Bearer 鉴权、AbortSignal 取消、体积上限与畸形 JSON 响应均有扎实边界断言，质量较高。

### 304. `apps/web/tests/atlas-aggregate-search.test.tsx`
- **行数**: `172`
- **被测目标**: `apps/web/src/components/atlas/aggregate-search.ts` 与 `service-client.ts` 多源聚合检索编排。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L1-8`: 无 JSX/DOM 却使用 `.test.tsx` 扩展名。
  - `L10`: 硬编码作者求职画像 `roles: ["C#"], regions: ["上海"]`。
  - `L69-86`: 直接覆写 `globalThis.fetch` 而未使用 `t.mock.method`，异常早退时存在泄漏风险；`L85` 断言绑定中文错误文案正则。

### 305. `apps/web/tests/atlas-baseline-validation.test.ts`
- **行数**: `67`
- **被测目标**: `apps/web/src/components/atlas/snapshot-sync.ts` 基线分页元数据与摘要校验。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L5-7`: 跨应用直接导入 `../../job-service/src/*` 与 `../../job-service/tests/synthetic-atlas.ts`。
  - `L58`: 错误断言依赖硬编码中文正则 `/分页/`。

### 306. `apps/web/tests/atlas-baseline.test.ts`
- **行数**: `236`
- **被测目标**: `compute-client.ts` Worker 基线分页流式加载与 `job-service` 协同。
- **运行器纳入状态**: `ACTIVE_TEST`（但 6 个 `test()` 中有 **2 个默认跳过**）。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L7-11`: 跨应用导入 `../../job-service/src/*` 内部实现。
  - `L60, L79, L146, L169, L189`: 硬编码 `"C#"` 与 `"上海市"` 夹具。
  - `L97-100, L137-143`: 使用真实 `setTimeout` 循环轮询 Worker 状态。
  - `L163-236`: 末尾两个规模/画像测试绑定 `BETTER_ME_BASELINE_PROFILE !== "1"` 与 `BETTER_ME_SCALE_BENCH !== "1"`，常规 CI 永不执行。

### 307. `apps/web/tests/atlas-browse-idb-cache.test.ts`
- **行数**: `272`
- **被测目标**: `browse-reader.ts` 与 `browse-idb-cache.ts`（IndexedDB 浏览快照缓存、版本失效与服务重连）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L8-10`: 跨应用导入 `../../job-service/src/*` 内部实现。
  - `L68-88`: 手动改写 `globalThis.fetch` 而非使用受生命周期托管的 `mock.method`。
  - `L166-180`: **并发端口重绑竞态（TOCTOU Flake Hazard）**——关闭 `serviceA` 后立即用 `port: Number(portA)` 启动 `serviceB` 验证同源不同实例缓存隔离；在 `--test-concurrency=4` 并行测试池中，OS 临时端口极易被并发进程抢占触发 `EADDRINUSE`。

### 308. `apps/web/tests/atlas-browse-view.test.ts`
- **行数**: `41`
- **被测目标**: `browse-contract.ts`、`presentation.ts`、`coverage.ts` 列表态轻量浏览投影与覆盖率统计。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L4-6`: 跨包穿透导入 `../../job-service/src/{browse-contract,dataset-sync-contract}.ts`，这些共享协议应上提至 `@better-me/opportunities`。

### 309. `apps/web/tests/atlas-browse.test.ts`
- **行数**: `68`
- **被测目标**: `compute-client.ts` 的 `browse` 轻量列表查询与按需懒加载单条岗位 `detail`。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L8-10`: 跨应用导入 `../../job-service/src/*` 与 `synthetic-atlas.ts`。
  - `L21, L40, L47`: 检索词硬编码 `"C#"`。

### 310. `apps/web/tests/atlas-building-3d-scene.test.ts`
- **行数**: `635`
- **被测目标**: `apps/web/src/components/atlas/prototypes/building-3d-scene.ts`（自定义 WebGL2 3D 建筑几何网格、阴影贴图与视口控制器）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **大文件拆分方案（>=600 行具象拆解，目标单文件 <=390 行）**:
  1. `apps/web/tests/atlas-building-3d-math-and-mesh.test.ts`（~235 行）：迁出 `L18-202, L414-446` 的墨卡托坐标转换、MVP 矩阵、太阳方向、`buildArchitecturalChunk` 法线朝向/天井内环镂空/去重及 750 栋地标优先级截断纯算法测试。
  2. `apps/web/tests/atlas-building-3d-webgl-controller.test.ts`（~390 行）：迁出 `L204-412, L447-635` 的 WebGL2 渲染管线生命周期、阴影 FBO/AO 通道、交互帧降级跳过阴影、瓦片 Epoch 与空间包围盒缓存测试。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L204-320`: **严重 WebGL2 Mock 失真**——`createMockWebGL2` 硬编码 `getShaderParameter: () => true`、`getProgramParameter: () => true`、`shaderSource: () => {}`，且完全未实现 `isContextLost()`，不仅使 GLSL 着色器语法/链接错误 100% 逃逸，还漏检了 `building-3d-scene.ts:1635` 在 `webglcontextrestored` 后沿用失效旧句柄的严重生产缺陷。
  - `L396, L550-554, L609`: **错误行为固化为断言**——测试显式断言阴影 Pass 结束后调用 `bindFramebuffer(null)` 与硬编码全画布 `viewport: [0, 0, 1200, 800]`，将污染 MapLibre 离屏/地形 FBO 视口的缺陷锁死成了“回归标准”。
  - `L481, L485, L617, L622, L627`: 嵌套多层回调地狱且调用真实 `setTimeout` 硬睡 `260 + 280 + 210×3 = 1,170ms`，未使用 `mock.timers`。
  - `L88-89, L562-563`: 仅测北京/上海东半球北纬坐标，未覆盖跨 $\pm 180^\circ$ 日界线与南半球负纬度投影边界。

### 311. `apps/web/tests/atlas-cesium-model.test.ts`
- **行数**: `110`
- **被测目标**: `map3d/{scene-model,config,boundary-lines}.ts`（Cesium 3D 场景标记建模、色彩对比度与行政边界线抽稀）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L37`: 断言硬编码中文说明正则 `/不代表/`。
  - `L88`: 在单测中使用墙钟时间 `performance.now()` 断言 15,000 个标记生成 `< 2000ms`，在繁忙 CI 节点易产生偶发抖动。
  - `L9-19, L50-54, L72, L93-94`: 坐标全量围绕上海（`121, 31`）构造。

### 312. `apps/web/tests/atlas-cesium-runtime.test.ts`
- **行数**: `195`
- **被测目标**: `apps/web/src/components/atlas/map3d/cesium-runtime.ts`（Cesium Viewer 生命周期、图层切换与销毁清理）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L19-60`: 通过 `registerHooks` data-URL 假模块（`__atlasCesiumStub`）彻底替换 `cesium` 包（`Viewer`、`BillboardCollection`、`Cesium3DTileset`、`GeoJsonDataSource`），与真实 Cesium WebGL 销毁顺序（如 `isDestroyed()` 抛错边界、Primitive 显存释放）存在显著 Mock 漂移。
  - `L47-54`: 模块顶层直接改写 `globalThis` 与 `globalThis.fetch`。

### 313. `apps/web/tests/atlas-city-candidate-query.test.tsx`
- **行数**: `72`
- **被测目标**: `city-candidate-query.ts` 与 `packages/source-adapters/src/geocoding.ts` 城市候选地理编码查询构造。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L1-6`: 无 JSX/DOM 却使用 `.test.tsx` 后缀；`L5` 绕过包名直接相对导入 `../../../packages/source-adapters/src/geocoding.ts`。

### 314. `apps/web/tests/atlas-client.test.tsx`
- **行数**: `279`
- **被测目标**: `atlas/client.ts` 与 `connection-recovery.ts`（Atlas 快照读取、回环源安全校验与故障恢复分类）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L1-10`: 纯异步通信逻辑测试，无 JSX/DOM 却命名为 `.test.tsx`。
  - `L72, L78, L80`: 异常分类断言强绑定中文文案正则（`/索引|快照/`、`服务返回 503`）。

### 315. `apps/web/tests/atlas-commute-housing-layers.test.ts`
- **行数**: `363`
- **被测目标**: `prototypes/commute-housing-layers.ts`（通勤等时圈、双人通勤交集甜点区与租房候选 GeoJSON 图层生成）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L38-104, L145-211, L244-327`: **100% 上海地名与人民币锁死**——所有用例均硬编码上海地铁与板块（`世纪大道`、`2号线`、`张江高科`、`联洋新苑`、`陆家嘴`、`漕河泾`、`汤臣豪园`），并在 `L185-190` 锁死中文 Emoji 标签（`🏠 住处`、`💼 伴侣工作地`）、在 `L325-326` 锁死人民币格式 `¥6800/月`。
  - **漏检生产算法缺陷**：未测试经度跨越 $\pm 180^\circ$ 时 `buildGeodesicRing`（`commute-housing-layers.ts:199-208`）的多边形撕裂问题。

### 316. `apps/web/tests/atlas-commute-housing-ui.test.tsx`
- **行数**: `743`
- **被测目标**: `commute-housing-storage.ts`、`AtlasCommuteHousingPanel.tsx` 与 `AtlasLivingEnvCard.tsx`。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **大文件拆分方案（>=600 行具象拆解，目标单文件 <=450 行）**:
  1. `apps/web/tests/atlas-commute-housing-storage.test.ts`（~160 行，纯 Node 无 HappyDOM）：迁出 `L138-255` 的旧版锚点迁移、`activatePrincipal` 多账号存储隔离与 `fetchCommuteRoutesBatch` 100m 网格缓存测试。
  2. `apps/web/tests/atlas-commute-housing-panel.test.tsx`（~450 行）：保留 `L22-136, L257-653` 的通勤透镜、房源剪藏、综合居住成本矩阵、双人通勤甜点区及 `javascript:` 危险链接拦截交互测试。
  3. `apps/web/tests/atlas-living-env-card.test.tsx`（~135 行）：迁出 `L655-743` 的 `<AtlasLivingEnvCard />` 懒展开 Overpass 周边配套卡片测试。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L43-50`: `registerHooks` 抹空 `.css` 模块。
  - `L87-118, L203-210, L362-366, L388-394, L478, L541, L644-646, L691`: 深度绑定上海与中国本土生态——硬编码快捷按钮 `徐家汇` (`L363`)、高德 `amap` 路由源 (`L203`)、民用水电网固定加项 `+180` 算得 `¥6,100` (`L541`)，以及 `贝壳租房`/`链家租房`/`自如找房` 外部跳转链接 (`L644-646`)。
  - `L483-490`: 通过 `el.placeholder.includes("田林新村")` 与 `el.placeholder === "4800"` 查找输入框，占位示例文字微调即导致测试脆断。

### 317. `apps/web/tests/atlas-company-careers-panel.test.tsx`
- **行数**: `197`
- **被测目标**: `apps/web/src/components/atlas/CompanyCareersPanel.tsx`（企业官网招聘入口探测与展示面板）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L9-13`: 模块顶层直接修改 `globalThis` 注入 HappyDOM。
  - `L23, L59-108, L196`: 断言锁死中文 UI 文案与搜索词后缀 `招聘`。

### 318. `apps/web/tests/atlas-company-discovery-client.test.tsx`
- **行数**: `88`
- **被测目标**: `service-client.ts`（`companyDiscoveryCapabilities` 与 `discoverCompany` 客户端方法）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L1-5`: 无 JSX/DOM 却使用 `.test.tsx` 后缀；`L72` 硬编码中英混杂查询 `"Synthetic Company official careers 招聘"`。

### 319. `apps/web/tests/atlas-compute.test.ts`
- **行数**: `135`
- **被测目标**: `compute-client.ts` 与 `compute-worker.ts`（Worker 线程全量导入、分页查询、过期请求丢弃）。
- **运行器纳入状态**: `ACTIVE_TEST`（末尾 5k/15k 规模用例默认跳过）。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L9`: 跨应用导入 `../../job-service/tests/synthetic-atlas.ts`。
  - `L54-55, L124`: 检索词硬编码 `"C#"`。
  - `L115-135`: `BETTER_ME_SCALE_BENCH !== "1"` 时永久跳过规模性能测试。

### 320. `apps/web/tests/atlas-connection-restore.test.tsx`
- **行数**: `305`
- **被测目标**: `AtlasWorkspace.tsx` 会话凭证恢复、开发态自动挂载本地索引与失效重连。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L12-25`: 顶层覆盖 `globalThis`，并用 `registerHooks` 桩掉 `MapLibrePrototype` 与 `.css`。
  - `L27`: 使用 `atlas-legacy-fetch.ts` 强制回退旧版 `/api/v1/dataset/export` 协议。
  - `L36-39, L160, L177, L214, L259, L262, L276`: 多处使用真实 `delay(15..40ms)` 睡眠等待 React 异步副作用。
  - `L58`: 夹具标题硬编码 `"Only local C# fixture"`。

### 321. `apps/web/tests/atlas-connection-session.test.tsx`
- **行数**: `40`
- **被测目标**: `apps/web/src/components/atlas/connection-session.ts`（`sessionStorage` 连接态解析与持久化）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L1-4`: 纯 JSON/Storage 单元测试，无 JSX/DOM 却使用 `.test.tsx` 后缀；边界断言本身干净清晰。

### 322. `apps/web/tests/atlas-coverage.test.tsx`
- **行数**: `131`
- **被测目标**: `apps/web/src/components/atlas/coverage.ts`（数据集完整度、薪资折算与境内外职位分类统计）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L1-5`: 无 JSX/DOM 却使用 `.test.tsx` 后缀。
  - `L8, L47-60, L105-130`: 强绑定人民币本位汇率换算与以中国大陆为“国内”、非大陆为 `foreignJobs` 的单国视角语义（`CN-GD`、深圳、广州）。

### 323. `apps/web/tests/atlas-detail-locations.test.tsx`
- **行数**: `649`
- **被测目标**: `AtlasDetailLocations.tsx`、`server/jd-extractor.ts`、`AtlasWorkspace.tsx` 与 `AtlasOfficeAddressConfirmation.tsx`（受控浏览器打开 JD 原页补充精确办公地址）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **大文件拆分方案（>=600 行具象拆解，目标单文件 <=340 行）**:
  1. `apps/web/tests/atlas-detail-locations-reader.test.tsx`（~340 行）：迁出 `L161-389, L477-511` 的惰性挂载不自动发请求、`detailLocationTargets` 筛选、Docker 模式提示、伪造/跨域拒绝及 CAS 写入冲突重试与超时边界测试。
  2. `apps/web/tests/atlas-detail-locations-browser-session.test.tsx`（~145 行）：迁出 `L391-475` 的受控专用浏览器 `start/read/close/cancel-start` 状态机与 `jdBrowserCleanupTracker` 进程清理测试。
  3. `apps/web/tests/atlas-detail-locations-integration.test.tsx`（~180 行）：迁出 `L513-649` 的 `<AtlasWorkspace />` 第三栏面板切换及真实本地 SQLite `job-service` 写入闭环测试。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L9-14`: 跨应用穿透导入 `../../job-service/src/{application,http,repository,projection,reviewed-cards}.ts` 与 `../server/jd-extractor.ts`。
  - `L16`: 依赖 `atlas-legacy-fetch.ts` 屏蔽新 `browse` 协议。
  - `L43, L47-59, L615`: 夹具硬编码 `liepin.com`（`猎聘`）、`C#` 与上海邮编 `200000`。
  - `L146-152, L568-577`: 使用 `setTimeout(5)` 真时钟轮询 DOM 变更。

### 324. `apps/web/tests/atlas-dev-index.test.tsx`
- **行数**: `258`
- **被测目标**: `dev-index-bootstrap.ts` 与 `server/atlas-dev-index.ts`（开发服务器自动拉起本地 `job-service` 中间件）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - **`L35`（严重个人目录泄露 / P0 开源脱敏阻断项）**: `assert.equal(dataDirectory.includes(`${join("简历", "简历Agent")}`), false)` 直接在测试断言中硬编码了作者私人 macOS 文件夹名称 `简历/简历Agent`！应立即改为校验 `dataDirectory.startsWith(expectedOsAppDataRoot)`，彻底移除私人路径字面量。
  - `L1-10`: 无 JSX/DOM 却使用 `.test.tsx` 后缀。
  - `L87, L91`: 使用真实 `setTimeout(28)` 等待并发初始化锁。

### 325. `apps/web/tests/atlas-empty-experience.test.tsx`
- **行数**: `287`
- **被测目标**: `AtlasIllustration.tsx`、`AtlasLivePlatformQuickSearch.tsx` 与 `atlas-art.css`（空状态引导与快捷平台搜索）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L18-55`: 猴子补丁篡改 `dom.document.addEventListener` / `removeEventListener` 统计监听器泄漏，并用 `registerHooks` 抹空 `.css`。
  - `L93`: 硬编码上海/中国快捷检索夹具。
  - `L281-287`: `readFileSync` 读取 `atlas-art.css` 跑源码文本正则断言。

### 326. `apps/web/tests/atlas-experience.test.tsx`
- **行数**: `68`
- **被测目标**: `AtlasActivityRail.tsx`、`AtlasViewControls.tsx` 与 `atlas-experience.css`。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L43-47`: **直接把 React 函数组件当普通函数调用**（`const view = AtlasViewControls(...)`）并钻取内部 `view.props.children` 虚拟 DOM 树结构，完全绕过 React 渲染生命周期且对 JSX 包裹层重构极度脆弱。
  - `L54-68`: 直接 `readFileSync` 对 `atlas-experience.css` 跑焦点样式字符串正则（`/outline:\s*2px solid var\(--color-accent\) !important/`）。

### 327. `apps/web/tests/atlas-geocoding-service-client.test.tsx`
- **行数**: `75`
- **被测目标**: `service-client.ts`（`geocodeCandidates` 城市/地址地理编码代理客户端）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L1-5`: 无 JSX/DOM 却使用 `.test.tsx` 后缀；`L7-16, L58` 使用 `"上海"` / `"北京"` 夹具。

### 328. `apps/web/tests/atlas-harvest-advisor.test.tsx`
- **行数**: `66`
- **被测目标**: `apps/web/src/components/atlas/AtlasHarvestAdvisor.tsx`（采集关键词建议卡片防抖请求）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - **`L42, L58`（真时钟硬睡反模式）**: 仅包含 2 个小型单元测试，却各自调用 `await new Promise((r) => setTimeout(r, 850))` 硬等 800ms 防抖，**白白浪费 `1,700ms` 墙钟时间**；应改用 `t.mock.timers.enable({ apis: ["setTimeout"] })` + `tick(800)` 将耗时降至 `<5ms`。
  - `L35, L52`: 直接覆盖 `globalThis.fetch` 而非 `mock.method`。

### 329. `apps/web/tests/atlas-harvest-clarity.test.tsx`
- **行数**: `126`
- **被测目标**: `AtlasHarvestProgress.tsx` 与 `AtlasBackgroundEnrichmentStatus.tsx`（采集异常原因摘要与折叠详情）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L16, L29, L64, L86, L90, L102, L116, L124`: **脆弱 HTML 字符串切片与正则抓取**——对 `renderToStaticMarkup` 结果执行 `markup.slice(0, markup.indexOf("<details"))` 与正则 `/<p class="atlas-harvest-issue-reason">(.*?)<\/p>/`，类名或标签层级微调即破坏测试。
  - `L60, L83`: 硬编码 `"51JOB"` 与中文提示断言。

### 330. `apps/web/tests/atlas-harvest-progress.test.tsx`
- **行数**: `223`
- **被测目标**: `AtlasHarvestProgress.tsx` 与 `harvest-progress-presentation.ts`。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L16, L20, L77, L88, L175`: 硬编码 `".NET"` 技术栈与 `"ABB 官网"` / `"Bosch 官网"` 外企名称。
  - `L86, L117, L184, L196-222`: 同样对 SSR 静态 HTML 字符串使用 `markup.matchAll(/<li data-state="[^"]+">[\s\S]*?<\/li>/g)` 正则提取列表项而非查询 DOM。

### 331. `apps/web/tests/atlas-job-card-content.test.tsx`
- **行数**: `171`
- **被测目标**: `AtlasJobCardContent.tsx` 与 `card-badges.ts`（岗位列表卡片摘要、企业属性徽章与工时标签）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L29, L101, L114, L155`: 夹具硬编码 `"C# 和 ASP.NET Core"` 与上海研发中心。
  - **正面亮点**：`L56-68, L157-161` 罕见地同时覆盖了 `zh` 与 `en` 双语徽章渲染，值得推广到其余纯中文测试。

### 332. `apps/web/tests/atlas-job-detail.test.tsx`
- **行数**: `294`
- **被测目标**: `apps/web/src/components/atlas/AtlasJobDetail.tsx`（岗位详情抽屉、多办公地点展示、工时摘录与外部核验链接）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L12-24`: 顶层覆盖 `globalThis` 并抹空 `.css` 导入。
  - `L89, L196, L270`: 硬编码中文劳动条件（`周末双休`）与 `上海研发中心` 夹具。

### 333. `apps/web/tests/atlas-legacy-fetch.ts`
- **行数**: `13`
- **被测目标**: 无（测试辅助桩模块 `mockLegacyAtlasFetch`）。
- **运行器纳入状态**: `TEST_HELPER`（非 `.test.*`，被 **12 个测试文件**导入）。
- **架构与测试质量隐患（精确 1-based 行号）**:
  - `L1-13`: 拦截所有以 `/api/v1/atlas/browse` 结尾的请求强制返回 `HTTP 404`，使调用方退回旧版 `/api/v1/dataset/export`。该辅助函数的泛滥导致 12 个核心 Atlas UI 测试套件集体停留在旧协议兼容层，未能检验生产默认启用之 `browse` 接口契约。

### 334. `apps/web/tests/atlas-live-harvest-results.test.tsx`
- **行数**: `129`
- **被测目标**: `AtlasLiveHarvestResults.tsx` 与 `AtlasHarvestProgress.tsx` 实时采集流卡片展示。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L19-20, L106`: 硬编码 `51job.com/shanghai` 与 `BOSS直聘` 平台夹具。

### 335. `apps/web/tests/atlas-live-harvest-view.test.ts`
- **行数**: `334`
- **被测目标**: `live-harvest-view.ts`（实时采集记录去重、区域过滤与坐标映射）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L20-30, L56-59, L65, L114-131, L229`: 全篇绑定 `51JOB` 上海链接、`BOSS直聘`、`猎聘`、`C#/.NET` 关键词及上海浦东行政码（`310115`、`CN-SH`）。

### 336. `apps/web/tests/atlas-local-opportunities.test.tsx`
- **行数**: `137`
- **被测目标**: `apps/web/src/components/atlas/local-opportunities.ts`（Atlas 岗位向本地机会库 `OpportunityInput` 转换）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L1-5`: 纯数据映射函数测试，无 JSX/DOM 却使用 `.test.tsx` 后缀。
  - `L13-16, L23, L74-93`: 硬编码上海、`51JOB`/`BOSS直聘`/`猎聘` 及将 `CN/HK/MO/TW` 固定划为 `domestic` 的单区域规则。

### 337. `apps/web/tests/atlas-location-confirmation.test.tsx`
- **行数**: `317`
- **被测目标**: `apps/web/src/components/atlas/AtlasLocationConfirmation.tsx`（省市区三级联动人工确认办公区域与撤销流程）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L14`: 依赖 `atlas-legacy-fetch.ts` 走旧版快照导出协议。
  - `L25-28, L83-86`: 定义 `selectShanghai()` 辅助函数硬编码 `31` / `3101` / `310115`（上海市浦东新区）中国行政区划字典，未覆盖海外国家/州省确认分支。

### 338. `apps/web/tests/atlas-map-controls-layout.test.ts`
- **行数**: `92`
- **被测目标**: `AtlasMapToolbar.tsx` 关联样式表 `atlas.css`、`atlas-experience.css`、`map-interactions.css`。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L27-37, L46`: **脱离真实组件的假阳性样式测试**——不渲染 `AtlasMapToolbar` 组件而是手写一段静态 HTML 骨架（`L31` 含 `"全市：上海市"`），再读取 HappyDOM `getComputedStyle`；一旦真实组件 JSX 类名调整或发生 Flex 换行挤压，该测试完全无法感知（HappyDOM 不计算真实盒模型碰撞）。

### 339. `apps/web/tests/atlas-map-density.test.ts`
- **行数**: `49`
- **被测目标**: `atlas.css`、`atlas-experience.css`、`map3d/map3d.css` 控件尺寸与紧凑密度规则。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L20-26`: 与 `#38` 相同，手写脱离真实 `AtlasMapViewport` 的静态 HTML 字符串配合 HappyDOM `getComputedStyle`，属于典型低保真伪布局测试（应合并入 Playwright 真实视口几何测试）。

### 340. `apps/web/tests/atlas-map-focus.test.tsx`
- **行数**: `192`
- **被测目标**: `apps/web/src/components/atlas/map-focus.ts`（岗位办公点聚焦优先级、城市参考点回退与多地址拆分）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L1-6`: 无 JSX 渲染却命名为 `.test.tsx`（仅 `L154, L171` 创建局部 HappyDOM `Window` 测试 URL hash/storage）。
  - `L16-19, L173-185`: 聚焦与地址切分夹具硬编码上海及 `腾讯北京总部大楼`。

### 341. `apps/web/tests/atlas-map-frame.test.tsx`
- **行数**: `55`
- **被测目标**: `map-frame.ts` 与 `prototypes/map-performance.ts`（视野包围盒计算与聚合桶视口裁剪）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L1-4`: 纯几何数学测试却命名为 `.test.tsx`；`L17-25, L36-39` 仅用上海（`CN-SH`、`pudong`、`songjiang`）点位验证包围盒。

### 342. `apps/web/tests/atlas-map-performance.test.tsx`
- **行数**: `263`
- **被测目标**: `prototypes/map-performance.ts` 与 `address-format.ts`（地图几何指纹缓存、地址门牌提取与比例尺更新节流）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L1-5`: 无 JSX/DOM 却使用 `.test.tsx` 后缀。
  - `L246-263`: **Mock 第三方库私有内部方法**——构造 `{ _onMove: () => ... }` 假对象测试比例尺节流器对 MapLibre `ScaleControl` 私有方法 `_onMove` 的劫持，升级 `maplibre-gl` 内部重命名时测试仍绿但生产崩溃。
  - `L83-86, L119, L150-220`: 门牌与园区解析全量围绕中国地址格式（`浦东新区科苑路 399 号`、`腾讯北京总部大楼`、`阿里巴巴西溪园区`）。

### 343. `apps/web/tests/atlas-map-reference-client.test.tsx`
- **行数**: `61`
- **被测目标**: `service-client.ts`（`mapReferences` 城市级地理参考点流式读取与 404 降级）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L1-5`: 无 JSX/DOM 却使用 `.test.tsx` 后缀；`L60` 错误断言匹配中文正则。

### 344. `apps/web/tests/atlas-map-references-state.test.tsx`
- **行数**: `169`
- **被测目标**: `apps/web/src/components/atlas/use-atlas-map-references.ts`（城市参考点拉取、快照修订号对齐与过期丢弃 Hook）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L11`: 导入 `atlas-legacy-fetch.ts`。
  - `L28-31`: 使用 `delay(5)` 真时钟轮询状态更新；`L133` 硬编码 `"上海"`。

### 345. `apps/web/tests/atlas-map-renderer.test.tsx`
- **行数**: `1,589`
- **被测目标**: `apps/web/src/components/atlas/prototypes/MapLibrePrototype.tsx`、`maplibre-styles.ts` 及 5 个关联 CSS 文件。
- **运行器纳入状态**: `ACTIVE_TEST`（Batch 7 第二大测试单文件）。
- **大文件拆分方案（>=600 行具象拆解，目标单文件 <=420 行）**:
  1. `apps/web/tests/helpers/synthetic-maplibre-harness.ts`（~120 行）：抽离 `L11-112` 的 `SyntheticMap`、`SyntheticMarker`、HappyDOM 初始化与 `maplibre-gl` 模块拦截钩子。
  2. `apps/web/tests/atlas-map-renderer-camera-and-picking.test.tsx`（~380 行）：迁出 `L113-303` 的 Cesium 相机视角交接、`ResizeObserver` 尺寸自适应、同址多企叠栈菜单、56px 触控命中排序与 2D/3D 切换测试。
  3. `apps/web/tests/atlas-map-renderer-basemap-and-terrain.test.tsx`（~390 行）：迁出 `L420-689, L1269-1374` 的 3D 建筑挤压图层、高度色阶、湿地/绿地纹理填充、懒加载卫星图与倾斜态 Terrarium DEM 地形开关测试。
  4. `apps/web/tests/atlas-map-renderer-geolocation-and-radar.test.tsx`（~420 行）：迁出 `L690-1267` 的浏览器/IP/macOS CoreLocation 混合定位、街道正向搜索、地图选点逆地理编码与周边企业雷达气泡测试。
  5. `apps/web/tests/atlas-map-renderer-interaction-perf.test.tsx`（~320 行）：迁出 `L305-418, L1376-1589` 的零 React 重绘缩放 HUD、Retina DPR 拖拽稳定性及滚轮/触控板捏合手势预分类测试。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L104`: 手工调用 `ts.transpileModule(readFileSync(...))` 编译组件源码绕过构建管线。
  - `L420-441`: 脆弱源码正则反模式——直接 `readFileSync` 读取 `MapLibrePrototype.tsx` 与 5 个 CSS 文件匹配字符串片段。
  - **`L495, L563, L580`（未受 `tsc` 保护的静默无效 Props）**: 向 `MapLibrePrototype` 传入根本不存在的顶层属性 `view: "3d"`（真实 `AtlasPrototypeProps` 契约为 `visual: { viewMode: "spatial" }`），因 `tsconfig.json` 排除了 `tests/` 而从未报错！
  - `L15-70`: `SyntheticMap` 从未模拟 `webglcontextlost`/`webglcontextrestored`，也未覆盖异步 `props.geometry` 晚于 `buckets` 到达的场景，直接漏检 `MapLibrePrototype.tsx:3188-3193` 依赖项缺失 Bug。
  - `L1343`: 显式断言同时存在 `basemap:terrain` 与 `basemap:hillshade-dem` 两个重复 DEM 数据源，把双倍高程瓦片请求缺陷固化为测试预期。
  - `L1501-1547`: 直接构造并断言 MapLibre 私有内部属性 `scrollZoom._type`、`_lastWheelEventTime`、`_timeout`。
  - `L844, L989-1007`: 硬编码 `bilibili-ip`、`macos`/`corelocation` 专属字段与上海街道地址。
  - `L1350, L1357, L1427, L1438, L1542`: 多处真实 `setTimeout` 硬睡累计达 `1,070ms`。

### 346. `apps/web/tests/atlas-map-toolbar.test.tsx`
- **行数**: `67`
- **被测目标**: `apps/web/src/components/atlas/AtlasMapToolbar.tsx`（地图顶部浮动搜索、视角切换与定位工具条）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L9-16`: 模块顶层直接污染 `globalThis` 挂载 HappyDOM。
  - `L37-39, L52`: 控件选择器硬编码中文 ARIA 标签（`切换地图视角` 等），缺乏英文 locale 对称验证。

### 347. `apps/web/tests/atlas-map-viewport.test.tsx`
- **行数**: `76`
- **被测目标**: `apps/web/src/components/atlas/AtlasMapViewport.tsx`（MapLibre 2D/2.5D 与 Cesium 3D 懒加载容器切换）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L18-22`: 通过 `registerHooks` 与 `globalThis.__atlasWorkMapProps` / `__atlasCesiumFactory` 完全桩掉底层两个地图引擎，仅验证 Props 透传而未覆盖懒加载 chunk 失败降级分支。

### 348. `apps/web/tests/atlas-module-recovery.test.tsx`
- **行数**: `298`
- **被测目标**: `RecoverableModule.tsx`、`module-recovery.ts`、`App.tsx` 与 `vite.config.ts`（动态模块 chunk 加载失败恢复、本地诊断导出与预构建排除策略）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - **`L37-79`（严重 AST + 源码字符串耦合反模式）**: 使用 `ts.createSourceFile` 解析 `App.tsx` 源码寻找 `if (page === "atlas") setAtlasInitialized(true)` 精确语法树形态，并用正则扫描 `App.tsx` 与 `AtlasWorkspace.tsx` 的 JSX 标签字符串；任何等价的自定义 Hook 抽离或条件表达式重构都会直接导致测试误报失败。
  - `L290-298`: 不导入 `vite.config.ts` 配置对象，而是 `readFileSync` 对源码跑 `/exclude:\s*\[([\s\S]*?)\]/` 正则断言。

### 349. `apps/web/tests/atlas-office-address-client.test.tsx`
- **行数**: `99`
- **被测目标**: `service-client.ts`（办公地址候选查询、预览、CAS 确认与撤销接口客户端）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L1-6`: 无 JSX/DOM 却使用 `.test.tsx` 后缀；对 `expectedRevision`、幂等键与 Zod 响应校验覆盖完整。

### 350. `apps/web/tests/atlas-office-address-confirmation.test.tsx`
- **行数**: `328`
- **被测目标**: `apps/web/src/components/atlas/AtlasOfficeAddressConfirmation.tsx`（人工核对办公点门牌与 WGS84 坐标确认抽屉）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L10-19`: 顶层覆盖 `globalThis` 并用 `registerHooks` 抹空 `.css`。
  - `L122, L130, L141`: 夹具硬编码 `"Shanghai"` 城市上下文。

### 351. `apps/web/tests/atlas-office-address-integration.test.tsx`
- **行数**: `147`
- **被测目标**: `AtlasOfficeAddressConfirmation.tsx` 与真实本地 SQLite `job-service` 联合确认/撤销往返。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L7-12`: 跨应用直接相对导入 `../../job-service/src/{application,http,repository,projection,browse-contract}.ts`。
  - `L33-38, L107`: 硬编码上海办公点夹具；`L58-64` 使用 `setTimeout(5)` 忙轮询等待异步渲染。

### 352. `apps/web/tests/atlas-office-reverse-lookup.test.ts`
- **行数**: `786`
- **被测目标**: `apps/web/server/office-reverse-lookup.ts` 与 `src/components/atlas/reverse-office-lookup.ts`（四级办公地址反查、地理编码评分、熔断器与两阶段确认）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **大文件拆分方案（>=600 行具象拆解，目标单文件 <=360 行）**:
  1. `apps/web/tests/atlas-office-reverse-lookup-parsers.test.ts`（~220 行）：迁出 `L30-86, L459-463, L536-619` 的地点提示清洗、匿名占位公司名过滤（如“某大型互联网公司”）、OSM 查询构建、BOSS/前程无忧/智联 HTML 地址抽取与已知同企办公点聚合测试。
  2. `apps/web/tests/atlas-office-reverse-lookup-tiers.test.ts`（~360 行）：迁出 `L88-290, L464-534, L620-786` 的 Tier 1–4 优先级判定、高德 AMap 熔断降级及商超门店/地铁站假阳性 POI 剔除测试。
  3. `apps/web/tests/atlas-office-reverse-lookup-e2e.test.ts`（~210 行）：迁出 `L292-457` 的 `BETTERME_DESKTOP_DATA` 路径解析与真实 SQLite `job-service` 两步确认闭环测试。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L7-9`: 跨应用导入 `../../job-service/src/*` 内部实现。
  - `L294-301, L451-455`: 直接修改进程级 `process.env.BETTERME_DESKTOP_DATA` 与 `BETTERME_JOB_DATA_DIR`，若文件内开启并发子测试易互相污染。
  - `L186-193`: 硬编码依赖 `cn.bing.com` HTML 搜索结果页 DOM 选择器（`ol#b_results > li.b_algo`），且街道门牌规则全量针对中文路名（`浦东新区张江`、`米哈游`、`腾讯`）。

### 353. `apps/web/tests/atlas-pane-layout.test.tsx`
- **行数**: `84`
- **被测目标**: `apps/web/src/components/atlas/use-atlas-pane-layout.ts`（分栏拖拽宽度计算与本地持久化）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L27-29`: 直接覆写 HappyDOM 全局原型 `dom.HTMLElement.prototype.getBoundingClientRect` 模拟固定容器宽度。

### 354. `apps/web/tests/atlas-presentation.test.tsx`
- **行数**: `173`
- **被测目标**: `presentation.ts` 与 `dataset-index.ts`（相对日期格式化、薪资区间展示与 WeakMap 索引缓存）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L1-6`: 纯函数测试却命名为 `.test.tsx`；`L9` 辅助函数默认时区硬编码 `"Asia/Shanghai"`；但 `L50-67, L142-173` 对闰年边界、跨时区日历日与 WeakMap 引用缓存的断言质量扎实。

### 355. `apps/web/tests/atlas-preview.test.ts`
- **行数**: `34`
- **被测目标**: `apps/web/server/atlas-preview.ts`（预览票据与本地回环 Origin 白名单校验）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L8`: 包含 `v0.build` 预览源测试夹具；对跨域与伪造票据拒绝断言清晰。

### 356. `apps/web/tests/atlas-query-index-scale.test.ts`
- **行数**: `65`
- **被测目标**: `@better-me/opportunities` 的 `createJobQueryIndex` 15,000 条岗位倒排索引吞吐与归一化次数。
- **运行器纳入状态**: `ACTIVE_TEST (SKIPPED_BY_DEFAULT)`（`L10-11` 全文件 `{ skip: process.env.BETTER_ME_SCALE_BENCH !== "1" }`，常规 `pnpm test` 零断言执行）。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L4`: 跨应用导入 `../../job-service/tests/synthetic-atlas.ts`；`L15` 硬编码 `"C#"`。
  - `L51-55`: 在异步查询期间直接猴子补丁改写全局内置原型 `String.prototype.normalize` 计数调用次数。

### 357. `apps/web/tests/atlas-query-index.test.ts`
- **行数**: `33`
- **被测目标**: `atlas/client.ts`（`queryAtlasPageDirect` 复用预构建查询索引避免重复 Unicode 归一化）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L4`: 跨应用导入 `../../job-service/tests/synthetic-atlas.ts`。
  - `L12-31`: 直接覆写全局 `String.prototype.normalize` 原型，若测试抛错早退且未在 `finally` 恢复会污染同进程后续测试（虽用了 `try/finally`，但并发异步任务仍会混入计数）。

### 358. `apps/web/tests/atlas-readability.test.ts`
- **行数**: `151`
- **被测目标**: `apps/web/src/components/atlas/atlas-readability.css` 对比度与字号补丁层叠表。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L15-32`: 手写脱离真实 React 组件的静态 HTML 字符串在 HappyDOM 中测 `getComputedStyle`，组件真实 DOM 结构演进后该夹具极易失同步。
  - `L107-116`: `readFileSync` 读取 `atlas-readability.css` 用正则 `/(?:^|})\s*([^@{}]+)\{/g` 手工切分 CSS 选择器（若属性值或注释含 `{` / `}` 即解析错乱）。

### 359. `apps/web/tests/atlas-reconciliation-client.test.tsx`
- **行数**: `233`
- **被测目标**: `service-client.ts`（重复企业/岗位合并对账预览、执行与重放接口客户端）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L1-6`: 无 JSX/DOM 却使用 `.test.tsx` 后缀；对 Zod Schema 强校验、不变量违例拒绝与幂等重放断言严密。

### 360. `apps/web/tests/atlas-reconciliation-panel.test.tsx`
- **行数**: `178`
- **被测目标**: `apps/web/src/components/atlas/AtlasReconciliationPanel.tsx`（数据对账与合并审批面板）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L12`: 依赖 `atlas-legacy-fetch.ts`。
  - **`L72`（HappyDOM 原型链张冠李戴 Bug）**: `const prototype = entry.tagName === "TEXTAREA" ? dom.HTMLTextAreaElement.prototype : dom.HTMLSelectElement.prototype;`——当传入 `<input>` 元素时，错误取出 `HTMLSelectElement.prototype` 的 `value` setter 强行 `.call(entry, value)`，仅因 HappyDOM 内部未做严格 WebIDL Brand Check 才侥幸未抛 `TypeError: Illegal invocation`（在真实浏览器或 jsdom 中必崩），且因 `tsconfig.json` 未覆盖测试文件未被静态拦截。

### 361. `apps/web/tests/atlas-resume-discovery.test.tsx`
- **行数**: `602`
- **被测目标**: `AtlasResumeDiscovery.tsx` 与 `packages/source-adapters/src/career-discovery.ts`（按当前简历检索企业官方招聘页、ATS 看板与精品外企观察池）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **大文件拆分方案（>=600 行具象拆解，目标单文件 <=340 行）**:
  1. `apps/web/tests/atlas-resume-discovery-search.test.tsx`（~340 行）：迁出 `L50-167, L227-429, L557-602` 的简历词条提取检索、多轮分页续跑/暂停、HTTP 429 与 `nextRetryAt` 冷却提示、`扩大到全国` 区域放宽、主技能栈保留及 `Fake-IP` 代理环境异常诊断测试。
  2. `apps/web/tests/atlas-resume-discovery-ats-and-watchlist.test.tsx`（~270 行）：迁出 `L169-225, L431-555` 的 Greenhouse 官方看板审核启用、精品雇主与 `隐藏硬卡学历岗位` 过滤开关、一键保存收藏并跳转 JD 匹配、以及 `BoutiqueWatchlistPanel` 自定义看板探测测试。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L6`: 绕过包边界相对导入 `../../../packages/source-adapters/src/career-discovery.ts`。
  - **`L42, L63, L335-351, L399-410, L424, L451, L536`（高度个人化求职画像耦合）**: 全方位固化作者个人求职偏好——`C#/.NET/Vue/Python`、`上海市`、`preferForeignEmployer`、`preferLowTravel`、`preferBoutiqueEmployer`、`avoidStrictDegree`（过滤“全日制统招本科”）、Clash `Fake-IP` 提示以及特定工业/外企名录正则 `/Konecranes|Solidigm|Miltenyi/`。

### 362. `apps/web/tests/atlas-reviewed-card-import.test.tsx`
- **行数**: `427`
- **被测目标**: `AtlasReviewedCardImport.tsx` 与 `AtlasLocationConfirmation.tsx`（人工审阅后的招聘平台卡片导入与地点核验）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L25, L41-43, L103-106, L116-122`: 硬编码 `liepin.com` (`key=C%23`)、`Synthetic C# Engineer` 与 `selectShanghai()`（`31/3101/310115` 浦东新区）。

### 363. `apps/web/tests/atlas-search-plan.test.ts`
- **行数**: `43`
- **被测目标**: `apps/web/src/components/atlas/atlas-search-plan.ts`（平台多商圈拆分检索计划生成）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L7, L11-29, L33-40`: 仅覆盖上海浦东（`31/3101/310115`、`cn-shanghai`）、`西门子`、`C#` 与 `boss` 多商圈策略，未覆盖全球非中国区域检索计划。

### 364. `apps/web/tests/atlas-search-progress-ui.test.tsx`
- **行数**: `115`
- **被测目标**: `apps/web/src/components/atlas/AtlasSearchProgress.tsx`（检索进度条、不确定态、部分成功与限流提示）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L8-17`: 顶层覆盖 `globalThis` 并抹空 `.css`；状态语义与 `role="status"` / `aria-busy` 断言清晰。

### 365. `apps/web/tests/atlas-service-client.test.tsx`
- **行数**: `124`
- **被测目标**: `apps/web/src/components/atlas/service-client.ts` 基础请求封装与任务触发。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L1-6`: 无 JSX/DOM 却使用 `.test.tsx` 后缀；`L10, L117` 夹具使用 `"上海"` / `"automation Shanghai"`。

### 366. `apps/web/tests/atlas-settings-dialog.test.tsx`
- **行数**: `133`
- **被测目标**: `apps/web/src/components/atlas/AtlasSettingsDialog.tsx`（设置模态框焦点归还、IME 输入法合成态 Escape 保护与遮罩点击关闭）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L29`: 为绕过 HappyDOM 零几何限制手工桩定 `getBoundingClientRect`；键盘无障碍与 IME `isComposing` 边界覆盖优秀。

### 367. `apps/web/tests/atlas-snapshot-sync-scale.test.ts`
- **行数**: `112`
- **被测目标**: `compute-client.ts` 与 `job-service` 在 5,000 / 15,000 岗位规模下的增量 Delta 同步性能。
- **运行器纳入状态**: `ACTIVE_TEST (SKIPPED_BY_DEFAULT)`（`L13` 全文件绑定 `BETTER_ME_SCALE_BENCH !== "1"` 跳过，常规单测零执行）。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L6-9`: 跨应用导入 `../../job-service/src/*` 与 `synthetic-atlas.ts`；`L54, L74, L103` 硬编码 `"C#"`。

### 368. `apps/web/tests/atlas-snapshot-sync.test.ts`
- **行数**: `280`
- **被测目标**: `snapshot-sync.ts` 与 `compute-client.ts`（快照修订号对齐、增量合并、断线回退全量基线）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L4, L9-11`: 跨应用穿透导入 `../../job-service/src/{browse,dataset-sync-contract,repository}.ts` 及 `tests/synthetic-atlas.ts`；`L54` 硬编码 `"C#"`。

### 369. `apps/web/tests/atlas-source-candidate-review.test.tsx`
- **行数**: `209`
- **被测目标**: `apps/web/src/components/atlas/AtlasSourceCandidateReview.tsx`（待确认外部岗位源候选审阅与导入）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L29, L36, L76, L96-99`: 硬编码 `"C#"` 与 `"深圳 · 南山区"` / `"上海"` 夹具。

### 370. `apps/web/tests/atlas-source-catalog.test.tsx`
- **行数**: `132`
- **被测目标**: `source-catalog.ts` 与 `SourceCatalogPanel.tsx`（预置招聘源目录与一键源包安装）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L10, L27-30, L93-131`: 硬编码 `BoschGroup` (`CN`)、`C#/.NET` 及 `CHINA_MNC_PACK_TAG`（`在华外企精选 (14/15)`、`上海/北京/深圳/苏州/杭州/成都`、`Remote-APAC`）。

### 371. `apps/web/tests/atlas-sources-panel.test.tsx`
- **行数**: `264`
- **被测目标**: `apps/web/src/components/atlas/AtlasSourcesPanel.tsx`（数据源管理、启停刷新与外企源包批量添加）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L12`: 导入 `atlas-legacy-fetch.ts` 屏蔽生产 `browse` 协议。
  - `L29-32`: 使用 `delay(10)` 真时钟轮询；`L127, L167, L189-216` 硬编码 `"自动化"`、`"上海"` 与 `在华外企精选`。

### 372. `apps/web/tests/atlas-toolbar-menu.test.tsx`
- **行数**: `131`
- **被测目标**: `apps/web/src/components/atlas/AtlasToolbarMenu.tsx`（地图工具栏折叠菜单键盘焦点、外部点击关闭与卸载事件解绑）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L8-16`: 顶层 `globalThis` HappyDOM 挂载；组件卸载后全局监听器零残留的断言设计严谨。

### 373. `apps/web/tests/atlas-user-location.test.ts`
- **行数**: `629`
- **被测目标**: `prototypes/user-location.ts` 与 `nearby-company-radar.ts`（用户定位坐标校验、精度圆生成、多通道定位回退与周边企业雷达匹配）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **大文件拆分方案（>=600 行具象拆解，目标单文件 <=230 行）**:
  1. `apps/web/tests/atlas-user-location-fix-and-marker.test.ts`（~220 行）：迁出 `L28-131, L184-208` 的经纬度合法性校验、测地线精度圈多边形、GeoJSON 构造与 DOM 定位蓝点渲染测试。
  2. `apps/web/tests/atlas-user-location-clients.test.ts`（~230 行）：迁出 `L133-182, L210-446` 的浏览器高精度→低精度二阶段定位回退、`/api/network/geolocate`（IP 与 macOS CoreLocation）、逆地理编码及街道搜索客户端测试。
  3. `apps/web/tests/atlas-nearby-company-radar.test.ts`（~195 行）：迁出 `L448-629` 的 `requestNearbyCompanies`、`enrichNearbyCompaniesWithIndex` 与 `findNearbyIndexedOfficeBuckets` 雷达富化测试。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - **`L487-523, L539-594`（滥用 `as any` 绕过领域契约）**: 多处构造不完整对象（如 `evidence: [{}]`、缺省必填字段的 `AtlasDataset` 和 `MapBucket[]`）并强转 `as any`，因测试未纳入 `tsc` 而掩盖了 Schema 漂移风险。
  - `L287-400, L565-628`: 硬编码 macOS 专属字段（`source: "macos"`、`coreLocationStatus`）与上海闵行/静安街道（`紫星路88号`、`南京西路 1266号`、`江川东路`）。

### 374. `apps/web/tests/atlas-view-controls.test.tsx`
- **行数**: `73`
- **被测目标**: `AtlasViewControls.tsx` 与 `atlas-spatial.css`（2D 平面 / 3D 空间视角切换器）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L63-73`: `readFileSync` 读取 `atlas-spatial.css` 跑 `/transition:\s*transform 200ms var\(--atelier-ease/` 源码正则。

### 375. `apps/web/tests/atlas-workbench-layout.test.ts`
- **行数**: `53`
- **被测目标**: `apps/web/src/components/atlas/workbench-layout.ts`（工作台多栏宽度比例夹紧、折叠与顺序重排纯函数）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - 纯函数无副作用单元测试，边界值与不变量断言干净紧凑，无明显缺陷。

### 376. `apps/web/tests/atlas-workbench.test.tsx`
- **行数**: `296`
- **被测目标**: `apps/web/src/components/atlas/AtlasWorkbench.tsx`（多栏可拖拽分隔条、键盘微调宽度与面板顺序切换容器）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L49-60`: 通过合成 `DOMRect` 测试拖拽与键盘 `ArrowLeft/Right` 缩放；交互行为覆盖扎实。

### 377. `apps/web/tests/atlas-workspace.test.tsx`
- **行数**: `2,417`
- **被测目标**: `apps/web/src/components/AtlasWorkspace.tsx`（岗位地图顶层大泥球工作台集成测试）。
- **运行器纳入状态**: `ACTIVE_TEST`（**Batch 7 体积最大单文件，达 600 行上限的 4.03 倍**）。
- **大文件拆分方案（>=600 行具象拆解，目标单文件 <=480 行）**:
  1. `apps/web/tests/helpers/atlas-workspace-harness.ts`（~220 行）：抽离 `L21-108, L162-313` 的 HappyDOM 环境、子组件探针（`MapProbe`、`DetailProbe`、`OfficeProbe`、`SourcesProbe`）、`recoveryIO`、`installWorkspaceFetch`、`render` 与 `flush` 工具。
  2. `apps/web/tests/atlas-workspace-baseline-and-filters.test.tsx`（~440 行）：迁出 `L109-161, L315-610, L2024-2130` 的首屏渐进基线前缀展示、连接设置弹窗、刷新失败保留当前视图、省市区三级联动筛选、企业实控人国别过滤、简历预填词条芯片与近 3 天发布时间筛选测试。
  3. `apps/web/tests/atlas-workspace-map-and-office-focus.test.tsx`（~460 行）：迁出 `L274-289, L611-940, L1674-1861, L2253-2323` 的一岗多址选择器、后台快照刷新保持当前页码、跨页已确认办公点复检、区域确认撤销、城市参考点分布、临时地理编码候选及周边企业雷达 POI 联动测试。
  4. `apps/web/tests/atlas-workspace-collection-and-harvest.test.tsx`（~480 行）：迁出 `L941-1578, L1863-1914, L2131-2251` 的后台补全单调修订号保护、AI 关键词穿透横幅、SSE 实时采集断点续传/停止/市场范围变更失效、多源聚合同步 CAS 重试、按距离排序采集及官方+登录门控混合采集测试。
  5. `apps/web/tests/atlas-workspace-workbench-and-batch.test.tsx`（~410 行）：迁出 `L1580-1673, L1916-2022, L2325-2417` 的三栏内联详情、响应式 `1000/750/390px` 断点激活、滚动裁剪视口 `scrollIntoView`、单双击竞态取消、批量地址复核第三栏生命周期以及 `在华外企`/`可远程 APAC`/`海外岗位` 快捷视图测试。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - **`L87-101, L236`（致命生产协议盲区）**: 使用 `registerHooks` 拦截模块加载，不仅把 `MapLibrePrototype`、`AtlasSourcesPanel`、`AtlasJobDetail`、`AtlasOfficeAddressConfirmation`、`harvest-journal` 全部替换为假探针，还在 `L94` **将 `readAtlasBrowseSnapshot` 强行重绑定为旧版 `readAtlasSnapshot`**，配合 `L236` 的 `mockLegacyAtlasFetch` 将 `/api/v1/atlas/browse` 全部打回 `404`——导致 **`AtlasWorkspace.tsx` 生产默认使用的 `browse` 轻量列表 + 按需 `detail` 协议在这 2,417 行主测试中被 100% 架空**！
  - `L16`: 跨应用导入 `../../job-service/tests/synthetic-atlas.ts`。
  - `L162-168`: `flush` 与等待辅助函数依赖真实 `delay(20)` 循环轮询，拖慢整套集成测试耗时。
  - `L134, L224, L356, L379, L394, L961, L1047, L1342, L1369`: 密集硬编码 `"C#"` / `"ASP.NET Core"`、上海浦东（`31/3101/310115`）、`在华外企` 与 `猎聘`。

### 378. `apps/web/tests/ats-diagnostics.test.ts`
- **行数**: `104`
- **被测目标**: `apps/web/src/lib/ats-diagnostics.ts`（中英文简历 ATS 解析友好度诊断评分与英文专项检查清单）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - 纯函数断言清晰，覆盖双语联系方式、章节完整度与 `buildEnglishAtsChecklist` 各项扣分条件。

### 379. `apps/web/tests/ats-english-preset.test.tsx`
- **行数**: `283`
- **被测目标**: `lib/ats-english-preset.ts`、`ResumeStudioHeader.tsx`、`ResumeDesignPanel.tsx` 与 `ResumePreview.tsx`（一键切换美式单栏无照片英文 ATS 预设及状态恢复）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L7-11`: `registerHooks` 将所有 `.css` 抹空为空字符串，使打印态 `@media print` 与 `.no-print` 真实视觉隐藏行为无法在此测试中受检。
  - `L150`: 默认 LLM 配置夹具硬编码 `provider: "deepseek"`。

### 380. `apps/web/tests/claim-ownership-selector.test.tsx`
- **行数**: `116`
- **被测目标**: `apps/web/src/components/ClaimOwnershipSelector.tsx`（简历要点个人贡献归属切换器：独立负责 / 核心参与 / 团队背景）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - **`L10-27`（全局环境污染未还原）**: 模块顶层直接把 HappyDOM 对象写入 `globalThis.{window,document,navigator,...}`，且文件内没有记录原始属性描述符，在 `after()` 中也未还原 `globalThis`。

### 381. `apps/web/tests/job-atlas-paths.test.ts`
- **行数**: `27`
- **被测目标**: `apps/web/server/job-atlas-paths.ts`（macOS / Windows / Linux 默认数据目录与环境变量覆盖解析）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - 纯函数跨平台路径断言简洁准确，覆盖 `darwin`、`win32`、`linux` 与 `BETTERME_JOB_DATA_DIR` 显式覆盖。

### 382. `apps/web/tests/opportunities.test.tsx`
- **行数**: `464`
- **被测目标**: `apps/web/src/lib/opportunities.ts`（本地机会库 CRUD、URL 去重、投递阶段历史、损坏保护恢复、CSV 公式注入防护、简历快照关联、事件复盘与匿名评估样本导出）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L1-16`: 纯领域模型与存储状态机测试，完全不含 JSX 或 DOM，却误用 `.test.tsx` 后缀（应改为 `.test.ts`，并在未来超过 500 行前按 `opportunities-storage` / `opportunities-decisions-and-eval` 拆分）。
  - `L24-28`: `storage()` 直接在 `globalThis.localStorage` 上覆写 `MemoryStorage` 未在 `afterEach` 还原原描述符。
  - **正面亮点**：`L231-241` 对 CSV 公式注入（`=HYPERLINK`、`+1`、`\t@SUM`）转义、`L168-193` 对损坏数据拒绝静默覆盖、以及 `L374-375` 对匿名导出零隐私字段泄漏的断言极为扎实。

### 383. `apps/web/tests/opportunity-decision-source.test.ts`
- **行数**: `65`
- **被测目标**: `lib/opportunity-decision-source.ts` 与 `lib/requirement-evidence.ts`（正式采纳版简历二次回读核验与独立复测证据归集）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - 纯契约与并发身份切换（`identity changed`、`核对期间` 文档变更拒绝）测试，断言严谨。

### 384. `apps/web/tests/opportunity-evaluation.test.ts`
- **行数**: `61`
- **被测目标**: `apps/web/src/lib/opportunity-evaluation.ts`（14 组冻结决策路由基线对比与匿名试点汇总统计）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L40`: 测试执行时无条件调用 `console.log(...)` 向标准输出打印评测摘要噪音。

### 385. `apps/web/tests/opportunity-event-review.test.tsx`
- **行数**: `84`
- **被测目标**: `apps/web/src/components/OpportunityEventReview.tsx`（实际投递动作复盘确认与独立匿名样本授权开关面板）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - **正面范本**：`L11-20, L80-83` 在测试函数内部按需创建局部 HappyDOM `Window`，并在 `finally` 中完整执行 `root.unmount()`、`dom.happyDOM.abort()` 与 `globalThis` 原始描述符还原，无模块顶层全局污染。

### 386. `apps/web/tests/opportunity-harvest-pipeline.test.ts`
- **行数**: `180`
- **被测目标**: `apps/web/server/harvest-pipeline.ts`（`DomainTaxonomyTool`、`SpatialGeocodingTool`、`OpportunityHarvestPipeline`）与 `company-intelligence-catalog.ts`。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L11-14, L89-148, L162-179`: 测试夹具高度聚焦 `"C#"`、`"上海"` 及中国央企/国企/合资企业与上海张江、北京海淀、深圳南山园区。
  - **漏检生产缺陷**：`L87-157` 虽测试了城市/区级诚实中心点，但未测试 `广州市越秀区北京路` 这类路名包含其他城市名时 `company-intelligence-catalog.ts` 的子串误匹配缺陷。

### 387. `apps/web/tests/opportunity-source-panel-ui.test.tsx`
- **行数**: `244`
- **被测目标**: `apps/web/src/components/OpportunitySourcePanel.tsx` 与 `opportunities.css`（Greenhouse / Lever / 腾讯招聘三合一公开官方源拉取与勾选导入面板）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L8-13`: `registerHooks` 抹空 `.css` 导入。
  - `L230-244`: 脆弱源码正则反模式——直接 `readFileSync` 读取 `opportunities.css`，靠注释字符串 `/* ── 7. Public Career Source Panel` 与 `/* Follow-up Queue */` 切片（一旦重排或修改 CSS 注释标题立即断言崩溃），并用正则匹配 `.opportunity-workspace.opportunity-workspace` 双类名选择器。

### 388. `apps/web/tests/opportunity-sources-recency.test.tsx`
- **行数**: `33`
- **被测目标**: `apps/web/server/opportunity-sources.ts`（Greenhouse / Lever 超过 300 条岗位时按最新创建/更新时间截断保留前 300 条）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L1-4`: 纯后端服务函数测试，无 JSX/DOM 却使用 `.test.tsx` 后缀（且可并入 `opportunity-sources.test.ts`）。

### 389. `apps/web/tests/opportunity-sources.test.tsx`
- **行数**: `324`
- **被测目标**: `apps/web/server/opportunity-sources.ts`（Greenhouse / Lever / 腾讯官网 API 抓取、SSRF 防护、流大小限制与同源中间件）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L1-7`: 纯 Node HTTP / 服务端抓取中间件测试，完全无 JSX/DOM 却误命名为 `.test.tsx`。
  - **正面亮点**：`L41-62, L267-324` 对禁止跟随重定向（`redirect: "manual"`）、剥离凭据头、拒绝内网/非官方域名、8MB 响应体流截断取消、以及 `Origin` / `Sec-Fetch-Site` 同源校验的覆盖非常全面。

### 390. `apps/web/tests/preview-follow.test.tsx`
- **行数**: `49`
- **被测目标**: `apps/web/src/lib/preview-follow.ts`（编辑器焦点与滚动锚点同步定位、缩放坐标换算与自适应页宽计算）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L1-6`: 纯数学与属性匹配函数测试，无 JSX/DOM 却使用 `.test.tsx` 后缀；CSS 选择器注入字符精确匹配（`L10` `'claim:abc"]:not(*)'`）与 `NaN`/零高度防抖边界测得很好。

### 391. `apps/web/tests/preview-toolbar.test.tsx`
- **行数**: `289`
- **被测目标**: `apps/web/src/components/ResumePreview.tsx`（预览工具栏抓手拖拽、空格临时平移、导出菜单循环键盘导航、帮助面板互斥、`Element.animate` 模板切换动画取消、`prefers-reduced-motion` 抑制及 `toAtsPlainText` 纯文本剥离）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L9-11`: `registerHooks` 抹空 `.css` 样式表（依赖组件内联状态与 Web Animations API 原型进行独立验证）。
  - `L12-26`: 顶层覆盖 `globalThis`（但在 `L76-82` 的 `after()` 中完整还原了原始属性描述符并关闭 HappyDOM）。
  - **正面标杆**：`L84-289` 对 WAI-ARIA 菜单键盘无障碍（`ArrowUp/Down/Home/End/Escape`）、外部指针焦点保留、快速连续切换模板中断未完成动画防未捕获 Promise 拒绝、`prefers-reduced-motion` 降级及中英双语可访问名称覆盖极其详尽，是全仓 UI 行为单测的质量典范。

### 392. `apps/web/tests/remediation-atlas-domain.test.ts`
- **行数**: `834`
- **被测目标**: 跨模块修复验收合集——覆盖 `company-intelligence-catalog.ts`、`job-working-conditions.ts`、`resume-prefill.ts`、`reverse-office-lookup.ts`、`service-client.ts`、`snapshot-transport.ts`、`harvest-journal-idb.ts`、`preview-origin.ts`、`connection-session.ts`、`background-enrichment-client.ts`。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **大文件拆分方案（>=600 行具象拆解，按领域归口拆分，禁止按修复工单号堆砌大杂烩，目标单文件 <=310 行）**:
  1. `apps/web/tests/atlas-enterprise-and-jd-rules.test.ts`（~235 行）：迁出 `L48-280` 的企业所有制分类（`D-12`）、诚实城市/区级参考坐标无抖动解析、工时“大小周/加班”否定前缀守卫（`D-13a`）及简历预填港澳台/Remote 边界与隐藏经历隔离（`D-13b`）测试。
  2. `apps/web/tests/atlas-reverse-office-idempotency.test.ts`（~270 行）：迁出 `L282-547` 的确定性幂等键构造、Step 1 成功后 Step 2 遇 `409 stale-version` 局部重试不重跑 Step 1、以及本地 SQLite `job-service` 双次确认零重复修订号闭环（`A2`）测试。
  3. `apps/web/tests/atlas-runtime-origin-and-session-auth.test.ts`（~300 行）：迁出 `L549-834` 的 HTTPS 同源/Docker 运行时传输、Worker 环境无 `window` 兼容、`SESSION_AUTH_TOKEN` Cookie 会话鉴权及多租户 `activatePrincipal` 采集日志作用域隔离（`T9` & `Step B`）测试。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - **测试组织反模式**：以历史修复批次代号（`D-12`、`D-13a`、`A2`、`T9`、`Step B`）命名并混装 10 个互不相关模块的回归用例，导致与 `opportunity-harvest-pipeline.test.ts`、`resume-prefill.test.ts`、`atlas-office-reverse-lookup.test.ts` 职责重叠。
  - `L9-11`: 跨应用直接相对导入 `../../job-service/src/{lifecycle,repository,projection}.ts`。

### 393. `apps/web/tests/resume-agent-context.test.tsx`
- **行数**: `208`
- **被测目标**: `apps/web/src/lib/resume-agent-context.ts`（伴侣摘要脱敏、可见经历上下文白名单、精确原文 CAS 提案应用与虚构新数字阻断）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L1-6`: 纯领域逻辑测试，完全不含 JSX 或 DOM，却误用 `.test.tsx` 后缀（应改为 `.test.ts`）。
  - **漏检生产数据丢失缺陷**：虽在 `L84-169` 测试了单条 `applyResumeProposal` 创建 `isolatedFactBase`，但未覆盖同文件中 `compileAndVerifyRefactorPlan`（`resume-agent-context.ts:809-811`）在批量重构时将所有视图的 `isolatedFactBase` 无条件清空为 `undefined` 的破坏性 Bug。
  - **正面亮点**：`L171-208` 对未授权编造新数字（`88%`、`200万`）默认 `novel_numbers` 阻断、补充事实放行与人工显式覆盖的三重分支覆盖严密。

### 394. `apps/web/tests/resume-copilot.test.tsx`
- **行数**: `611`
- **被测目标**: `lib/resume-copilot.ts`、`components/ResumeWritingCopilot.tsx`、`lib/resume-writing-observer.ts`、`components/ProjectUnderstandingPanel.tsx` 与 `services/experience-refine-task-client.ts`。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **大文件拆分方案（>=600 行具象拆解，目标单文件 <=240 行）**:
  1. `apps/web/tests/resume-copilot-rules-and-session.test.ts`（~160 行，纯 Node 无 HappyDOM）：迁出 `L120-134, L179-260, L543-559` 的职责/空泛/重复诊断规则、“仅设计不得升格为实现上线”校验、无证据/虚构数字拒绝、长文本会话持久化与选区补丁重锚定测试。
  2. `apps/web/tests/resume-copilot-annotations-ui.test.tsx`（~235 行）：保留 `L43-119, L354-455, L476-542` 的隔离版本命名空间、多色编号批注导航、选区引用防失焦覆盖、跨批注不串用确认勾选、IME 合成事件抑制、面板折叠保留草稿及撤销采用状态机测试。
  3. `apps/web/tests/resume-copilot-agent-and-project-sync.test.tsx`（~230 行）：迁出 `L136-178, L276-353, L456-475, L560-611` 的 ChatGPT 账号断连禁回退付费 API、`experience_refine` 内核任务账本续跑、岗位任务交接以及生成期间项目理解修订号变更原子失败测试。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L23-33`: 模块顶层注入 HappyDOM 并抹空 `.css`（`L440-446` 又局部 `readFileSync` 将 `resume-writing-copilot.css` 塞入 `<style>` 测 HappyDOM `getComputedStyle`）。
  - `L285, L290, L326, L462, L572, L595`: 多处依赖 `setTimeout(5..20)` 真时钟轮询等待异步内核/项目理解面板更新。
  - `L513`: 硬编码特定本地模型名 `"gemma4:31b-cloud"` 测试云端后缀判断。

### 395. `apps/web/tests/resume-editorial-review-ui.test.tsx`
- **行数**: `61`
- **被测目标**: `ResumeWritingCopilot.tsx` 全篇写作检查报告渲染、画布局部滚动定位与禁止落盘/外发约束。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - **正面范本**：`L8-21, L58-60` 在单测函数内封装局部 HappyDOM 与 `registerHooks`，在 `finally` 中完整注销钩子并还原 `globalThis`；通过合成 `DOMRect` 精准验证只滚局部预览画布而不滚外层 `window`。

### 396. `apps/web/tests/resume-editorial-review.test.ts`
- **行数**: `126`
- **被测目标**: `apps/web/src/lib/resume-editorial-review.ts` 与 `lib/resume-copilot.ts`（开篇重复、全栈前后端失衡、AI 生产落地缺个人动作证据、学历缺失四类全篇审阅规则）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - 纯函数双语（`zh`/`en`）规则矩阵测试，覆盖实习生豁免、隐藏章节不误报、团队背景不冒充个人交付，断言质量高。

### 397. `apps/web/tests/resume-image.test.tsx`
- **行数**: `49`
- **被测目标**: `apps/web/src/lib/resume-image.ts`（头像二进制魔数识别防 SVG 脚本伪装、裁剪框越界校验与并发裁剪竞态取消器）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L1-4`: 纯二进制与异步状态机测试，完全无 JSX/DOM 却命名为 `.test.tsx`（且 `L3` 导入路径写成 `../src/lib/resume-image.js` 混用 `.js` 扩展名）。

### 398. `apps/web/tests/resume-import-json.test.tsx`
- **行数**: `35`
- **被测目标**: `apps/web/src/lib/resume-import-json.ts`（导入复核包、独立 `FactBase` 与整库备份 JSON 兼容解析及畸形元数据拦截）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L1-5`: 纯 JSON 解析单元测试，无 JSX/DOM 却命名为 `.test.tsx`（`L4` 同样混用 `.js` 导入后缀）。

### 399. `apps/web/tests/resume-import-routing.test.ts`
- **行数**: `82`
- **被测目标**: `lib/llm-config.ts`（废弃 Gemini 模型升级）与 `lib/file-parsers.ts`（离线预定义中文 CMap PDF 解析与扫描混排页路由）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L43-52`: 在单测运行期实时调用 `vite.build()` 内存打包 `file-parsers.ts` 并通过 `data:text/javascript;base64,...` 动态导入，虽真实检验了离线内联 CMap 打包产物，但拉长了单测耗时。
  - `L71`: 跨应用读取 `../../agent-host/tests/fixtures/learning/checkpoint-notes-mixed.pdf` 测试夹具。

### 400. `apps/web/tests/resume-job-recommendations-ui.test.tsx`
- **行数**: `169`
- **被测目标**: `apps/web/src/components/ResumeJobRecommendations.tsx`（按简历推荐岗位卡片流式渐进展示、停止保留、陈旧画像提示与安全外链）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L11-16`: 顶层覆盖 `globalThis` 并抹空 `.css`。
  - `L47, L56-57, L104, L156`: 复用 `fixtures/resume-recommendations.ts` 中的 `"RCS 软件工程师"`、`"RCS 物流 Docker"`、`"C#"` 与 `"上海"` 夹具；异步竞态取消与乱序更新屏蔽断言完整。

### 401. `apps/web/tests/resume-job-recommendations.test.ts`
- **行数**: `265`
- **被测目标**: `apps/web/src/lib/resume-job-recommendations.ts`（技能词边界消歧、个人动作 vs 团队/练习归因分类、解释型匹配度权重与增量评分缓存器）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L10-17, L38, L76-99, L183-186`: 夹具围绕 `"C#"`、`".NET"`、`"RCS 物流"` 与 `"上海"`，但也覆盖了 `"Berlin"` (`DE`) 与 Java/JavaScript、C#/C++ 词法边界，纯函数断言扎实。

### 402. `apps/web/tests/resume-job-source.test.ts`
- **行数**: `161`
- **被测目标**: `apps/web/src/lib/resume-job-source.ts`（受限公开岗位索引多路并发查询、慢查询超时不阻塞首屏、跨区回退与私有街道脱敏）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - **漏检生产缓存缺陷**：`L139-148` 测试传入 `{ cacheTtlMs: 120_000 }` 验证命中缓存，但未用假时钟推进超过 `120_000ms` 验证过期失效，因而漏检了 `resume-job-source.ts` 仅将 `cacheTtlMs` 当布尔开关而未实际校验时间戳过期的 Bug，也未测多租户 `ownerId` 切换时的内存缓存串号。

### 403. `apps/web/tests/resume-layout-quick-controls.test.tsx`
- **行数**: `124`
- **被测目标**: `apps/web/src/components/ResumeLayoutQuickControls.tsx`（排版密度预设与“一键压缩到 1 页”自动缩排）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - **`L9-24, L58-61`（全局污染未还原）**: 模块顶层直接覆写 `globalThis.{window,document,requestAnimationFrame,...}`，且 `after()` 仅关闭 `dom.close()`，未恢复原始 `globalThis` 描述符。
  - `L119`: 使用真实 `setTimeout(r, 80)` 等待自动缩排循环；且未断言 `updates.length` 调用次数（漏检 `fitToPages` 同步循环连续触发多达 9 次全量视图保存重绘的性能退化）。

### 404. `apps/web/tests/resume-official-jobs-entry.test.ts`
- **行数**: `138`
- **被测目标**: 简历工作台顶栏“按简历找岗位”完整浏览器端到端链路（切换空白版本隔离、上传离线解析 txt 简历、发起单次官方检索、收录岗位与 390px 窄屏扩圈至全国）。
- **运行器纳入状态**: `ACTIVE_TEST`（**测试分层错位**——被 `scripts/run-unit-tests.mjs` 当作普通 Node 单测并发运行，实则拉起 Vite Dev Server + Playwright 真实无头 Chrome/Edge，超时设为 `120_000ms`）。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L34`: 硬编码 `channel: process.platform === "win32" ? "msedge" : "chrome"`，在仅装有 Playwright 自带 Chromium 而未装系统级商业 Chrome 的 Linux/CI 机器上会直接启动失败。
  - `L17-18, L60-64, L115-117`: 夹具绑定 `"上海市"` 与 `["C#"]` / `["Python", "Vue", "React"]`。

### 405. `apps/web/tests/resume-prefill.test.ts`
- **行数**: `224`
- **被测目标**: `components/atlas/resume-prefill.ts` 与 `lib/resume-discovery-criteria.ts`（从当前激活简历版本提取目标岗位、城市代码、薪资折算与主技能栈）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L171-224`: 与 `remediation-atlas-domain.test.ts:241-280`（`D-13b`）存在高度重复的港澳台锚定、Remote 防误判澳门及隐藏经历隔离断言，合并整理后可消除双份维护。
  - **漏检特权分支**：`L20, L33` 恰好均以 `"C#"` 作为第一技能测试多技能返回，掩盖了 `resume-discovery-criteria.ts:48-49` 仅当首技能为 `C#/.NET` 时才保留多主技能、其余技术栈一律截断为单技能的硬编码偏见。

### 406. `apps/web/tests/resume-print-orphans.test.tsx`
- **行数**: `94`
- **被测目标**: `ResumeTemplate.tsx`、`resume-paper.css` 与 `lib/resume-print.ts`（A4 打印防止经历标题与首条正文孤行分离，以及打印态清除桌面壁纸与毛玻璃背景）。
- **运行器纳入状态**: `ACTIVE_TEST`（**测试分层错位**——在 `node:test` 单测池中连续启动 **2 次** `chromium.launch` 真浏览器并调用 `pdfjs-dist` 解析真实生成的 PDF 字节流，单文件超时 `90s`）。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L29, L72`: 同样硬编码 `channel: "chrome" / "msedge"` 系统浏览器依赖，且两个测试各自独立冷启动/销毁浏览器实例而非复用同一个 `before/after` Browser 实例。
  - **正面亮点**：通过真实 Chromium `page.pdf()` + `pdfjs` 提取分页文本验证 CSS `break-after: avoid` 孤行控制，比任何 DOM Mock 都真实可靠（仅需迁入 `test:e2e` / Playwright 套件并复用 Browser 实例）。

### 407. `apps/web/tests/resume-punctuation-fix.test.tsx`
- **行数**: `167`
- **被测目标**: `ResumeTemplate.tsx`、`@better-me/core` 的 `hasTerminalPunctuation` / `projectedResumeToMarkdown` 以及模板 CSS 行内分隔符抑制。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L12-24, L52-55`: 模块顶层覆写 `globalThis` 未保存/还原原始属性描述符。
  - `L106-115, L140-145`: 脆弱源码正则反模式——用 `fs.readFileSync(path.resolve(process.cwd(), ...))`（不仅对 CSS 选择器空白格式敏感，还隐式耦合了命令行的当前工作目录 `process.cwd()` 必须为仓库根目录）。

### 408. `apps/web/tests/resume-replacement-readback.test.tsx`
- **行数**: `42`
- **被测目标**: `apps/web/src/components/ResumeReplacementEditor.tsx`（岗位定制版简历在父组件完成落盘回读确认前禁止提前暴露“已保存/导出 MD”状态）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L8-10`: `registerHooks` 抹空 `.css`；SSR 静态渲染状态门控断言简洁准确。

### 409. `apps/web/tests/resume-studio-locale-and-tabs.test.tsx`
- **行数**: `557`
- **被测目标**: `ResizableWorkspace.tsx`、`FactEditor.tsx`、`ResumeWritingCopilot.tsx`、`writing-workspace.css` 与 `responsive-workspace.css`（单双栏响应式标签、中英双语编辑同步、伴写批注按语言作用域隔离与跨面板定位高亮）。
- **运行器纳入状态**: `ACTIVE_TEST`（557 行逼近 600 行阈值）。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - **`L180, L185, L195-196, L416, L439, L444, L478, L483, L498, L507`（严重真实雇主与个人履历泄露 / P0 开源脱敏阻断项）**: 测试夹具多达 **11 处**直接硬编码真实上海建筑机器人创业公司中英文名称 **`大界智造`** 与 **`RoboticPlus.AI`**，并在 `L498` 硬编码作者个人完整技术栈串 `"C# / .NET / WPF / Vue / Python / Docker"`！开源前必须全部替换为中性虚构机构名（如 `示例科技 / Example Corp`）。
  - `L89-100`: `readFileSync` 读取 `writing-workspace.css` 与 `responsive-workspace.css`，并用 `responsiveCss.split("@media screen and (max-width: 940px)")` 字符串硬切 CSS 媒体查询块，任何媒体查询条件写法调整（如改用嵌套 `@media (width <= 940px)`）都会直接崩坏。

### 410. `apps/web/tests/resume-theme-docx.test.tsx`
- **行数**: `166`
- **被测目标**: `apps/web/src/lib/docx-export.ts`（主题配色、标题/正文/姓名字体族、章节底纹/边框装饰向真实 OOXML `word/document.xml` & `word/styles.xml` 映射及 XML 属性注入防护）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L1-7`: 纯 Node ZIP/OOXML 解析测试，无 JSX/DOM 却使用 `.test.tsx` 后缀。
  - **正面标杆**：`L8-25, L47-166` 直接解压生成的真实 DOCX ZIP 字节流并结合 `mammoth` 验证 OOXML 节点、无布局表格（`!<w:tbl>`）与恶意 XML 属性注入转义（`"/><w:injected/>`），断言深度极高。

### 411. `apps/web/tests/resume-theme-ui.test.tsx`
- **行数**: `101`
- **被测目标**: `ResumeDesignPanel.tsx`、`ResumeThemePanel.tsx` 与 `ResumeTemplate.tsx`（全量模板 × 主题矩阵渲染、主题切换保留局部排版覆盖与未知主题降级保留）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L7-11`: 顶层挂载 HappyDOM（`L22` 在 `after()` 中完整还原）；`L41-49` 遍历 `RESUME_TEMPLATES × RESUME_THEMES` 笛卡尔积验证事实文本零丢失，覆盖全面。

### 412. `apps/web/tests/resume-translation-dialog.test.tsx`
- **行数**: `218`
- **被测目标**: `apps/web/src/components/ResumeTranslationDialog.tsx`（中译英分步向导、模拟计时器进度阶段、中文残留校验拦截与编辑/撤销世代号 CAS 保护）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - **正面标杆**：`L82-83, L118-125, L134` 规范使用 `t.mock.timers.enable({ apis: ["setInterval"] })` 与 `performance.now` mock 在零墙钟等待下精确测完 2s / 12s 阶段切换与错误暂停后定时器停跳，可直接作为整改 `atlas-harvest-advisor.test.tsx` 等真时钟硬睡文件的参考模板。

### 413. `apps/web/tests/resume-translation.test.ts`
- **行数**: `191`
- **被测目标**: `apps/web/src/lib/resume-translation.ts`（可见缺省英文字段提取、隐私联系方式/未确认指标隔离、数字一致性校验、重复特质重命名与预览锚点映射）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - 纯函数单元测试，对原型污染键名（`"constructor"` `L22`）、乱序响应 ID、篡改数字拒绝与非法 JSON 元组输入均有严密断言。

### 414. `apps/web/tests/resume-views.test.tsx`
- **行数**: `69`
- **被测目标**: `apps/web/src/lib/resume-views.ts`（多版本简历视图增删复制、任务审批回执不可伪造继承、最后一份视图删除保护与 `__proto__`/`constructor` 原型键防碰撞）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L1-6`: 纯不可变数据结构测试，无 JSX/DOM 却命名为 `.test.tsx`；断言本身非常精炼。

### 415. `apps/web/tests/resume-workspace-height.test.ts`
- **行数**: `105`
- **被测目标**: 简历工作台冷启动高度填充、内嵌滚动容器与底部状态栏不溢出布局不变量（加载 `studio.css` 等 5 个真实样式表）。
- **运行器纳入状态**: `ACTIVE_TEST`（**测试分层错位 + 静态骨架漂移风险**——在 `node:test` 单测中拉起真实 Playwright Chrome/Edge，但 `L16-43` 未渲染真实 React `App` / `ResumeStudioPane`，而是手写了一份 25 行静态 HTML 壳层）。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L13`: 硬编码系统 `chrome` / `msedge` channel。
  - `L16-43`: 手写 `<div class="agent-layout">...` 静态 DOM 类名树测试真实 CSS 盒模型，若 `ResumeStudioPane.tsx` 调整包裹层级而未同步修改此 HTML 字符串，测试将继续绿灯但真实页面高度塌陷。

### 416. `apps/web/tests/resume-writing-method.test.ts`
- **行数**: `69`
- **被测目标**: `@better-me/core#resumeWritingMethod`、`lib/resume-copilot.ts` 与 `services/agent-client.ts`（单字段方法论隔离注入、首轮先追问不强改、离线 JD 匹配不把 URL 当正文且不将口头自述升格为已核实证据）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L53, L60`: 夹具使用 `"用 C# 编写文件校验器"` / `"维护 C# 导入工具"`；整体契约与边界断言干净。

### 417. `apps/web/tests/social-login-preview.ts`
- **行数**: `46`
- **被测目标**: 社交登录（OIDC / 模拟 IdP）隔离手工验收开发服务器启动脚本（将 `/` 重写至 `/tests/ui-lab/social-login.html`）。
- **运行器纳入状态**: `ORPHANED_TEST` / `MANUAL_DEV_HARNESS`（文件名不含 `.test.`，未被 `scripts/run-unit-tests.mjs` 纳入；经全仓核查，`package.json` 与 `scripts/` 对其引用数为 **`0`**）。
- **耦合与架构问题（精确 1-based 行号）**:
  - `L10-11, L15`: 跨应用直接相对导入 `../../agent-host/src/server.js` 与 `../../agent-host/tests/fixtures/social-idp.js`，并用 `createRequire` 借用 `agent-host` 的 `@langchain/langgraph` 依赖。应迁入 `apps/web/tests/ui-lab/social-login.server.ts` 并在文档或 `package.json` 中显式登记或清理。

### 418. `apps/web/tests/template-catalog.test.tsx`
- **行数**: `218`
- **被测目标**: `src/components/template-catalog.ts`、`ResumeDesignPanel.tsx`、`templates/licenses/*` 与 `templates/jsonresume-catalog-source.json`（全量模板目录唯一性、开源许可证 `LICENSE`/`NOTICE.md` 齐备性、禁止外链字体/样式表、CC BY-NC-SA 非商用醒目提示及推荐字色显式触发）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - **正面标杆**：`L81-130` 静态遍历全部第三方移植模板强制校验 40 位上游 commit SHA、`LICENSE` 正文条款、无远程 `@import`/`@font-face` 外联请求，以及 `jsonresume-rickosborne` 的 `Noncommercial use only` 界面警示，合规守护价值极高。

### 419. `apps/web/tests/template.test.tsx`
- **行数**: `218`
- **被测目标**: `apps/web/src/components/ResumeTemplate.tsx`（全量 `RESUME_TEMPLATES` 模板事实不丢字、ATS 强制禁头像、章节重排保留预览跟随锚点、目录缩略图 `decorative` 模式去交互化、`<script>` HTML 转义、富文本区间重叠样式及开源署名保留）。
- **运行器纳入状态**: `ACTIVE_TEST`。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - 遍历全部注册模板验证不变量（含 30 段经历 × 12 条长要点尾部字符不截断 `L117-137`），断言全面且无脆弱 Mock。

### 420. `apps/web/tests/fixtures/atlas-compute-harness.ts`
- **行数**: `18`
- **被测目标**: 无（基于 `node:worker_threads` + `tsx/esm/api` 桥接 `createAtlasComputeClient` 的 Node 端 Worker 测试夹具）。
- **运行器纳入状态**: `TEST_HELPER`（被 5 个 `atlas-*.test.ts` 测试文件及仓库脚本 `scripts/verify-atlas-browse-readonly.ts` 引用）。
- **架构与测试质量隐患（精确 1-based 行号）**:
  - `L5-17`: 返回 `{ client, requests, responses }`，若调用方忘记在 `finally` 中调用 `client.dispose()`（底层 `worker.terminate()`），会挂起 Node 测试进程；且生产外围校验脚本反向依赖 `apps/web/tests/fixtures/*` 存在目录职责串位。

### 421. `apps/web/tests/fixtures/atlas-compute-node-worker.ts`
- **行数**: `10`
- **被测目标**: 无（由 `atlas-compute-harness.ts` 在 `node:worker_threads` 中加载，将 `parentPort` 适配给 `startAtlasComputeWorker`）。
- **运行器纳入状态**: `TEST_HELPER`（被 `atlas-compute-harness.ts:6` 动态加载）。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - 极简端口桥接适配器，无冗余逻辑。

### 422. `apps/web/tests/fixtures/atlas-map-references.ts`
- **行数**: `26`
- **被测目标**: 无（离线 UI 测试使用的合成城市级地理参考点生成器 `createMapReferenceFixture`）。
- **运行器纳入状态**: `TEST_FIXTURE`（被 `atlas-job-detail`、`atlas-map-reference-client`、`atlas-map-focus`、`atlas-map-references-state`、`atlas-workspace` 5 个测试引用）。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L12, L19`: 合成坐标以 `31 + index / 100, 121 + index / 100`（上海附近经纬度）递增并通过真实 `MapReferencesResultSchema.parse` 强校验，契约保真度高。

### 423. `apps/web/tests/fixtures/atlas-office-address.ts`
- **行数**: `33`
- **被测目标**: 无（办公地址候选、预览指纹、确认回执与撤销回执的共享测试夹具）。
- **运行器纳入状态**: `TEST_FIXTURE`（被 4 个办公地址与工作台测试文件引用）。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - `L7-11`: 默认夹具围绕 `"Synthetic Shanghai office"`、邮编 `"200000"` 与 `(31.123456, 121.654321)` 构造；`L33` 的 `officeRoutes.snapshot` 仍指向旧版 `"/api/v1/dataset/export"`。

### 424. `apps/web/tests/fixtures/resume-recommendations.ts`
- **行数**: `32`
- **被测目标**: 无（简历岗位推荐与预填系列测试共用的 `fixtureResume` 与 `recommendationDataset` 构造器）。
- **运行器纳入状态**: `TEST_FIXTURE`（被 6 个推荐、预填、证据与修复测试文件引用）。
- **断言质量 / Mock 失真 / 硬编码问题（精确 1-based 行号）**:
  - **`L4-15`（作者真实履历领域特征残留）**: 虽然人名和企业名写成了 `"合成测试候选人"` / `"合成测试企业"`，但地点 `"上海"`、技术栈 `["C#", ".NET", "Docker"]`、工作内容 `"开发仓储调度接口"` 与标签 `["物流", "RCS"]`（机器人控制系统仓储调度）明显脱胎于作者本人的真实历史工作履历，建议泛化为通用示例并补充多行业/多语种参数化夹具。

### 425. `apps/web/tests/ui-lab/atlas-desktop.html`
- **行数**: `1`
- **被测目标**: 隔离挂载 `<DesktopShell />` + `<AtlasWorkspace />` 的手工/视觉实验台 HTML 入口（`岗位地图窗口验收`）。
- **运行器纳入状态**: `UI_LAB_FIXTURE`（**无自动化运行脚本**——`scripts/run-unit-tests.mjs` 与根 `package.json` 均未引用该入口）。
- **问题说明（精确 1-based 行号）**:
  - `L1`: 纯中文标题单行 HTML 壳，缺少对应的自动化 Playwright 冒烟断言或明确的 `ui-lab` 启动脚本说明。

### 426. `apps/web/tests/ui-lab/atlas-desktop.tsx`
- **行数**: `27`
- **被测目标**: `atlas-desktop.html` 的脚本入口，挂载真实 `DesktopShell` 与无后端服务的 `AtlasWorkspace` 空状态。
- **运行器纳入状态**: `UI_LAB_FIXTURE`（仅被 `atlas-desktop.html:1` 加载，无 CI / `npm test` 自动执行链路）。
- **问题说明（精确 1-based 行号）**:
  - `L15-26`: 固定 `locale: "zh"` 与 `workspaceThemeId: "graphite"`，仅用于人工肉眼观察切页与暗色模式，无自动断言守护。

### 427. `apps/web/tests/ui-lab/resume-layout.config.ts`
- **行数**: `14`
- **被测目标**: `resume-layout` 隔离滚动与侧栏布局实验台的独立 Vite 配置（固定端口 `127.0.0.1:5198`）。
- **运行器纳入状态**: `UI_LAB_FIXTURE`（根 `package.json` 无对应启动或测试命令，属半孤立实验配置）。
- **问题说明（精确 1-based 行号）**:
  - `L10-11`: 硬编码 `strictPort: true, port: 5198` 与 `../../../../output/resume-layout-cache` 缓存输出目录。

### 428. `apps/web/tests/ui-lab/resume-layout.html`
- **行数**: `3`
- **被测目标**: `BetterMe 滚动布局 · 隔离回归` 实验台 HTML 页面入口。
- **运行器纳入状态**: `UI_LAB_FIXTURE`（仅配合 `resume-layout.config.ts` 手工或外部临时脚本访问，未接入常规 CI）。
- **问题说明（精确 1-based 行号）**:
  - `L1-3`: 加载 `./resume-layout.tsx`，与常规单测 `resume-workspace-height.test.ts`（手写静态 HTML）脱节——实际上若让 Playwright 测试直接挂载此真实组件实验台，远比 `resume-workspace-height.test.ts:16-43` 的手写假 DOM 更具回归价值。

### 429. `apps/web/tests/ui-lab/resume-layout.tsx`
- **行数**: `156`
- **被测目标**: 组装 `ResizableWorkspace`、`FactEditor`、`ResumeWritingCopilot`、`ResumePreview`、`AgentCompanion` 与模拟 IndexedDB 断连故障注入的完整隔离实验台。
- **运行器纳入状态**: `UI_LAB_FIXTURE`（仅由 `resume-layout.html` 引用，不在 `npm test` 或 `tsc` 检查范围内）。
- **问题说明（精确 1-based 行号）**:
  - `L37`: 硬编码检查 `location.port !== "5231"`（而同组 `resume-layout.config.ts:11` 配置的端口却是 `5198`！两处实验台端口约定已自相矛盾）。
  - `L74`: 虚构经历再次带有 `"虚构物流团队"` 仓储车辆调度行业痕迹（`L89-90` `"任务协调与车辆调度"`）。

### 430. `apps/web/tests/ui-lab/resume-text.config.ts`
- **行数**: `46`
- **被测目标**: 简历分步文本改写端到端验收实验台的隔离 Vite 配置（内建本地假 LLM HTTP Server 与真实 `createAgentServer`，端口 `5341`）。
- **运行器纳入状态**: `UI_LAB_FIXTURE`（**已被桌面测试消费**——`apps/desktop/tests/resume-text-entry.cjs:17` 在 `pnpm test:desktop` 中启动该配置跑 Electron 验收）。
- **耦合与质量问题（精确 1-based 行号）**:
  - `L10-11`: 跨应用相对导入 `../../../agent-host/tests/fixtures/checkpointer` 与 `../../../agent-host/src/server`。
  - `L16, L30`: 在 `os.tmpdir()` 创建临时目录 `betterme-text-browser-`，但在 `vite.httpServer.once("close")` 时仅关闭了 `host` 与 `provider`，**遗漏了 `fs.rm(directory, { recursive: true, force: true })`，每次运行都会在系统临时目录残留孤儿文件夹**。

### 431. `apps/web/tests/ui-lab/resume-text.html`
- **行数**: `1`
- **被测目标**: `BetterMe · 分步文本验收` HTML 入口。
- **运行器纳入状态**: `UI_LAB_FIXTURE`（被 `resume-text.config.ts:46` 与 `apps/desktop/tests/resume-text-entry.cjs` 消费）。
- **问题说明（精确 1-based 行号）**:
  - `L1`: 单行入口，通过 `./resume-text.tsx?fixture=v2` 启动隔离验收页。

### 432. `apps/web/tests/ui-lab/resume-text.tsx`
- **行数**: `41`
- **被测目标**: 挂载真实 `<CareerTaskPanel initialTextWorkflow />` 对接隔离 `agent-host` 完成“选材 → 追问 → 确认 → 成稿 → 导出”闭环的实验台组件。
- **运行器纳入状态**: `UI_LAB_FIXTURE`（随 `resume-text.html` 在 `test:desktop` 中运行，但因不在 `apps/web/tsconfig.json` `include` 内，不受 `pnpm --filter @better-me/web typecheck` 静态检查保护）。
- **问题说明（精确 1-based 行号）**:
  - `L14-41`: 完全使用脱敏合成账号（`synthetic-text-web` / `synthetic-text-desktop`），隔离性良好，仅需补入 `tsconfig.tests.json` 类型门禁。

### 433. `apps/web/tests/ui-lab/resume-writing.config.ts`
- **行数**: `13`
- **被测目标**: 简历伴写本地模型交互体验台的独立 Vite 配置（固定端口 `127.0.0.1:5194`）。
- **运行器纳入状态**: `UI_LAB_FIXTURE`（根 `package.json` 与自动化测试脚本中 **零引用**，纯手工本地调试入口）。
- **问题说明（精确 1-based 行号）**:
  - `L10-11`: 硬编码 `port: 5194, strictPort: true` 与 `../../../../output/writing-lab-cache`。

### 434. `apps/web/tests/ui-lab/resume-writing.html`
- **行数**: `1`
- **被测目标**: `BetterMe 简历伴写 · 隔离体验` HTML 入口。
- **运行器纳入状态**: `UI_LAB_FIXTURE`（手工实验台入口，无自动化测试消费）。
- **问题说明（精确 1-based 行号）**:
  - `L1`: 挂载 `./resume-writing.tsx`，未接入视觉回归或冒烟检查。

### 435. `apps/web/tests/ui-lab/resume-writing.tsx`
- **行数**: `52`
- **被测目标**: 组装 `FactEditor`、`ResumeWritingCopilot` 与 `ResumePreview` 直连本机 Ollama 的伴写交互沙盒。
- **运行器纳入状态**: `UI_LAB_FIXTURE`（仅被 `resume-writing.html` 加载，未受 `tsc` / `eslint` / `npm test` 覆盖）。
- **问题说明（精确 1-based 行号）**:
  - `L41`: 硬编码本机 Ollama 地址 `http://127.0.0.1:11434/v1` 与特定量化模型名 `gemma4:e2b-it-qat`，本机未装该特定 tag 时打开实验台直接请求报错。

---

## 全分片终局核验汇总（435 / 435 显式台账文件 + 119 套简历模板体系）

| 批次 | 子域范围 | 文件编号 | 文件数 | 代码总行数 | `>=600L` 文件数（均含具象拆分方案） |
| :--- | :--- | :---: | :---: | :---: | :---: |
| **Batch 1** | `components/atlas/prototypes/*`（MapLibre 引擎、自定义 WebGL2 3D 建筑/阴影与遗留 Three.js 原型） | `1–14` | `14` | `9,089` | `4 / 4` |
| **Batch 2A** | `server/*` + `AtlasWorkspace.tsx` + `components/atlas/*.tsx` + `geo/*` + `map3d/*`（Cesium 3D & DataV GeoJSON） | `15–98` | `84` | `22,931` | `5 / 5` |
| **Batch 3** | `Opportunity*` + `JdMatch*` + `JobSearchConversation` + `ImportSourceReview` + `opportunities.{ts,css}` | `99–113` | `15` | `11,672` | `6 / 6` |
| **Batch 5** | `ResumeTemplate*` + `TemplateThumbnail` + `themes/*` + `templates/*`（含 119 套模板打包与开源许可证专审） | `114–123` | `10` (+115 移植资产) | `6,239` (+4,748 模板资产) | `3 / 3` |
| **Batch 2B** | `components/atlas/*.ts` + `*.css`（IndexedDB 浏览缓存、采集断点管线、反查补全与五代空间 CSS 层） | `124–232` | `109` | `27,198` | `10 / 10` |
| **Batch 4** | `ResumeStudioPane` + `FactEditor` + `Resume*` + `components/resume/*`（简历工作台与事实库编辑域） | `233–279` | `47` | `16,284` | `7 / 7` |
| **Batch 6** | 简历与机会领域 `lib/*` + `services/*`（ATS 诊断、重构计划编译、文档控制器与推荐检索源） | `280–300` | `21` | `4,895` | `3 / 3` |
| **Batch 7** | `apps/web/tests/*`（Atlas / Resume / Opportunities 135 个单元、集成、E2E 与 UI-Lab 测试文件） | `301–435` | `135` | `27,624` | `10 / 10` |
| **合计** | **`shards["audit-web-domain"]` 100% 零遗漏全覆盖** | **`1–435`** | **`435`** | **`125,932`** | **`48 / 48`（其中 `>=800L` `26 / 26`）** |
