import {
  BookOpen,
  Coffee,
  Gift,
  Home,
  Landmark,
  Plane,
  ShoppingBasket,
  Smartphone,
  Stethoscope,
  Ticket,
  TrainFront,
  Utensils,
  Wallet,
  Baby,
  CircleParking,
  Droplets,
  Dumbbell,
  Flame,
  Fuel,
  Package,
  PawPrint,
  Scissors,
  Shirt,
  Wifi,
  Wrench,
  Zap,
} from "@/lib/ink-icons";
import { type LucideIcon } from "lucide-react";

export type DailySceneTone = "amber" | "sky" | "emerald" | "rose" | "violet" | "slate" | "teal";

export type DailySceneGroup = "utilities" | "food" | "mobility" | "life";

export interface DailySceneToneTokens {
  fg: string;
  bg: string;
}

/**
 * 语义 Soft Duotone 色调映射（全部指向 style.css 预校准的浅/深色 WCAG AA 令牌，零硬编码 hex）。
 */
export const DAILY_SCENE_TONE_STYLES: Readonly<Record<DailySceneTone, DailySceneToneTokens>> = {
  amber: { fg: "var(--cat-3)", bg: "var(--cat-3-bg)" },
  sky: { fg: "var(--cat-6)", bg: "var(--cat-6-bg)" },
  emerald: { fg: "var(--state-positive)", bg: "var(--state-success-bg)" },
  rose: { fg: "var(--cat-5)", bg: "var(--cat-5-bg)" },
  violet: { fg: "var(--cat-8)", bg: "var(--cat-8-bg)" },
  slate: { fg: "var(--state-neutral)", bg: "var(--state-neutral-bg)" },
  teal: { fg: "var(--cat-2)", bg: "var(--cat-2-bg)" },
};

export interface DailySceneIcon {
  key: string;
  label: string;
  group: DailySceneGroup;
  tone: DailySceneTone;
  icon: LucideIcon;
  keywords: readonly string[];
}

