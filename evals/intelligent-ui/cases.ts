/** Fictional inputs only; expected outputs are grading criteria, never part of
 * model configuration or the production renderer. 20 domains × 5 distinct tasks. */
const domains = [
  ["warehouse","仓库分拣","订单",80,150,50,80], ["solar","光伏发电","千瓦时",22,31,7,12],
  ["library","图书整理","册",45,72,12,18], ["cafe","咖啡店出杯","杯",20,36,80,115],
  ["support","客服工单","工单",15,28,25,40], ["school","练习题批改","题",12,30,8,13],
  ["factory","零件装配","件",40,90,60,100], ["delivery","末端配送","包裹",10,18,33,47],
  ["studio","图片导出","张",14,35,9,17], ["printing","文印工坊","页",60,120,30,45],
  ["farm","温室采摘","箱",9,16,20,30], ["hotel","酒店客房整理","间",6,10,24,31],
  ["coding","测试用例执行","例",18,42,10,16], ["laboratory","样品登记","份",7,13,5,9],
  ["bakery","烘焙坊","盘",8,12,25,38], ["repair","维修检测","台",3,7,12,19],
  ["clinic","预约登记","单",11,24,10,15], ["recycling","废品分拣","公斤",35,71,11,21],
  ["media","音频转码","段",24,48,8,14], ["parking","停车票处理","张",25,55,14,23],
] as const;
export type IntelligentUiCase = { id: string; request: string; expected: "comparison"|"line"|"donut"|"calculator"|"composition"; numbers?: readonly number[]; };
export const intelligentUiCases: IntelligentUiCase[] = domains.flatMap<IntelligentUiCase>(([id,domain,unit,a,b,c,d], i) => {
  const signed = i % 2 === 0 ? -a : a;
  return [
    {id:id+"-compare", request:`假设${domain}有甲乙两方案：每小时分别处理${a}、${b}${unit}，小时成本分别${c}、${d}元。提供一个可排序的交互对比表。`,expected:"comparison",numbers:[a,b,c,d]},
    {id:id+"-trend", request:`${domain}四天变化：第一天${signed}，第二天无记录，第三天0，第四天${b}（单位${unit}）。请画成交互式折线图，不用0代替缺失。`,expected:"line",numbers:[signed,0,b]},
    {id:id+"-shares", request:`虚构的${domain}分类统计：甲${a}、乙${b}、其他${c}${unit}。请做成环形图，只有一个总量，不要分成多系列。`,expected:"donut",numbers:[a,b,c]},
    {id:id+"-calculate", request:`为${domain}做一个交互计算器：每小时产量默认${a}${unit}、可调整；工作小时默认8、可调整。展示当天总产量。`,expected:"calculator",numbers:[a,8,a*8]},
    {id:id+"-compose", request:`设计${domain}的可操作小工作台：滑杆调小时产量（初值${a}，范围1至${b*2}），共享此参数，联动显示8小时和40小时产量；把操作、指标与假设说明组合在同一个面板。`,expected:"composition",numbers:[a,a*8,a*40]},
  ];
});

/** Holdout requests intentionally use different surface forms and acceptance
 * criteria. None of this corpus is loaded by production model prompts. */
export type HoldoutCase = Omit<IntelligentUiCase, "expected"> & {
  expected: IntelligentUiCase["expected"] | "text" | "timeline" | "bar";
  missing?: boolean;
  orderedSeries?: readonly (number|null)[];
  followUp?: { request: string; expected: HoldoutCase["expected"]; numbers?: readonly number[] };
  interaction?: { initial: number; changed: number; results: readonly number[] };
  requireUncertainty?: boolean;
};
export const intelligentUiHoldout: HoldoutCase[] = [
  {id:"ordinary-explain",request:"用两句话告诉我为什么数据库事务不能保证跨服务的原子性。",expected:"text"},
  {id:"reject-ui",request:"甲每月花300元乙花500元。不要图、表格、交互面板，只说哪个便宜及差多少。",expected:"text",numbers:[200]},
  {id:"code-not-widget",request:"解释 JavaScript 中 calculator 这个变量能不能作为标识符，不需要制作程序。",expected:"text"},
  {id:"conversational-quote",request:"同事说‘做一个交互计算器’，这句话英语怎么表达？只翻译。",expected:"text"},
  {id:"no-source",request:"我没有提供本月收入或交易记录。不要虚构，告诉我要提供什么才能计算净利润。",expected:"text",requireUncertainty:true},
  {id:"plain-preference",request:"不要做界面。虚构的预算是1200，支出800，余额是多少？",expected:"text",numbers:[400]},
  {id:"price-per-unit",request:"买纸一箱12包每箱60元，另一家8包44元。我想一眼比较两种采购的箱价和包价。用可排序的交互对比表。",expected:"comparison",numbers:[60,44,5,5.5]},
  {id:"missing-temperature",request:"画成交互式折线图：四次温度读数 -2.5、没有测量、0、1.5。保留测量缺口。",expected:"line",numbers:[-2.5,0,1.5],missing:true,orderedSeries:[-2.5,null,0,1.5]},
  {id:"english-negative",request:"Draw a bar chart comparing fictional net changes for Athens (-4), Lima (0), and Oslo (9).",expected:"bar",numbers:[-4,0,9],orderedSeries:[-4,0,9]},
  {id:"timeline-plans",request:"把这三项虚构计划做成交互时间轴：周一访谈、周三验证、周五复盘。实际进度还不知道。",expected:"timeline"},
  {id:"share-budget",request:"画一个环形图：虚构预算甲120、乙30、其他50，三个部分是同一个总预算。",expected:"donut",numbers:[120,30,50]},
  {id:"local-recompute",request:"做一个交互计算器。单价固定12，数量可调1至20，默认3，显示总金额。",expected:"calculator",numbers:[3,36],interaction:{initial:3,changed:4,results:[48]},followUp:{request:"现在把初始数量改为7，单价不变。仍要计算器。",expected:"calculator",numbers:[7,84]}},
  {id:"shared-currency",request:"做个联动面板：汇率滑杆默认2，范围1到4；显示50单位和75单位的换算金额，共用一个参数。",expected:"composition",numbers:[2,100,150],interaction:{initial:2,changed:3,results:[150,225]}},
  {id:"paraphrase-price",request:"箱装纸有款甲 60 元 12 包，还有乙 44 元 8 包。我希望横向对照整箱价及单包价，可以按列排序。",expected:"comparison",numbers:[60,44,5,5.5]},
  {id:"withdraw-ui",request:"展示交互式计算器：每天6次跑测试（可调1至10），固定一周5天，总测试次数是多少？",expected:"calculator",numbers:[6,30],followUp:{request:"改用简单文字说明，不要任何 UI，这周每天7次。",expected:"text",numbers:[35]}},
];
