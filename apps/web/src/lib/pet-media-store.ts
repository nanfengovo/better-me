import type { AgentPetId } from "./ui-preferences";
import { publicAssetUrl } from "./public-assets";

export type AgentPetState =
  | "idle"
  | "head_turn"
  | "happy"
  | "high_five"
  | "thinking"
  | "deep_thinking"
  | "resting"
  | "tired";

export const AGENT_PET_STATES: readonly AgentPetState[] = [
  "idle",
  "head_turn",
  "happy",
  "high_five",
  "thinking",
  "deep_thinking",
  "resting",
  "tired",
] as const;

export interface AgentPetStateMeta {
  id: AgentPetState;
  label: { zh: string; en: string };
  badge: { zh: string; en: string };
  speech: { zh: string; en: string };
  videoPrompt: { zh: string; en: string };
}

export interface PetPromptProfile {
  subjectZh: string;
  subjectEn: string;
  outfitZh: string;
  outfitEn: string;
  imagePrompt: { zh: string; en: string };
  thinkingNoteZh?: string;
  thinkingNoteEn?: string;
}

export const PET_PROMPT_PROFILES: Record<AgentPetId, PetPromptProfile> = {
  "pixar-corgi": {
    subjectZh: "迪士尼皮克斯 3D 风格柯基小狗",
    subjectEn: "Disney Pixar 3D Pembroke Welsh Corgi puppy",
    outfitZh: "豆绿色复古麻花针织毛衣",
    outfitEn: "sage-green cable-knit sweater",
    imagePrompt: {
      zh: "生成一只迪士尼皮克斯 3D 风格的柯基小狗，身穿豆绿色复古麻花针织毛衣，乖巧端正地坐着，正面视角，双耳竖起，拥有清澈水润的大眼睛与淡淡桃粉腮红，背景干净纯白无阴影，电影级毛发与针织纹理，8K 高细节画质，无文字和数字，无多余道具。",
      en: "A Disney Pixar 3D Pembroke Welsh Corgi puppy wearing a cozy sage-green cable-knit sweater, sitting neatly upright in strict front view, perked fluffy ears, big glossy expressive brown eyes, soft rosy cheeks, pure clean shadowless white background, cinematic fur and knit wool detail, 8K studio render, no text, no numbers, no props.",
    },
  },
  "wisdom-sheep": {
    subjectZh: "《喜羊羊与灰太狼》官方经典 3D 风格「慢羊羊村长」",
    subjectEn: "Official Pleasant Goat and Big Big Wolf 3D Village Chief Slowy",
    outfitZh: "蓬松雪白云朵羊毛身子与双侧大耳云团羊毛、棕褐条纹小弯角、细黑框泛白光圆眼镜、浓密白眉、八字白胡须与垂至胸口的尖尾雪白大胡子、手里拄着棕色曲节木拐杖、脚穿深棕椭圆小皮鞋（无毛衣）",
    outfitEn: "fluffy snow-white cloud wool body and wide side wool puffs, short curved striped brown horns, sleek black-rimmed round spectacles with pale icy-white reflective lenses, bushy white bean eyebrows, two-wing white mustache, long tapered snow-white V-beard over chest, gnarled brown wooden walking cane in right hand, and dark espresso-brown shoes (no sweater)",
    imagePrompt: {
      zh: "生成一只高度还原《喜羊羊与灰太狼》官方动画形象的 3D「慢羊羊村长」（相似度 95%+），宽圆暖米桃色大脸蛋、头顶戴着 6-7 朵云团般蓬松雪白羊毛发冠、脑袋左右两侧蓬起宽大的雪白云朵状侧鬓羊毛、一对短粗微弯带横纹的深棕色羊角与暖桃色小尖耳，浓密雪白豆形八字眉，鼻梁架着细黑圆框泛冰白微光的经典眼镜（无夸张大瞳孔），深棕油亮椭圆形小鼻头，鼻下留着八字形蓬松白胡须与温和微笑的嘴巴，下巴垂着长长尖尾状雪白大胡子覆盖在蓬松雪白的云朵羊毛身子上（不穿毛衣），细长暖桃色四指手臂，右手稳稳拄着一根深棕色曲节木拐杖，脚穿深棕椭圆小皮鞋，正面站姿，头顶留足 28% 空白供后续思考长出智慧草，背景干净纯白无阴影，干净电影级 3D 卡通轮廓与柔和体积光，无文字和数字。",
      en: "A 3D character render faithfully recreating Village Chief Slowy from Pleasant Goat and Big Big Wolf (95%+ official cartoon likeness): wide warm biscuit-peach oval face, puffy scalloped snow-white cloud wool crown on top of forehead and wide cloud-like white side wool puffs framing both cheeks, two short sturdy curved brown horns with subtle horizontal rings, small pointed warm-peach ears below the horns, bushy white bean-shaped eyebrows, sleek thin black-rimmed round spectacles with iconic opaque pale icy-white reflective lenses, glossy dark-brown oval bean nose, puffy two-wing white mustache, friendly smiling mouth, long smooth tapered V-shaped snow-white beard draping down over his compact fluffy white cloud-wool torso (no sweater), slender warm-peach 4-fingered arms with his right hand holding a gnarled walnut-brown wooden walking cane, slender peach legs and dark espresso-brown rounded oval shoes, front standing view, leaving generous 28% clean headroom above his white wool crown for thinking grass growth, pure clean shadowless white background, clean 3D cartoon-Pixar volume and crisp outlines, no text, no numbers.",
    },
    thinkingNoteZh: "思考时头顶正中央从光洁白羊毛里「啵」地冒出两片翠绿小叶芽，再一节一节「咻咻咻」疯长成垂落摇曳的智慧绿藤（仅慢羊羊独有彩蛋）",
    thinkingNoteEn: "when thinking, an iconic two-leaf bright-green sprout pops out of the top-center of his white wool crown and shoots upward segment-by-segment into cascading leafy green vines (exclusive to Slowy)",
  },
  "mochi-cat": {
    subjectZh: "迪士尼皮克斯 3D 风格奶糖布偶小猫咪",
    subjectEn: "Disney Pixar 3D Mochi Ragdoll kitten",
    outfitZh: "蜜桃粉麻花针织毛衣",
    outfitEn: "warm blush-pink cable-knit sweater",
    imagePrompt: {
      zh: "生成一只迪士尼皮克斯 3D 风格的奶糖焦糖色布偶小猫咪，奶白色蓬松毛发搭配焦糖色双耳与额头花纹，清澈宝石蓝大眼睛，粉嫩小鼻头与淡淡腮红，身穿温柔蜜桃粉麻花针织毛衣，乖巧端正地坐着，正面视角，背景干净纯白无阴影，8K 电影级绒毛与针织纹理，无文字和数字。",
      en: "A Disney Pixar 3D cream-and-caramel Ragdoll kitten with velvety caramel ear markings, big glossy sapphire-blue eyes, tiny pink enamel nose, rosy cheeks, wearing a soft blush-pink cable-knit sweater, sitting neatly upright in strict front view, pure clean shadowless white background, 8K cinematic fur and knit texture, no text, no numbers.",
    },
  },
  "luna-cat": {
    subjectZh: "迪士尼皮克斯 3D 风格星夜黑猫",
    subjectEn: "Disney Pixar 3D midnight velvet black kitten",
    outfitZh: "深海青灰麻花针织毛衣",
    outfitEn: "deep midnight-teal cable-knit sweater",
    imagePrompt: {
      zh: "生成一只迪士尼皮克斯 3D 风格的星夜黑猫，丝绒质感曜石黑短毛带柔和星蓝边缘光，额头有精致金色弯月印记，明亮琥珀金大眼睛，身穿深海青灰麻花针织毛衣，乖巧端正坐着，正面视角，背景干净纯白无阴影，8K 电影级皮毛与眼神光细节，无文字和数字。",
      en: "A Disney Pixar 3D velvety obsidian-black kitten with subtle indigo rim sheen, tiny golden crescent mark on forehead, big luminous amber-gold eyes, wearing a deep midnight-teal cable-knit sweater, sitting neatly upright in strict front view, pure clean shadowless white background, 8K cinematic fur detail, no text, no numbers.",
    },
  },
  "shiba-pup": {
    subjectZh: "迪士尼皮克斯 3D 风格元气小豆柴",
    subjectEn: "Disney Pixar 3D honey-gold Mame Shiba puppy",
    outfitZh: "暖焦糖赤陶色麻花针织毛衣",
    outfitEn: "warm terracotta cable-knit sweater",
    imagePrompt: {
      zh: "生成一只迪士尼皮克斯 3D 风格的元气赤柴小豆柴，暖蜂蜜金毛色配奶油白脸颊与标志性白色豆豆眉，明亮深棕大眼睛，身穿暖赤陶色麻花针织毛衣，乖巧端正坐着微笑，正面视角，背景干净纯白无阴影，8K 电影级毛发质感，无文字和数字。",
      en: "A Disney Pixar 3D honey-gold Mame Shiba puppy with cream urajiro cheeks, adorable white mame eyebrow beans, glossy dark-espresso eyes, wearing a warm terracotta cable-knit sweater, sitting neatly upright with a cheerful smile in strict front view, pure clean shadowless white background, 8K cinematic fur detail, no text, no numbers.",
    },
  },
  "cloud-bunny": {
    subjectZh: "迪士尼皮克斯 3D 风格雪团垂耳小兔",
    subjectEn: "Disney Pixar 3D snow-white lop-eared bunny",
    outfitZh: "柔雾薰衣草紫麻花针织毛衣",
    outfitEn: "soft dusty-lavender cable-knit sweater",
    imagePrompt: {
      zh: "生成一只迪士尼皮克斯 3D 风格的雪团垂耳小兔，珠光雪白绒毛与一对长长软萌的粉里垂耳，水润琥珀玫红大眼睛与暖粉腮红，身穿柔雾薰衣草紫麻花针织毛衣，乖巧端正坐着，正面视角，背景干净纯白无阴影，8K 电影级绒毛与针织纹理，无文字和数字。",
      en: "A Disney Pixar 3D snow-white lop-eared bunny with long velvety pink-lined hanging ears, glossy ruby-hazel eyes, rosy peach cheeks, wearing a soft dusty-lavender cable-knit sweater, sitting neatly upright in strict front view, pure clean shadowless white background, 8K cinematic plush fur detail, no text, no numbers.",
    },
  },
  "cyber-bot": {
    subjectZh: "迪士尼皮克斯 3D 风格圆润珍珠白迷你伴侣机器人",
    subjectEn: "Disney Pixar 3D pearl-titanium mini companion robot",
    outfitZh: "流线珍珠白机身与冰蓝全息表情屏",
    outfitEn: "anodized pearl-white chassis with glowing cyan holo visor",
    imagePrompt: {
      zh: "生成一个迪士尼皮克斯 3D 风格的圆润可爱迷你 AI 机器人，陶瓷珍珠白机身与天蓝发光表情屏幕，乖巧坐在柔和悬浮光环上，正面视角，背景干净纯白无阴影，8K 电影级金属与玻璃质感，无文字和数字。",
      en: "A Disney Pixar 3D cute rounded pearl-white mini AI companion robot with glowing cyan glass visor eyes, sitting neatly in strict front view, pure clean shadowless white background, 8K studio render, no text, no numbers.",
    },
  },
};

