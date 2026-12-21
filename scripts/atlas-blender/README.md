# Atlas 建模与贴图再生成

本目录的脚本在 Blender 5.3.1 的独立后台进程中运行。应用加载导出的 GLB 和 WebP，用户机器无需安装 Blender。以下命令从仓库根目录执行。重建会写入同名资源，手工编辑过的 .blend 请先另存。

## 场景文件

- `studio/Atlas.blend` 按米制排放九栋地标、两种树、路灯和带花箱的长椅。这里的排布方便检查比例。真实地理坐标和匹配部件在 [city-landmarks.ts](../../apps/web/src/components/atlas/prototypes/buildings3d/city-landmarks.ts)。建筑只在来源标识与空间范围同时匹配时替换矢量楼体。
- `studio/Foliage.blend` 保存带折面的单片叶和树枝，`studio/Roofs.blend` 保存风机、管线等屋顶设施。Cycles 渲染结果由同一批 WebGL 材质共用。
- `studio/Atlas.json` 记录每个模型的包围盒、顶点、三角面和文件大小。`studio/Atlas.png` 是审阅相机的渲染。切到街头视角会在当前街区生成光照、阴影和反射。
- 导出时原点在地面，局部 +X 朝东，+Y 朝北，+Z 向上。glTF 写作 Y-up。路灯与座椅局部 +X 指向步道。米制 `FacadeMetres` 用于重复铺设窗格，树冠分枝共用叶片 UV。它们允许重叠，不适合直接烘焙唯一光照图。材质名称的第一个英文单词决定着色器分支。
- 玻璃幕墙、树木、灯具、座椅和材质是视觉近似。窗灯与天气不对应实时观测。沿街采样仅服务于机位移动，不提供导航、通行与企业入驻判断。

## 原始素材

把下列八个文件以原名放入 `output/playwright/atlas-blender/studio`。固定文件名与校验值见 [sources.sha256](sources.sha256)。原始 HDR、卫星影像和中间产物留在输出目录。默认构建和运行均不向这些来源请求文件。