export const DAILY_SCENE_ICONS: readonly DailySceneIcon[] = [
  // —— 水电煤与居住 ——
  {
    key: "gas",
    label: "燃气煤气",
    group: "utilities",
    tone: "amber",
    icon: Flame,
    keywords: ["燃气", "煤气", "天然气", "液化气", "燃气费", "煤气费"],
  },
  {
    key: "water",
    label: "水费饮水",
    group: "utilities",
    tone: "sky",
    icon: Droplets,
    keywords: ["水费", "自来水", "桶装水", "净水", "水务"],
  },
  {
    key: "electricity",
    label: "电费充电",
    group: "utilities",
    tone: "amber",
    icon: Zap,
    keywords: ["电费", "充电", "电表", "供电", "充电桩"],
  },
  {
    key: "housing",
    label: "物业房租",
    group: "utilities",
    tone: "teal",
    icon: Home,
    keywords: ["物业", "房租", "供暖", "暖气", "取暖", "物业费", "租金"],
  },
  {
    key: "broadband",
    label: "宽带网络",
    group: "utilities",
    tone: "sky",
    icon: Wifi,
    keywords: ["宽带", "网费", "光纤", "网络费", "路由器"],
  },
  {
    key: "phone",
    label: "话费流量",
    group: "utilities",
    tone: "violet",
    icon: Smartphone,
    keywords: ["话费", "流量", "充值", "手机费", "通讯费"],
  },

  // —— 餐饮与日用采购 ——
  {
    key: "canteen",
    label: "食堂餐馆",
    group: "food",
    tone: "amber",
    icon: Utensils,
    keywords: [
      "食堂",
      "面馆",
      "快餐",
      "早餐",
      "午餐",
      "晚餐",
      "盒饭",
      "外卖",
      "餐馆",
      "小吃",
      "米粉",
      "饺子",
      "烧烤",
      "火锅",
      "饭店",
      "餐厅",
      "包子",
      "拉面",
      "麻辣烫",
      "简餐",
    ],
  },
  {
    key: "coffee",
    label: "咖啡茶饮",
    group: "food",
    tone: "amber",
    icon: Coffee,
    keywords: ["咖啡", "奶茶", "茶饮", "果汁", "饮品", "甜品", "烘焙", "面包", "蛋糕"],
  },
  {
    key: "grocery",
    label: "买菜生鲜",
    group: "food",
    tone: "emerald",
    icon: ShoppingBasket,
    keywords: ["买菜", "生鲜", "水果", "超市", "便利店", "菜市场", "零食", "果蔬", "农贸"],
  },

  // —— 通勤、用车与差旅 ——
  {
    key: "parking",
    label: "停车泊车",
    group: "mobility",
    tone: "slate",
    icon: CircleParking,
    keywords: ["停车", "车位", "泊车", "停车场", "停车费"],
  },
  {
    key: "fuel",
    label: "加油养车",
    group: "mobility",
    tone: "amber",
    icon: Fuel,
    keywords: ["加油", "高速", "etc", "过路费", "洗车", "保养", "修车", "汽修", "油费"],
  },
  {
    key: "transit",
    label: "地铁公交",
    group: "mobility",
    tone: "sky",
    icon: TrainFront,
    keywords: ["地铁", "公交", "轻轨", "通勤", "一卡通", "乘车码", "出租车", "打车"],
  },
  {
    key: "flight",
    label: "机票酒店",
    group: "mobility",
    tone: "sky",
    icon: Plane,
    keywords: ["机票", "航班", "火车", "高铁", "酒店", "民宿", "宾馆", "动车"],
  },

  // —— 医疗、生活服务与收入 ——
  {
    key: "medical",
    label: "医疗药店",
    group: "life",
    tone: "rose",
    icon: Stethoscope,
    keywords: ["医院", "药店", "买药", "挂号", "体检", "牙科", "门诊", "诊所", "药房", "口腔"],
  },
  {
    key: "haircut",
    label: "理发美发",
    group: "life",
    tone: "violet",
    icon: Scissors,
    keywords: ["理发", "剪发", "美发", "美容", "美甲", "造型", "发廊", "洗剪吹"],
  },
  {
    key: "fitness",
    label: "健身运动",
    group: "life",
    tone: "emerald",
    icon: Dumbbell,
    keywords: ["健身", "游泳", "瑜伽", "羽毛球", "运动", "篮球", "网球", "球馆", "私教"],
  },
  {
    key: "pet",
    label: "宠物萌宠",
    group: "life",
    tone: "amber",
    icon: PawPrint,
    keywords: ["宠物", "猫粮", "狗粮", "猫砂", "兽医", "宠物医院", "寄养"],
  },
  {
    key: "book",
    label: "图书课程",
    group: "life",
    tone: "violet",
    icon: BookOpen,
    keywords: ["书店", "图书", "课程", "培训", "学费", "网课", "教材", "考试", "文具"],
  },
  {
    key: "parcel",
    label: "快递邮寄",
    group: "life",
    tone: "slate",
    icon: Package,
    keywords: ["快递", "邮寄", "寄件", "同城闪送", "跑腿", "物流", "驿站", "包裹"],
  },
  {
    key: "gift",
    label: "红包礼物",
    group: "life",
    tone: "rose",
    icon: Gift,
    keywords: ["红包", "礼物", "礼金", "转账", "份子钱", "鲜花", "花店"],
  },
  {
    key: "movie",
    label: "电影演出",
    group: "life",
    tone: "violet",
    icon: Ticket,
    keywords: ["电影", "影院", "演出", "门票", "ktv", "演唱会", "话剧", "展览", "景区"],
  },
  {
    key: "salary",
    label: "工资奖金",
    group: "life",
    tone: "emerald",
    icon: Wallet,
    keywords: ["工资", "薪资", "奖金", "报销", "分红", "年终奖", "补贴", "津贴", "稿费"],
  },
  {
    key: "clothing",
    label: "服饰洗衣",
    group: "life",
    tone: "violet",
    icon: Shirt,
    keywords: ["干洗", "洗衣", "服装", "衣帽", "裁缝", "鞋店", "服饰"],
  },
  {
    key: "repair",
    label: "维修家政",
    group: "life",
    tone: "slate",
    icon: Wrench,
    keywords: ["维修", "家政", "保洁", "开锁", "搬家", "疏通", "五金", "水电工"],
  },
  {
    key: "childcare",
    label: "母婴亲子",
    group: "life",
    tone: "rose",
    icon: Baby,
    keywords: ["母婴", "奶粉", "尿不湿", "托育", "幼儿园", "早教", "童装"],
  },
  {
    key: "tax",
    label: "税费政务",
    group: "life",
    tone: "slate",
    icon: Landmark,
    keywords: ["个税", "税务", "社保", "公积金", "交管", "罚款", "签证", "护照"],
  },
] as const;

const DAILY_SCENE_MAP: Readonly<Record<string, DailySceneIcon>> = Object.fromEntries(
  DAILY_SCENE_ICONS.map((scene) => [scene.key, scene]),
);

const NORMALIZED_INDEX = DAILY_SCENE_ICONS.map((scene) => ({
  scene,
  keywords: scene.keywords.map((k) => k.normalize("NFKC").trim().toLowerCase()).filter(Boolean),
}));

/** 按 key 查找日常场景图标（供 EntityAvatar `scene:<key>` 预设使用）。 */
export function getDailySceneByKey(key: string | null | undefined): DailySceneIcon | null {
  if (!key) return null;
  return DAILY_SCENE_MAP[key.trim().toLowerCase()] ?? null;
}

/**
 * 匹配非品牌日常消费场景（燃气费、水费、公司食堂、楼下面馆、停车等）。
 * 最长关键词优先命中（例如「宠物医院」优先命中 pet 而非 medical）。
 */
export function matchDailyScene(merchant: string | null | undefined): DailySceneIcon | null {
  if (!merchant) return null;
  const normalized = merchant.normalize("NFKC").trim().toLowerCase();
  if (!normalized) return null;

  let best: { scene: DailySceneIcon; len: number } | null = null;
  for (const { scene, keywords } of NORMALIZED_INDEX) {
    for (const kw of keywords) {
      if (normalized.includes(kw) && (!best || kw.length > best.len)) {
        best = { scene, len: kw.length };
      }
    }
  }
  return best ? best.scene : null;
}