const LOCKED_CAMERA_BASE_ZH =
  "作为准确的角色参考和第一帧，相机完全锁定，无缩放，无平移，无任何相机运动，保持角色的身体、毛衣、姿势、服装、干净背景、光影和构图几乎完美静止，";
const LOCKED_CAMERA_BASE_EN =
  "as the exact character anchor and first frame. Keep the camera 100% locked with zero zoom, zero pan, and zero camera motion, keeping the body, sweater, posture, clean background, lighting, and framing virtually stationary, ";

const PINGPONG_TAIL_ZH =
  "电影级 3D 毛发与眼神光质感，并在视频末尾衔接一段倒放 Clip（Ping-Pong），无缝平滑回到第一帧。";
const PINGPONG_TAIL_EN =
  "with cinematic 3D fur/wool and eye catchlight detail. Append a reversed Ping-Pong tail clip at the end so it loops seamlessly back to frame 1.";

const STATE_ACTION_PROMPTS: Record<AgentPetState, { zh: string; en: string }> = {
  idle: {
    zh: "只微动画渲染轻微自然的呼吸起伏、双耳微动和一次清澈灵动的眨眼，",
    en: "animating only subtle chest breathing, gentle ear micro-twitches, and one crisp natural blink, ",
  },
  head_turn: {
    zh: "只动画渲染角色的头部平滑向右轻微转动并略微歪头、清澈的大眼睛同步看向一侧，双手与身体保持完美静止，",
    en: "animating only a smooth gentle head turn and slight curious tilt with synchronized eye gaze while paws and torso stay locked, ",
  },
  happy: {
    zh: "只动画渲染角色开心地眯起弯弯笑眼、脸颊泛起暖粉红晕、头部轻快小幅点动、双耳欢快轻颤，",
    en: "animating joyful smiling closed eyes, warm rosy cheeks, bouncy micro head bob, and happy ear perk, ",
  },
  high_five: {
    zh: "只动画渲染角色抬起一只前爪向镜头挥手击掌并冒出小颗金色星光、头部配合微笑微微倾斜，其余躯干与背景完全锁定，",
    en: "animating only one front paw lifting toward the camera for a friendly high-five wave with a tiny golden sparkle and cheerful smile tilt while the torso stays locked, ",
  },
  thinking: {
    zh: "只动画渲染角色好奇地微微歪头、清澈的大眼睛向上斜看认真思考、单侧耳朵俏皮轻动，头顶干净无任何多余道具，",
    en: "animating a curious head tilt, eyes glancing upper-right in focused thought, and playful asymmetrical ear perk with a clean head (no extra props), ",
  },
  deep_thinking: {
    zh: "只动画渲染角色戴上精致的金色圆框学者眼镜、镜片刷地闪过一道清爽分析反光，神情专注地微微颔首推演，头顶保持干净自然，",
    en: "animating focused analytical nods while wearing refined gold round scholar glasses with a crisp sweeping lens reflection and a clean head, ",
  },
  resting: {
    zh: "只动画渲染角色安详地闭上双眼、头部极其缓慢轻柔地微低打盹、双耳放松微垂、伴随平稳舒缓的呼吸，",
    en: "animating peaceful closed sleeping eyes, a gentle cozy head droop, relaxed ears, and slow calm breathing, ",
  },
  tired: {
    zh: "只动画渲染角色眼皮困倦半垂、双耳向外放松微耷、轻轻低头叹气，整体身体与构图保持稳定静止，",
    en: "animating heavy half-closed sleepy eyelids, relaxed drooping ears, and a gentle tired sigh while keeping torso and framing steady, ",
  },
};