| 来源 | 处理 | 素材 |
| --- | --- | --- |
| [Poly Haven · Kloppenheim 06 (Pure Sky)](https://polyhaven.com/a/kloppenheim_06_puresky) · Greg Zaal、Jarod Guest | 日间天空、玻璃反射与图集棚灯 | [2K HDR](https://dl.polyhaven.org/file/ph-assets/HDRIs/hdr/2k/kloppenheim_06_puresky_2k.hdr) |
| [Poly Haven · Evening Road 01 (Pure Sky)](https://polyhaven.com/a/evening_road_01_puresky) · Sergej Majboroda、Jarod Guest | 夕照上半球 | [2K HDR](https://dl.polyhaven.org/file/ph-assets/HDRIs/hdr/2k/evening_road_01_puresky_2k.hdr) |
| [NASA Earth Observatory · Blue Marble Next Generation](https://science.nasa.gov/earth/earth-observatory/blue-marble-next-generation/base-map/) | 2004 年 8 月地表颜色 | [5400 × 2700 JPG](https://assets.science.nasa.gov/content/dam/science/esd/eo/images/bmng/bmng-base/august/world.200408.3x5400x2700.jpg) |
| [NASA · Blue Marble 全分辨率分区](https://science.nasa.gov/earth/earth-observatory/blue-marble-next-generation/base-map/) | 2004 年 8 月底图。裁出中国东部和美国东北部的两个区域，重投影为 Web Mercator | [B1 JPG](https://assets.science.nasa.gov/content/dam/science/esd/eo/images/bmng/bmng-base/august/world.200408.3x21600x21600.B1.jpg) 与 [D1 JPG](https://assets.science.nasa.gov/content/dam/science/esd/eo/images/bmng/bmng-base/august/world.200408.3x21600x21600.D1.jpg) |
| [NASA · Topography and Bathymetry](https://science.nasa.gov/earth/earth-observatory/blue-marble-next-generation/base-topography-bathymetry/) | 叠合地形和海底地貌 | [5400 × 2700 JPG](https://assets.science.nasa.gov/content/dam/science/esd/eo/images/bmng/bmng-topography-bathymetry/august/world.topo.bathy.200408.3x5400x2700.jpg) |
| [NASA · Black Marble](https://science.nasa.gov/earth/earth-observatory/earth-at-night/maps/) | 2016 年夜间灯光，压缩高光、扩散至邻近像素 | [3 km 灰度 JPG](https://assets.science.nasa.gov/content/dam/science/esd/eo/images/imagerecords/144000/144897/BlackMarble_2016_3km_gray.jpg) |
| [NASA SVS · Blue Marble 2015](https://svs.gsfc.nasa.gov/30763/) · Amy Moran、Jesse Allen | Suomi NPP VIIRS 合成图，扣除浅色地表后估计云层 | [10800 × 5400 TIFF](https://assets.science.nasa.gov/content/dam/science/cds/svs/a030000/a030700/a030763/global_vir_2015287_mosaic_sm.tif) |

Poly Haven 资产使用 [CC0](https://polyhaven.com/license)。真实街道使用 [OpenFreeMap](https://openfreemap.org/)、[OpenMapTiles](https://openmaptiles.org/) 和 [© OpenStreetMap 贡献者](https://www.openstreetmap.org/copyright) 的数据。不要把在线服务的矢量瓦片、字体或地图令牌写入 GLB 或应用资源。地图数据说明由 [atlas-assets.ts](../../apps/web/server/atlas-assets.ts) 提供。

## 本地 Blender 流程

```bash
set -eu
BLENDER="/Applications/Blender.app/Contents/MacOS/Blender"
SCRIPTS="$PWD/scripts/atlas-blender"
STUDIO="$PWD/output/playwright/atlas-blender/studio"
ATLAS="$PWD/apps/web/src/components/atlas/prototypes"
MODELS="$ATLAS/buildings3d"
mkdir -p "$STUDIO" "$MODELS/landmarks"
(cd "$STUDIO" && shasum -a 256 -c "$SCRIPTS/sources.sha256")
atlas_blender_build() {
  "$BLENDER" --background --factory-startup --disable-autoexec -t 3 --python-exit-code 1 --python "$@"
}
atlas_blender_build "$SCRIPTS/foliage.py" -- "$MODELS/branch.webp" "$STUDIO/Foliage.blend"
atlas_blender_build "$SCRIPTS/roofs.py" -- "$MODELS/roof-services.webp" "$STUDIO/Roofs.blend"
atlas_blender_build "$SCRIPTS/build.py" -- --scene "$STUDIO/Atlas.blend" --out "$MODELS/landmarks" --preview
atlas_blender_build "$SCRIPTS/gallery.py" -- --studio "$STUDIO" --output "$MODELS/landmark-gallery.webp"
atlas_blender_build "$SCRIPTS/daylight.py" -- "$STUDIO/kloppenheim_06_puresky_2k.hdr" "$MODELS/sky-daylight.webp"
atlas_blender_build "$SCRIPTS/daylight.py" -- "$STUDIO/evening_road_01_puresky_2k.hdr" "$MODELS/sky-evening.webp"
atlas_blender_build "$SCRIPTS/orbit.py" -- "$STUDIO" "$ATLAS/maplibre"
atlas_blender_build "$SCRIPTS/regions.py" -- "$STUDIO" "$ATLAS/maplibre"
```

单独生成模型只需要执行 `build.py`。脚本会在模型目录的上一级查找 `branch.webp`，并在场景旁查找白天 HDR，将它们内嵌到可编辑文件。先导出米制 GLB，再添加展示材质和位移。保留 `build.py --preview` 可同时检查场景。生成正式地球贴图时，`orbit.py` 使用完整 TIFF。分区生成使用 libjpeg-turbo 的 `djpeg`（本机 3.1.3）按范围解码，避免在内存中展开整张 21600 × 21600 浮点图。通过 `--only east` 或 `--only atlantic` 可分别重建。

## 漫游楼高

[Wanben Wu · CNBH-10 m](https://doi.org/10.5281/zenodo.7923866) 使用 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)，此处使用 2023 年 4 月发布的 2020 年估算。脚本按固定校验值读取公开 GeoTIFF 的局部字节，裁切、重投影和取整为上海陆家嘴、深圳福田、罗湖、南山的四块 512 × 512 网格，合并为无损 WebP。仅在地标漫游中，满足 [district-heights.ts](../../apps/web/src/components/atlas/prototypes/buildings3d/district-heights.ts) 条件的 5 米默认分组建筑可使用轮廓内 9–45 米有效样本的中位数。至少 4 个有效样本且比例不低于 60%，排除内院。原始建筑属性、选中岗位、地标和已标注楼高不变。

```bash
GEO="$PWD/output/playwright/atlas-blender/geography"
python3 -m venv "$GEO/geo-env"
"$GEO/geo-env/bin/python3" -m pip install 'numpy==2.5.5' 'tifffile==2026.12.12' 'pyproj==3.8.0' 'imagecodecs==2026.11.11'
"$GEO/geo-env/bin/python3" scripts/atlas-blender/height_map.py --cache "$GEO" --download
```

缓存齐全时可去掉 `--download`。每个范围在读取前都会核对 SHA-256，编码后还要检查像素完全相等。此版输出的 SHA-256 为 `83f204fea16c64832339fcb224ce3199226c5dcbb1132f3aff1197f08c620f76`。

## 回归

```bash
TSX_TSCONFIG_PATH=apps/web/tsconfig.json node --import tsx --test --test-concurrency=1 \
  apps/web/tests/atlas-blender-landmarks.test.ts apps/web/tests/atlas-district-heights.test.ts \
  apps/web/tests/atlas-building-3d-scene.test.ts apps/web/tests/atlas-map-renderer.test.tsx \
  apps/web/tests/atlas-camera-transition.test.ts apps/web/tests/atlas-globe-light.test.ts \
  apps/web/tests/atlas-flight-*.test.ts apps/web/tests/atlas-street-*.test.ts
node --test scripts/tests/check-atlas-distribution.test.mjs
pnpm desktop:build --concurrency=1
node scripts/check-atlas-distribution.mjs apps/web/dist
```

全球模式保持 MapLibre 原生球面与墨卡托投影。地球纹理在缩放级别 7.75 淡出。回归时双向经过区域、城市和街道，检查海岸、河口和城市标记有没有跳动，模拟首帧编译延迟，并在途中中断飞行和手动拖动。

首访时，用网络限速让区域瓦片晚于局部楼宇返回。观察长江口、黄浦江和街区是否持续可见，同时检查边缘有没有出现大块浅色。进入街头后再返回地球。只有当前地图中同一版本、同一配色且仍在 HTTP 有效期内的 7、10、12 级中心贴图可以复用，合计不超过 6.75 MiB，最多额外保留 45 秒。断网返程可以用现有有效缓存。相机只在长距离切换中调节速度，解码等待与主线程停顿合计最多延长 2.5 秒。连续断网时仍可能缺失地理细节。

街头的日光深度图和水面反射使用实体网格，接触阴影绘制在路面上。地图俯瞰专用的投影体与遮蔽网格留在地图渲染管线中。街头按路面、着色程序、网格上传分步准备。等待时退出，应结束本次加载并释放其图形资源，不能稍后再弹出街景。

渲染回归需要 WebGL 2。在岗位地图切换到全球范围的「地球」或国内范围的「立体」，打开「铺满窗口 → 地标漫游」，选择「直达街头」和上海中心大厦。下降时检查江岸是否连续，楼顶、楼脚是否同时留在画面内。进入街头后拖动环顾，确认玻璃反射随视角变化、窗格贴合立面。按 A 或 D 沿路移动，观察树干和楼宇的视差。Home 对准楼宇，Esc 退出。切换日间、夕照和夜景，检查楼面、地面阴影和路灯。

再用合成岗位测试选择和恢复。中途操作搜索、设置或主动缩放应停止自动下沉。退出漫游应恢复原岗位和视角。未确认目标楼或合适站点时应给出提示。另一栋楼有轮廓也不能拿来替代。最后检查没有岗位范围时的「全景」，包括样式加载中的点击、减弱动态效果和返回时保留已选底图。
