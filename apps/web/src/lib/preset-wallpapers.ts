export interface PresetWallpaperItem {
  id: string;
  category: "live" | "vork" | "nature" | "cosmic" | "abstract" | "cyber" | "classic";
  title: { zh: string; en: string };
  subtitle: { zh: string; en: string };
  url: string;
  thumb: string;
  videoUrl?: string;
  darkVideoUrl?: string;
  darkThumb?: string;
  badge?: string;
  isLiveVideo?: boolean;
}

export function resolveSavedWallpaper(wallpaper: string): string {
  return wallpaper
    .replace(/\?v=\d+$/, "")
    .replace(/^(\/wallpapers\/vork_(?:personal_monogram|quantum_prism|cyber_neon|sunset_solitude))\.png$/, "$1.jpg");
}

export const WALLPAPER_CATEGORIES = [
  { id: "all", name: { zh: "全部精选", en: "All" } },
  { id: "live", name: { zh: "🎬 动态航拍", en: "Live Aerial" } },
  { id: "nature", name: { zh: "自然红杉", en: "Nature & Sequoia" } },
  { id: "vork", name: { zh: "⚡️ vork 物理光追", en: "vork 3D Raytracing" } },
  { id: "cosmic", name: { zh: "宇宙深空", en: "Cosmic Space" } },
  { id: "abstract", name: { zh: "极简流体", en: "3D & Minimal" } },
  { id: "cyber", name: { zh: "赛博工业", en: "Cyber & Tech" } },
  { id: "classic", name: { zh: "原厂经典", en: "Classic" } },
] as const;

export type WallpaperCategoryId = typeof WALLPAPER_CATEGORIES[number]["id"];