const SLOWY_GRASS_ACTION_PROMPTS: Partial<Record<AgentPetState, { zh: string; en: string }>> = {
  happy: {
    zh: "只动画渲染慢羊羊开心大笑、脸颊泛起暖粉红晕、双眉高扬、左手欢快微抬，同时头顶白羊毛正中央「啵」地冒出一株嫩绿两叶小草并开出一朵灵光小花，",
    en: "animating Slowy bouncing joyfully with a wide warm smile, rosy cheeks, raised white eyebrows, and a cheerful baby two-leaf green sprout blooming a tiny daisy on top of his wool crown, ",
  },
  thinking: {
    zh: "只动画渲染慢羊羊微微歪头、白眉一高一低、嘟起标志性「3」字思考小嘴，第 0 帧头顶羊毛完全干净，随后正中央「啵」地冒出两片翠绿小芽，再一节一节「咻—咻」往上抽高长出对生绿叶并微微晃动，",
    en: "animating Slowy tilting his head with quizzical asymmetric white eyebrows and his iconic puckered '3' thinking mouth; starting from a 100% clean white wool crown on frame 0, a bright-green two-leaf sprout pops out ('bo!') and stretches upward segment-by-segment ('whoosh!') with gentle swaying leaves, ",
  },
  deep_thinking: {
    zh: "只动画渲染慢羊羊紧皱白眉、嘟起「3」字小嘴、细黑框圆眼镜刷地闪过一道雪白反光；第 0 帧头顶完全干净无草，随后正中央「啵」地破毛冒出两叶嫩芽，接着像按了快进键般「咻！咻！咻！」一节节疯狂蹿高并分杈涌出多株翠绿叶藤，长到极限后受重力优雅弯垂如翠绿柳藤拂过羊角两侧并飘落两片小绿叶，",
    en: "animating Slowy furrowing his white eyebrows with his cute '3' thinking mouth as his black-rimmed round spectacles flash a bright white reflection; starting from a completely clean white wool crown on frame 0, a tender two-leaf green sprout pops out, shoots sky-high segment-by-segment in rapid staggered bursts of leafy green vines, and then bends gracefully downward under gravity draping around his horns with two fluttering falling leaves, ",
  },
  tired: {
    zh: "只动画渲染慢羊羊眼皮困倦下垂、细黑圆框眼镜微微滑落鼻尖、双耳放松低垂，头顶刚长出的那株智慧绿草也失去水分般从翠绿变枯黄并软绵绵弯垂倒伏下来，",
    en: "animating Slowy looking exhausted with his black-rimmed glasses sliding slightly down his nose and his crown wisdom sprout losing vigor, turning weary olive-yellow and wilting limply downward, ",
  },
};

export function isGrassPet(petId: AgentPetId): boolean {
  return petId === "wisdom-sheep";
}

export function getPetImagePrompt(petId: AgentPetId, locale: "zh" | "en"): string {
  return (PET_PROMPT_PROFILES[petId] ?? PET_PROMPT_PROFILES["pixar-corgi"]).imagePrompt[locale];
}

export function getPetVideoPrompt(petId: AgentPetId, state: AgentPetState, locale: "zh" | "en"): string {
  const profile = PET_PROMPT_PROFILES[petId] ?? PET_PROMPT_PROFILES["pixar-corgi"];
  const action = (isGrassPet(petId) && SLOWY_GRASS_ACTION_PROMPTS[state]) || STATE_ACTION_PROMPTS[state];
  if (locale === "en") {
    return `Using this ${profile.subjectEn} (${profile.outfitEn}) reference image ${LOCKED_CAMERA_BASE_EN}${action.en}${PINGPONG_TAIL_EN}`;
  }
  const outfitClause = petId === "wisdom-sheep" ? profile.outfitZh : `身穿${profile.outfitZh}`;
  return `以这张${profile.subjectZh}（${outfitClause}）基准图${LOCKED_CAMERA_BASE_ZH}${action.zh}${PINGPONG_TAIL_ZH}`;
}