export const PRESET_WALLPAPERS: PresetWallpaperItem[] = [
  // ================= 0. macOS Sequoia 实时动态航拍 (Live Aerial Video) =================
  {
    id: "macos-sequoia-dynamic",
    category: "live",
    title: { zh: "红杉国家公园日出 · 动态航拍", en: "Sequoia National Park Sunrise · Live Aerial" },
    subtitle: {
      zh: "1080p 无缝动态航拍 · 日间红杉国家公园日出晨雾 / 夜间暮林自动切换",
      en: "1080p Seamless Aerial · Auto switches Sequoia National Park Sunrise & Night Valley",
    },
    url: "sequoia-dynamic",
    videoUrl: "/wallpapers/sequoia-sunrise-aerial.mp4",
    darkVideoUrl: "/wallpapers/sequoia-night-aerial.mp4",
    thumb: "/wallpapers/thumbs/sequoia-sunrise-aerial.jpg",
    darkThumb: "/wallpapers/thumbs/sequoia-night-aerial.jpg",
    badge: "LIVE 动态",
    isLiveVideo: true,
  },
  {
    id: "sequoia-canopy-aerial",
    category: "live",
    title: { zh: "红杉林海云巅 · 航拍动态", en: "Sequoia Canopy Cloud Sea" },
    subtitle: {
      zh: "慢动作无人机飞跃云海与金色针叶林冠",
      en: "Slow-motion drone flyover above morning cloud sea & sunlit spires",
    },
    url: "/wallpapers/sequoia-canopy-aerial.mp4",
    videoUrl: "/wallpapers/sequoia-canopy-aerial.mp4",
    thumb: "/wallpapers/thumbs/sequoia-canopy-aerial.jpg",
    badge: "LIVE 航拍",
    isLiveVideo: true,
  },
  {
    id: "sequoia-mist-aerial",
    category: "live",
    title: { zh: "迷雾针叶峡谷 · 航拍动态", en: "Misty Redwood Valley Aerial" },
    subtitle: {
      zh: "实时无人机穿行清晨云雾翠绿针叶峡谷",
      en: "Live drone glide through emerald morning mist conifer valley",
    },
    url: "/wallpapers/sequoia-mist-aerial.mp4",
    videoUrl: "/wallpapers/sequoia-mist-aerial.mp4",
    thumb: "/wallpapers/thumbs/sequoia-mist-aerial.jpg",
    badge: "LIVE 航拍",
    isLiveVideo: true,
  },

  // ================= 0.5 macOS Sequoia 静态实景红杉 (Static Nature Photos) =================
  {
    id: "sequoia-sunrise",
    category: "nature",
    title: { zh: "macOS 红杉 · 晨曦阳光", en: "macOS Sequoia · Sunrise" },
    subtitle: { zh: "高清实景 · 巨杉树冠与丁达尔晨曦光束", en: "HD Scenic · Redwood Canopy & Sunbeams" },
    url: "/wallpapers/sequoia-sunrise.jpg",
    thumb: "/wallpapers/thumbs/sequoia-sunrise.jpg",
    badge: "高清实景",
  },
  {
    id: "sequoia-twilight",
    category: "nature",
    title: { zh: "macOS 红杉 · 暮夜星林", en: "macOS Sequoia · Twilight" },
    subtitle: { zh: "高清实景 · 苍穹星河与静谧红杉月色", en: "HD Scenic · Starry Redwood Canopy" },
    url: "/wallpapers/sequoia-twilight.jpg",
    thumb: "/wallpapers/thumbs/sequoia-twilight.jpg",
    badge: "高清实景",
  },

  // ================= 1. vork 3D 物理光线追踪 (Metal GPU Path Tracing) =================
  {
    id: "vork-personal-monogram",
    category: "vork",
    title: { zh: "vork · 专属 3D 极客螺旋铭牌", en: "vork · 3D Developer Helical Badge" },
    subtitle: { zh: "CNC 大马士革钛金属镂空工牌 · 螺旋光轨与色散晶核", en: "CNC Damascus Titanium Pass & Helical Light Cage" },
    url: "/wallpapers/vork_personal_monogram.jpg?v=3",
    thumb: "/wallpapers/thumbs/vork_personal_monogram.jpg?v=3",
    badge: "vork 路径追踪",
  },
  {
    id: "vork-quantum-prism",
    category: "vork",
    title: { zh: "vork · 史瓦西黑洞与引力透镜", en: "vork · Schwarzschild Black Hole" },
    subtitle: { zh: "弯曲时空光线传播 (propagation.slang) · 多普勒吸积盘与星舰", en: "Curved Spacetime Lensing & Blackbody Accretion Disk" },
    url: "/wallpapers/vork_quantum_prism.jpg?v=3",
    thumb: "/wallpapers/thumbs/vork_quantum_prism.jpg?v=3",
    badge: "vork 相对论光追",
  },
  {
    id: "vork-sunset-solitude",
    category: "vork",
    title: { zh: "vork · 鎏金莲华与森林 HDR 茶席", en: "vork · Bioluminescent Lotus & HDR" },
    subtitle: { zh: "6 瓣扭曲青瓷古铜雕塑 · 车削裂纹瓷盆与核桃木纹 (table.slang)", en: "Twisted Celadon-Bronze Lotus & 32-bit Forest HDR" },
    url: "/wallpapers/vork_sunset_solitude.jpg?v=3",
    thumb: "/wallpapers/thumbs/vork_sunset_solitude.jpg?v=3",
    badge: "vork 有机雕塑",
  },
  {
    id: "vork-cyber-neon",
    category: "vork",
    title: { zh: "vork · 雨夜螺旋霓虹与星芒色散", en: "vork · After-Rain Neon Helix" },
    subtitle: { zh: "9 股空间螺旋扫掠灯管 · 亚毫米雨水波纹地面 (wet.slang)", en: "9-Strand Swept Neon Helix & Rippled Wet Obsidian" },
    url: "/wallpapers/vork_cyber_neon.jpg?v=3",
    thumb: "/wallpapers/thumbs/vork_cyber_neon.jpg?v=3",
    badge: "vork 赛博流体",
  },

  // ================= 2. 自然风景 (Nature & Alps) =================
  {
    id: "aurora-iceland",
    category: "nature",
    title: { zh: "冰岛雪山极光", en: "Iceland Aurora" },
    subtitle: { zh: "高清精选 · 苔原雪岭与璀璨极光", en: "HD Curated · Aurora Borealis" },
    url: "/wallpapers/aurora-iceland.jpg",
    thumb: "/wallpapers/thumbs/aurora-iceland.jpg",
    badge: "高清精选",
  },
  {
    id: "mount-fuji",
    category: "nature",
    title: { zh: "富士雪岭暮霞", en: "Mount Fuji Sunset" },
    subtitle: { zh: "高清精选 · 静谧湖畔与晚霞倒影", en: "HD Curated · Fuji Peak Sunset" },
    url: "/wallpapers/mount-fuji.jpg",
    thumb: "/wallpapers/thumbs/mount-fuji.jpg",
    badge: "高清精选",
  },
  {
    id: "yosemite-valley",
    category: "nature",
    title: { zh: "优胜美地苍茫雪谷", en: "Yosemite Valley" },
    subtitle: { zh: "高清精选 · 悬崖云海与花岗巨岩", en: "HD Curated · Yosemite Mist" },
    url: "/wallpapers/yosemite-valley.jpg",
    thumb: "/wallpapers/thumbs/yosemite-valley.jpg",
    badge: "高清精选",
  },
  {
    id: "alps-lake",
    category: "nature",
    title: { zh: "阿尔卑斯镜湖", en: "Swiss Alpine Lake" },
    subtitle: { zh: "高清精选 · 纯净倒影与冷色苍穹", en: "HD Curated · Alpine Mirror" },
    url: "/wallpapers/alps-lake.jpg",
    thumb: "/wallpapers/thumbs/alps-lake.jpg",
    badge: "高清精选",
  },
  {
    id: "nature-reine-norway",
    category: "nature",
    title: { zh: "挪威罗弗敦群岛仙境", en: "Lofoten Islands Reine" },
    subtitle: { zh: "高清精选 · 峡湾渔村与险峻雪峰", en: "HD Curated · Norwegian Fjord Haven" },
    url: "/wallpapers/nature-reine-norway.jpg",
    thumb: "/wallpapers/thumbs/nature-reine-norway.jpg",
    badge: "高清精选",
  },
  {
    id: "nature-matterhorn",
    category: "nature",
    title: { zh: "瑞士马特洪峰黄金倒影", en: "Matterhorn Golden Reflection" },
    subtitle: { zh: "高清精选 · 日出金山与阿尔卑斯镜池", en: "HD Curated · Matterhorn Sunrise" },
    url: "/wallpapers/nature-matterhorn.jpg",
    thumb: "/wallpapers/thumbs/nature-matterhorn.jpg",
    badge: "高清精选",
  },
  {
    id: "nature-golden-peak",
    category: "nature",
    title: { zh: "日照金山极寒雪原", en: "Golden Mountain Ridge" },
    subtitle: { zh: "高清精选 · 破晓第一缕暖阳映照雪线", en: "HD Curated · Alpine Ridge Morning" },
    url: "/wallpapers/nature-golden-peak.jpg",
    thumb: "/wallpapers/thumbs/nature-golden-peak.jpg",
    badge: "高清精选",
  },
  {
    id: "nature-forest-mist",
    category: "nature",
    title: { zh: "迷雾冷杉林晨曦", en: "Mist Forest Morning Rays" },
    subtitle: { zh: "高清精选 · 穿透林间的第一缕丁达尔光", en: "HD Curated · Misty Pine Sunbeams" },
    url: "/wallpapers/nature-forest-mist.jpg",
    thumb: "/wallpapers/thumbs/nature-forest-mist.jpg",
    badge: "高清精选",
  },
  {
    id: "nature-forest-torii",
    category: "nature",
    title: { zh: "深林青苔幽径鸟居", en: "Deep Forest Torii Path" },
    subtitle: { zh: "高清精选 · 绿意盎然的神秘隐世古道", en: "HD Curated · Mossy Torii Sanctuary" },
    url: "/wallpapers/nature-forest-torii.jpg",
    thumb: "/wallpapers/thumbs/nature-forest-torii.jpg",
    badge: "高清精选",
  },
  {
    id: "nature-banff-lake",
    category: "nature",
    title: { zh: "加拿大班夫梦莲湖", en: "Banff Moraine Lake" },
    subtitle: { zh: "高清精选 · 蒂芙尼蓝冰川融水与十峰山", en: "HD Curated · Glacial Turquoise Water" },
    url: "/wallpapers/nature-banff-lake.jpg",
    thumb: "/wallpapers/thumbs/nature-banff-lake.jpg",
    badge: "高清精选",
  },

  // ================= 3. 宇宙深空 (Cosmic Space) =================
  {
    id: "deep-space-nebula",
    category: "cosmic",
    title: { zh: "韦伯深空猎户星云", en: "Deep Space Nebula" },
    subtitle: { zh: "高清精选 · 璀璨星河与原恒星盘", en: "HD Curated · Webb Telescope Nebula" },
    url: "/wallpapers/deep-space-nebula.jpg",
    thumb: "/wallpapers/thumbs/deep-space-nebula.jpg",
    badge: "高清精选",
  },
  {
    id: "earth-orbit",
    category: "cosmic",
    title: { zh: "地球轨道与太阳弧光", en: "Earth Orbit Flare" },
    subtitle: { zh: "高清精选 · 大气层边缘与幽蓝地平线", en: "HD Curated · Atmospheric Horizon" },
    url: "/wallpapers/earth-orbit.jpg",
    thumb: "/wallpapers/thumbs/earth-orbit.jpg",
    badge: "高清精选",
  },
  {
    id: "milky-way-mountain",
    category: "cosmic",
    title: { zh: "浩瀚银河与雪山穹顶", en: "Milky Way Arch" },
    subtitle: { zh: "高清精选 · 亿万光年星尘悬顶", en: "HD Curated · Galactic Center Arch" },
    url: "/wallpapers/milky-way-mountain.jpg",
    thumb: "/wallpapers/thumbs/milky-way-mountain.jpg",
    badge: "高清精选",
  },
  {
    id: "interstellar-dust",
    category: "cosmic",
    title: { zh: "星际暗物质尘埃", en: "Interstellar Horizon" },
    subtitle: { zh: "高清精选 · 深邃暗黑与星芒微光", en: "HD Curated · Dark Matter Dust" },
    url: "/wallpapers/interstellar-dust.jpg",
    thumb: "/wallpapers/thumbs/interstellar-dust.jpg",
    badge: "高清精选",
  },
  {
    id: "cosmic-pillars-creation",
    category: "cosmic",
    title: { zh: "韦伯望远镜 · 创生之柱", en: "Webb Pillars of Creation" },
    subtitle: { zh: "高清精选 · 恒星温床与亿万光年星际气体柱", en: "HD Curated · Cosmic Gas Pillars" },
    url: "/wallpapers/cosmic-pillars-creation.jpg",
    thumb: "/wallpapers/thumbs/cosmic-pillars-creation.jpg",
    badge: "高清精选",
  },
  {
    id: "cosmic-ring-planet",
    category: "cosmic",
    title: { zh: "深空孤星与冰质星环", en: "Solitary Planet & Ice Rings" },
    subtitle: { zh: "高清精选 · 巨大行星投影与深邃宇宙黑域", en: "HD Curated · Ring Planet Void" },
    url: "/wallpapers/cosmic-ring-planet.jpg",
    thumb: "/wallpapers/thumbs/cosmic-ring-planet.jpg",
    badge: "高清精选",
  },
  {
    id: "cosmic-vibrant-nebula",
    category: "cosmic",
    title: { zh: "璀璨恒星诞生星云", en: "Vibrant Stellar Nursery" },
    subtitle: { zh: "高清精选 · 绚烂红紫气体等离子体爆发", en: "HD Curated · Plasma Supernova Burst" },
    url: "/wallpapers/cosmic-vibrant-nebula.jpg",
    thumb: "/wallpapers/thumbs/cosmic-vibrant-nebula.jpg",
    badge: "高清精选",
  },
  {
    id: "cosmic-purple-galaxy",
    category: "cosmic",
    title: { zh: "紫罗兰暗物质星团", en: "Violet Cosmic Cluster" },
    subtitle: { zh: "高清精选 · 亿万恒星交织的深空极光紫", en: "HD Curated · Violet Starfield" },
    url: "/wallpapers/cosmic-purple-galaxy.jpg",
    thumb: "/wallpapers/thumbs/cosmic-purple-galaxy.jpg",
    badge: "高清精选",
  },
  {
    id: "cosmic-astronaut-wanderer",
    category: "cosmic",
    title: { zh: "星海漫步太空宇航员", en: "Spacewalking Astronaut" },
    subtitle: { zh: "高清精选 · 漂浮在无垠星海前的孤独守望", en: "HD Curated · Deep Cosmos Spacewalk" },
    url: "/wallpapers/cosmic-astronaut-wanderer.jpg",
    thumb: "/wallpapers/thumbs/cosmic-astronaut-wanderer.jpg",
    badge: "高清精选",
  },

  // ================= 4. 极简与 3D 流体 (3D & Minimal) =================
  {
    id: "dark-fluid-wave",
    category: "abstract",
    title: { zh: "苹果暗夜流体波浪", en: "Dark Fluid Waves" },
    subtitle: { zh: "高清精选 · 丝滑哑光黑与微光曲率", en: "HD Curated · Obsidian Liquid" },
    url: "/wallpapers/dark-fluid-wave.jpg",
    thumb: "/wallpapers/thumbs/dark-fluid-wave.jpg",
    badge: "高清精选",
  },
  {
    id: "morandi-gradient",
    category: "abstract",
    title: { zh: "莫兰迪虹彩流光", en: "Morandi Prism" },
    subtitle: { zh: "高清精选 · 低饱和柔雾渐变色谱", en: "HD Curated · Pastel Prism Flow" },
    url: "/wallpapers/morandi-gradient.jpg",
    thumb: "/wallpapers/thumbs/morandi-gradient.jpg",
    badge: "高清精选",
  },
  {
    id: "titanium-silk",
    category: "abstract",
    title: { zh: "钛金缎面重力波纹", en: "Titanium Silk Wave" },
    subtitle: { zh: "高清精选 · 精密金属光泽与暗影雕塑", en: "HD Curated · Metallic Texture" },
    url: "/wallpapers/titanium-silk.jpg",
    thumb: "/wallpapers/thumbs/titanium-silk.jpg",
    badge: "高清精选",
  },
  {
    id: "geometric-shadow",
    category: "abstract",
    title: { zh: "极简建筑光影切面", en: "Geometric Shadows" },
    subtitle: { zh: "高清精选 · 几何切割与微水泥留白", en: "HD Curated · Architectural Rays" },
    url: "/wallpapers/geometric-shadow.jpg",
    thumb: "/wallpapers/thumbs/geometric-shadow.jpg",
    badge: "高清精选",
  },

  // ================= 5. 赛博工业与城市 (Cyber & Tech) =================
  {
    id: "neo-tokyo-night",
    category: "cyber",
    title: { zh: "赛博东京夜雨霓虹", en: "Neo Tokyo Rain" },
    subtitle: { zh: "高清精选 · 湿漉街巷与高密度光斑", en: "HD Curated · Cyberpunk Tokyo" },
    url: "/wallpapers/neo-tokyo-night.jpg",
    thumb: "/wallpapers/thumbs/neo-tokyo-night.jpg",
    badge: "高清精选",
  },
  {
    id: "cyber-matrix-grid",
    category: "cyber",
    title: { zh: "赛博芯片电路矩阵", en: "Hardware Matrix" },
    subtitle: { zh: "高清精选 · 金色引脚与纳米微光路由", en: "HD Curated · Circuit Silicon" },
    url: "/wallpapers/cyber-matrix-grid.jpg",
    thumb: "/wallpapers/thumbs/cyber-matrix-grid.jpg",
    badge: "高清精选",
  },
  {
    id: "futuristic-skyscraper",
    category: "cyber",
    title: { zh: "深空未来摩天大楼", en: "Cyber Skyscraper" },
    subtitle: { zh: "高清精选 · 现代清水混凝土与蓝宝石幕墙", en: "HD Curated · Skyline Geometry" },
    url: "/wallpapers/futuristic-skyscraper.jpg",
    thumb: "/wallpapers/thumbs/futuristic-skyscraper.jpg",
    badge: "高清精选",
  },
  {
    id: "hongkong-skyline",
    category: "cyber",
    title: { zh: "维港超未来夜色", en: "Hong Kong Skyline" },
    subtitle: { zh: "高清精选 · 错落楼宇与天际水岸倒影", en: "HD Curated · Metropolis Horizon" },
    url: "/wallpapers/hongkong-skyline.jpg",
    thumb: "/wallpapers/thumbs/hongkong-skyline.jpg",
    badge: "高清精选",
  },

  // ================= 6. 原厂经典 (Classic) =================
  {
    id: "aurora",
    category: "classic",
    title: { zh: "原厂 · 流光", en: "Classic Aurora" },
    subtitle: { zh: "BetterMe 默认动态红杉与光影质感", en: "Default Dynamic Sequoia & Aurora" },
    url: "aurora",
    thumb: "aurora",
    badge: "动态实景",
  },
  {
    id: "midnight",
    category: "classic",
    title: { zh: "原厂 · 暮色", en: "Classic Midnight" },
    subtitle: { zh: "低饱和深邃暗调，专注夜晚沉浸工作", en: "Deep Low-Saturation Navy" },
    url: "midnight",
    thumb: "midnight",
    badge: "经典",
  },
  {
    id: "warm",
    category: "classic",
    title: { zh: "原厂 · 暖沙", en: "Classic Warm Sand" },
    subtitle: { zh: "温润大地微金色调，护眼舒缓", en: "Soothing Earthy Amber Tone" },
    url: "warm",
    thumb: "warm",
    badge: "经典",
  },
];