export function getPetStateBadge(petId: AgentPetId, state: AgentPetState, locale: "zh" | "en"): string {
  if (isGrassPet(petId)) {
    if (state === "thinking") return locale === "zh" ? "冒智慧草" : "Sprouting";
    if (state === "deep_thinking") return locale === "zh" ? "疯长绿藤" : "Wild Vines";
    if (state === "tired") return locale === "zh" ? "草都蔫了" : "Wilted";
  }
  return AGENT_PET_STATE_META[state].badge[locale];
}

export function getPetStateSpeech(petId: AgentPetId, state: AgentPetState, locale: "zh" | "en"): string {
  if (isGrassPet(petId)) {
    if (state === "happy") {
      return locale === "zh"
        ? "咩嘿嘿～有了好主意，头上智慧草开花啦 ♡"
        : "Baa~ Eureka! My wisdom sprout bloomed a flower ♡";
    }
    if (state === "thinking") {
      return locale === "zh"
        ? "啵！慢羊羊正在绞尽脑汁思考，头上冒出智慧草啦…"
        : "Pop! Chief Slowy is thinking hard—a wisdom sprout popped out…";
    }
    if (state === "deep_thinking") {
      return locale === "zh"
        ? "咻咻咻！深度推理中，慢羊羊头上的草疯狂暴长弯垂啦…"
        : "Whoosh! Deep reasoning—Slowy's crown vines are growing wild…";
    }
    if (state === "tired") {
      return locale === "zh"
        ? "哎呀…累到慢羊羊头上的智慧草都蔫耷拉了，点我看看吧"
        : "Oof… Slowy is so tired even his wisdom grass wilted, click to check";
    }
  }
  return AGENT_PET_STATE_META[state].speech[locale];
}

export const AGENT_PET_STATE_META: Record<AgentPetState, AgentPetStateMeta> = {
  idle: {
    id: "idle",
    label: { zh: "待机", en: "Idle" },
    badge: { zh: "乖巧守候", en: "Ready" },
    speech: { zh: "点我随时召唤 BetterMe Agent ✦", en: "Click me anytime to open BetterMe Agent ✦" },
    videoPrompt: {
      zh: getPetVideoPrompt("pixar-corgi", "idle", "zh"),
      en: getPetVideoPrompt("pixar-corgi", "idle", "en"),
    },
  },
  head_turn: {
    id: "head_turn",
    label: { zh: "转头", en: "Head Turn" },
    badge: { zh: "好奇张望", en: "Curious" },
    speech: { zh: "歪头看看～今天要一起打磨简历吗？", en: "Head tilt~ Polishing your resume today?" },
    videoPrompt: {
      zh: getPetVideoPrompt("pixar-corgi", "head_turn", "zh"),
      en: getPetVideoPrompt("pixar-corgi", "head_turn", "en"),
    },
  },
  happy: {
    id: "happy",
    label: { zh: "开心", en: "Happy" },
    badge: { zh: "超开心", en: "Delighted" },
    speech: { zh: "好耶！太棒啦～开心摇摇小尾巴 ♡", en: "Yay! Awesome job~ Celebrating with you ♡" },
    videoPrompt: {
      zh: getPetVideoPrompt("pixar-corgi", "happy", "zh"),
      en: getPetVideoPrompt("pixar-corgi", "happy", "en"),
    },
  },
  high_five: {
    id: "high_five",
    label: { zh: "击掌", en: "High Five" },
    badge: { zh: "击个掌", en: "High-Five" },
    speech: { zh: "啪！击个掌～心仪 Offer 稳稳拿下 ✦", en: "High-five! Let’s land that dream offer ✦" },
    videoPrompt: {
      zh: getPetVideoPrompt("pixar-corgi", "high_five", "zh"),
      en: getPetVideoPrompt("pixar-corgi", "high_five", "en"),
    },
  },
  thinking: {
    id: "thinking",
    label: { zh: "思考中", en: "Thinking" },
    badge: { zh: "认真思考", en: "Thinking" },
    speech: { zh: "歪头认真思考中，马上帮你理清思路…", en: "Thinking carefully to organize your ideas…" },
    videoPrompt: {
      zh: getPetVideoPrompt("pixar-corgi", "thinking", "zh"),
      en: getPetVideoPrompt("pixar-corgi", "thinking", "en"),
    },
  },
  deep_thinking: {
    id: "deep_thinking",
    label: { zh: "深入思考", en: "Deep Think" },
    badge: { zh: "学者推理", en: "Deep Think" },
    speech: { zh: "戴上学者眼镜，正在为你深度推演方案…", en: "Scholar glasses on—running deep reasoning…" },
    videoPrompt: {
      zh: getPetVideoPrompt("pixar-corgi", "deep_thinking", "zh"),
      en: getPetVideoPrompt("pixar-corgi", "deep_thinking", "en"),
    },
  },
  resting: {
    id: "resting",
    label: { zh: "休息", en: "Resting" },
    badge: { zh: "打盹中", en: "Napping" },
    speech: { zh: "呼呼…小憩一会儿，点我随时醒来 zZ", en: "Zzz… taking a cozy nap, click to wake me" },
    videoPrompt: {
      zh: getPetVideoPrompt("pixar-corgi", "resting", "zh"),
      en: getPetVideoPrompt("pixar-corgi", "resting", "en"),
    },
  },
  tired: {
    id: "tired",
    label: { zh: "疲惫", en: "Tired" },
    badge: { zh: "电量偏低", en: "Low Energy" },
    speech: { zh: "呜…刚才任务有点棘手，点我看看吧", en: "Oof… that task hit a snag, click to check" },
    videoPrompt: {
      zh: getPetVideoPrompt("pixar-corgi", "tired", "zh"),
      en: getPetVideoPrompt("pixar-corgi", "tired", "en"),
    },
  },
};

export interface BuiltInMediaPack {
  poster: string;
  reference: string;
  states: Record<AgentPetState, string>;
}

function makePack(dir: string): BuiltInMediaPack {
  const mediaPath = publicAssetUrl(`pets/${dir}/`);
  return {
    poster: `${mediaPath}poster.webp`,
    reference: `${mediaPath}reference.jpg`,
    states: {
      idle: `${mediaPath}idle.webp`,
      head_turn: `${mediaPath}head_turn.webp`,
      happy: `${mediaPath}happy.webp`,
      high_five: `${mediaPath}high_five.webp`,
      thinking: `${mediaPath}thinking.webp`,
      deep_thinking: `${mediaPath}deep_thinking.webp`,
      resting: `${mediaPath}resting.webp`,
      tired: `${mediaPath}tired.webp`,
    },
  };
}

export const BUILTIN_PET_MEDIA_PACKS: Partial<Record<AgentPetId, BuiltInMediaPack>> = {
  "pixar-corgi": makePack("pixar-corgi"),
  "wisdom-sheep": makePack("wisdom-sheep"),
  "mochi-cat": makePack("mochi-cat"),
  "luna-cat": makePack("luna-cat"),
  "shiba-pup": makePack("shiba-pup"),
  "cloud-bunny": makePack("cloud-bunny"),
};

export interface PetCustomMediaItem {
  key: string;
  petId: AgentPetId;
  state: AgentPetState;
  mimeType: string;
  fileName: string;
  url: string;
  kind: "video" | "image";
  updatedAt: number;
}

interface StoredPetMediaRecord {
  key: string;
  petId: AgentPetId;
  state: AgentPetState;
  mimeType: string;
  fileName: string;
  blob: Blob;
  updatedAt: number;
}

const DB_NAME = "betterme-pet-media-v1";
const STORE_NAME = "clips";
const MAX_MEDIA_BYTES = 24 * 1024 * 1024;
const ALLOWED_MIME_PREFIXES = ["video/mp4", "video/webm", "image/webp", "image/gif", "image/png", "image/jpeg"];

function makeKey(petId: AgentPetId, state: AgentPetState): string {
  return `${petId}:${state}`;
}

export function isVideoMime(mimeType: string, fileName = ""): boolean {
  const m = mimeType.toLowerCase();
  if (m.startsWith("video/")) return true;
  return /\.(mp4|webm|mov)$/i.test(fileName);
}

function openMediaDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: "key" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function loadCustomPetMedia(
  petId: AgentPetId,
): Promise<Partial<Record<AgentPetState, PetCustomMediaItem>>> {
  const db = await openMediaDb();
  if (!db) return {};
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readonly");
      const store = tx.objectStore(STORE_NAME);
      const req = store.getAll();
      req.onsuccess = () => {
        const result: Partial<Record<AgentPetState, PetCustomMediaItem>> = {};
        const rows = (req.result as StoredPetMediaRecord[] | undefined) ?? [];
        for (const row of rows) {
          if (row.petId !== petId || !(row.blob instanceof Blob)) continue;
          const url = URL.createObjectURL(row.blob);
          result[row.state] = {
            key: row.key,
            petId: row.petId,
            state: row.state,
            mimeType: row.mimeType,
            fileName: row.fileName,
            url,
            kind: isVideoMime(row.mimeType, row.fileName) ? "video" : "image",
            updatedAt: row.updatedAt,
          };
        }
        resolve(result);
      };
      req.onerror = () => resolve({});
    } catch {
      resolve({});
    }
  });
}

export async function saveCustomPetMedia(
  petId: AgentPetId,
  state: AgentPetState,
  file: File,
): Promise<{ ok: true; item: PetCustomMediaItem } | { ok: false; error: "type" | "size" | "storage" }> {
  const mime = (file.type || "").toLowerCase();
  const validByMime = ALLOWED_MIME_PREFIXES.some(prefix => mime.startsWith(prefix));
  const validByExt = /\.(mp4|webm|webp|gif|png|jpe?g)$/i.test(file.name);
  if (!validByMime && !validByExt) {
    return { ok: false, error: "type" };
  }
  if (file.size > MAX_MEDIA_BYTES) {
    return { ok: false, error: "size" };
  }
  const key = makeKey(petId, state);
  const effectiveMime = mime || (isVideoMime("", file.name) ? "video/mp4" : "image/webp");
  const record: StoredPetMediaRecord = {
    key,
    petId,
    state,
    mimeType: effectiveMime,
    fileName: file.name,
    blob: file,
    updatedAt: Date.now(),
  };

  const db = await openMediaDb();
  if (db) {
    const saved = await new Promise<boolean>((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, "readwrite");
        tx.objectStore(STORE_NAME).put(record);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      } catch {
        resolve(false);
      }
    });
    if (!saved) return { ok: false, error: "storage" };
  }

  return {
    ok: true,
    item: {
      key,
      petId,
      state,
      mimeType: effectiveMime,
      fileName: file.name,
      url: URL.createObjectURL(file),
      kind: isVideoMime(effectiveMime, file.name) ? "video" : "image",
      updatedAt: record.updatedAt,
    },
  };
}

export async function deleteCustomPetMedia(petId: AgentPetId, state: AgentPetState): Promise<void> {
  const db = await openMediaDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).delete(makeKey(petId, state));
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export function revokeCustomMediaUrls(map: Partial<Record<AgentPetState, PetCustomMediaItem>>): void {
  for (const item of Object.values(map)) {
    if (item?.url?.startsWith("blob:")) {
      try {
        URL.revokeObjectURL(item.url);
      } catch {
        // ignore
      }
    }
  }
}
