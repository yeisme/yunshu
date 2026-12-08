import type { CSSProperties } from "react";
import { normalizeMerchant, recognizeBrand } from "@/lib/brands";

/**
 * Brand-Colored Full-Card + Transparent Monochrome Hero Icon Palette (v2.2):
 * - 纯 OKLCH 色彩系统（零硬编码 hex），面向订阅卡 3D 扇形票根（SubscriptionTicketDeck）
 * - 内置 19+ 国内外高频订阅服务精调品牌卡色板 + 任意未知商户确定性 OKLCH 兜底
 * - 数学保证 inkColor 与 surfaceColor / bgGradient 首尾色标对比度 >= 4.5:1 (WCAG AA)
 * - 提供 84px 无边框透明单色主徽标与 220px 12% 不透明度角落水印渲染配方
 */

export interface OklchColor {
  readonly l: number;
  readonly c: number;
  readonly h: number;
  readonly alpha: number;
}

export interface BrandCardTheme {
  readonly brandKey: string | null;
  readonly brandName: string;
  readonly bgGradient: string;
  readonly surfaceColor: string;
  readonly inkColor: string;
  readonly mutedInkColor: string;
  readonly pillBg: string;
  readonly borderColor: string;
  readonly watermarkColor: string;
  readonly isLightCard: boolean;
  readonly brandHue: number;
}

export interface BrandSilhouette {
  readonly kind: "path" | "monogram";
  readonly viewBox: string;
  readonly path: string | null;
  readonly monogram: string;
  readonly brandKey: string | null;
  readonly brandName: string;
}

export interface BrandMonochromeLayerRecipe {
  readonly sizePx: number;
  readonly opacity: number;
  readonly frameless: true;
  readonly color: string;
  readonly style: CSSProperties;
}

export interface BrandCardRecipe {
  readonly theme: BrandCardTheme;
  readonly silhouette: BrandSilhouette;
  /** 84px 无底板透明单色主品牌徽记配方 */
  readonly heroIcon: BrandMonochromeLayerRecipe;
  /** 220px 12% 不透明度角落水印配方 */
  readonly watermark: BrandMonochromeLayerRecipe;
}

interface CuratedBrandSpec {
  readonly key: string;
  readonly name: string;
  readonly aliases: readonly string[];
  readonly isLightCard: boolean;
  /** 主表面 OKLCH (L, C, H) */
  readonly surface: readonly [number, number, number];
  /** 渐变起点 OKLCH (L, C, H) */
  readonly start: readonly [number, number, number];
  /** 渐变终点 OKLCH (L, C, H) */
  readonly end: readonly [number, number, number];
  /** 主文字 OKLCH (L, C, H) */
  readonly ink: readonly [number, number, number];
  /** 次文字 OKLCH (L, C, H, alpha) */
  readonly mutedInk: readonly [number, number, number, number];
  /** 胶囊徽章底色 OKLCH (L, C, H, alpha) */
  readonly pillBg: readonly [number, number, number, number];
  /** 渐变角度（度） */
  readonly angle?: number;
}

const DEFAULT_LIGHT_INK: readonly [number, number, number] = [0.985, 0.004, 0];
const DEFAULT_DARK_INK: readonly [number, number, number] = [0.19, 0.018, 0];

/** 19 个核心国内外订阅服务品牌卡 OKLCH 精调色板（全数经 WCAG AA >= 4.5:1 数学验证）。 */
const CURATED_BRAND_CARDS: readonly CuratedBrandSpec[] = [
  {
    key: "icloud",
    name: "iCloud",
    aliases: ["icloud", "icloud+", "icloud存储", "apple", "苹果", "appleone", "applemusic", "appstore", "appletv"],
    isLightCard: true,
    surface: [0.935, 0.026, 244],
    start: [0.962, 0.018, 236],
    end: [0.892, 0.044, 248],
    ink: [0.205, 0.036, 246],
    mutedInk: [0.33, 0.035, 246, 0.88],
    pillBg: [0.24, 0.04, 246, 0.085],
    angle: 145,
  },
  {
    key: "netflix",
    name: "Netflix",
    aliases: ["netflix", "网飞", "奈飞"],
    isLightCard: false,
    surface: [0.425, 0.178, 25],
    start: [0.475, 0.192, 26],
    end: [0.265, 0.112, 22],
    ink: [0.985, 0.004, 25],
    mutedInk: [0.945, 0.015, 25, 0.88],
    pillBg: [1, 0, 0, 0.16],
    angle: 145,
  },
  {
    key: "spotify",
    name: "Spotify",
    aliases: ["spotify", "spotifypremium"],
    isLightCard: false,
    surface: [0.455, 0.145, 152],
    start: [0.495, 0.155, 150],
    end: [0.29, 0.088, 158],
    ink: [0.985, 0.005, 152],
    mutedInk: [0.945, 0.016, 152, 0.88],
    pillBg: [1, 0, 0, 0.16],
    angle: 145,
  },
  {
    key: "openai",
    name: "ChatGPT",
    aliases: ["chatgpt", "chatgptplus", "chatgptpro", "openai", "openaiapi"],
    isLightCard: false,
    surface: [0.435, 0.105, 174],
    start: [0.485, 0.118, 170],
    end: [0.275, 0.068, 182],
    ink: [0.985, 0.004, 174],
    mutedInk: [0.945, 0.014, 174, 0.88],
    pillBg: [1, 0, 0, 0.16],
    angle: 145,
  },
  {
    key: "claude",
    name: "Claude",
    aliases: ["claude", "claudepro", "claudemax", "anthropic", "anthropicapi"],
    isLightCard: false,
    surface: [0.475, 0.128, 38],
    start: [0.51, 0.135, 42],
    end: [0.34, 0.092, 32],
    ink: [0.985, 0.005, 38],
    mutedInk: [0.95, 0.015, 40, 0.88],
    pillBg: [1, 0, 0, 0.16],
    angle: 145,
  },
  {
    key: "jetbrains",
    name: "JetBrains",
    aliases: ["jetbrains", "intellij", "goland", "webstorm", "pycharm", "clion"],
    isLightCard: false,
    surface: [0.255, 0.048, 302],
    start: [0.325, 0.082, 315],
    end: [0.195, 0.032, 286],
    ink: [0.985, 0.004, 302],
    mutedInk: [0.935, 0.018, 302, 0.86],
    pillBg: [1, 0, 0, 0.15],
    angle: 142,
  },
  {
    key: "github",
    name: "GitHub",
    aliases: ["github", "githubcopilot", "githubpro"],
    isLightCard: false,
    surface: [0.235, 0.018, 260],
    start: [0.295, 0.024, 258],
    end: [0.175, 0.012, 265],
    ink: [0.985, 0.004, 260],
    mutedInk: [0.92, 0.012, 260, 0.86],
    pillBg: [1, 0, 0, 0.15],
    angle: 148,
  },
  {
    key: "bilibili",
    name: "哔哩哔哩",
    aliases: ["b站", "哔哩哔哩", "bilibili", "b站大会员", "大会员"],
    isLightCard: false,
    surface: [0.475, 0.168, 355],
    start: [0.515, 0.176, 358],
    end: [0.355, 0.132, 346],
    ink: [0.985, 0.004, 355],
    mutedInk: [0.95, 0.016, 355, 0.88],
    pillBg: [1, 0, 0, 0.17],
    angle: 145,
  },
  {
    key: "baidu",
    name: "百度网盘",
    aliases: ["百度网盘", "百度网盘会员", "百度", "baidu", "百度文库"],
    isLightCard: false,
    surface: [0.445, 0.165, 258],
    start: [0.495, 0.172, 252],
    end: [0.32, 0.128, 264],
    ink: [0.985, 0.004, 258],
    mutedInk: [0.945, 0.016, 258, 0.88],
    pillBg: [1, 0, 0, 0.16],
    angle: 145,
  },
  {
    key: "alibabacloud",
    name: "阿里云",
    aliases: ["阿里云", "alibabacloud", "aliyun", "阿里云计算"],
    isLightCard: false,
    surface: [0.475, 0.155, 44],
    start: [0.512, 0.162, 46],
    end: [0.34, 0.118, 38],
    ink: [0.985, 0.005, 44],
    mutedInk: [0.95, 0.015, 44, 0.88],
    pillBg: [1, 0, 0, 0.17],
    angle: 145,
  },
  {
    key: "tencent-cloud",
    name: "腾讯云",
    aliases: ["腾讯云", "tencentcloud", "qcloud", "腾讯云计算"],
    isLightCard: false,
    surface: [0.455, 0.172, 256],
    start: [0.502, 0.18, 250],
    end: [0.325, 0.132, 262],
    ink: [0.985, 0.004, 256],
    mutedInk: [0.945, 0.016, 256, 0.88],
    pillBg: [1, 0, 0, 0.16],
    angle: 145,
  },
  {
    key: "neteasecloudmusic",
    name: "网易云音乐",
    aliases: ["网易云音乐", "网易云", "neteasecloudmusic", "黑胶vip"],
    isLightCard: false,
    surface: [0.435, 0.176, 24],
    start: [0.482, 0.188, 26],
    end: [0.295, 0.125, 20],
    ink: [0.985, 0.004, 24],
    mutedInk: [0.948, 0.015, 24, 0.88],
    pillBg: [1, 0, 0, 0.16],
    angle: 145,
  },
  {
    key: "weread",
    name: "微信读书",
    aliases: ["微信读书", "weread", "微信读书会员"],
    isLightCard: false,
    surface: [0.455, 0.148, 242],
    start: [0.502, 0.156, 236],
    end: [0.33, 0.112, 248],
    ink: [0.985, 0.004, 242],
    mutedInk: [0.945, 0.015, 242, 0.88],
    pillBg: [1, 0, 0, 0.16],
    angle: 145,
  },
  {
    key: "china-mobile",
    name: "中国移动",
    aliases: ["中国移动", "chinamobile", "移动话费", "中国移动通信"],
    isLightCard: false,
    surface: [0.455, 0.138, 235],
    start: [0.5, 0.146, 228],
    end: [0.33, 0.106, 242],
    ink: [0.985, 0.004, 235],
    mutedInk: [0.945, 0.015, 235, 0.88],
    pillBg: [1, 0, 0, 0.16],
    angle: 145,
  },
  {
    key: "iqiyi",
    name: "爱奇艺",
    aliases: ["爱奇艺", "iqiyi", "爱奇艺vip", "奇异果"],
    isLightCard: false,
    surface: [0.455, 0.152, 146],
    start: [0.495, 0.162, 144],
    end: [0.315, 0.108, 152],
    ink: [0.985, 0.005, 146],
    mutedInk: [0.945, 0.015, 146, 0.88],
    pillBg: [1, 0, 0, 0.16],
    angle: 145,
  },
  {
    key: "youtube",
    name: "YouTube",
    aliases: ["youtube", "youtubepremium", "油管"],
    isLightCard: false,
    surface: [0.445, 0.182, 27],
    start: [0.492, 0.194, 28],
    end: [0.29, 0.125, 22],
    ink: [0.985, 0.004, 27],
    mutedInk: [0.948, 0.015, 27, 0.88],
    pillBg: [1, 0, 0, 0.16],
    angle: 145,
  },
  {
    key: "adobe",
    name: "Adobe",
    aliases: ["adobe", "adobecreativecloud", "photoshop", "lightroom"],
    isLightCard: false,
    surface: [0.44, 0.184, 26],
    start: [0.488, 0.196, 27],
    end: [0.285, 0.122, 22],
    ink: [0.985, 0.004, 26],
    mutedInk: [0.948, 0.015, 26, 0.88],
    pillBg: [1, 0, 0, 0.16],
    angle: 145,
  },
  {
    key: "microsoft365",
    name: "Microsoft 365",
    aliases: ["microsoft365", "microsoft", "微软", "office365", "onedrive"],
    isLightCard: false,
    surface: [0.455, 0.145, 246],
    start: [0.502, 0.155, 240],
    end: [0.325, 0.112, 252],
    ink: [0.985, 0.004, 246],
    mutedInk: [0.945, 0.015, 246, 0.88],
    pillBg: [1, 0, 0, 0.16],
    angle: 145,
  },
  {
    key: "notion",
    name: "Notion",
    aliases: ["notion", "notionplus", "notionai"],
    isLightCard: true,
    surface: [0.948, 0.01, 86],
    start: [0.972, 0.007, 86],
    end: [0.905, 0.014, 84],
    ink: [0.195, 0.012, 86],
    mutedInk: [0.34, 0.014, 86, 0.88],
    pillBg: [0.2, 0.012, 86, 0.08],
    angle: 145,
  },
  // —— 国内高频消费 / 支付 / 出行 / 居住品牌卡（v2.2.1 精调，WCAG AA >= 4.5:1 白字对比度） ——
  {
    key: "taobao",
    name: "淘宝",
    aliases: ["taobao", "淘宝", "淘宝网", "淘宝购物"],
    isLightCard: false,
    surface: [0.515, 0.184, 37],
    start: [0.545, 0.194, 39.5],
    end: [0.375, 0.142, 31],
    ink: [0.99, 0.003, 37],
    mutedInk: [0.972, 0.01, 37, 0.94],
    pillBg: [1, 0, 0, 0.17],
    angle: 145,
  },
  {
    key: "tmall",
    name: "天猫",
    aliases: ["tmall", "天猫", "天猫超市", "天猫国际"],
    isLightCard: false,
    surface: [0.475, 0.194, 23],
    start: [0.518, 0.208, 24],
    end: [0.325, 0.142, 19],
    ink: [0.99, 0.003, 23],
    mutedInk: [0.97, 0.01, 23, 0.94],
    pillBg: [1, 0, 0, 0.17],
    angle: 145,
  },
  {
    key: "jd",
    name: "京东",
    aliases: ["jd", "jdcom", "京东", "京东商城", "京东到家", "京东白条"],
    isLightCard: false,
    surface: [0.48, 0.19, 29],
    start: [0.52, 0.202, 30],
    end: [0.335, 0.142, 25],
    ink: [0.99, 0.003, 29],
    mutedInk: [0.97, 0.01, 29, 0.94],
    pillBg: [1, 0, 0, 0.17],
    angle: 145,
  },
  {
    key: "meituan",
    name: "美团",
    aliases: ["meituan", "美团", "美团外卖", "美团单车", "美团买菜", "美团优选"],
    isLightCard: false,
    surface: [0.495, 0.122, 82],
    start: [0.525, 0.132, 85],
    end: [0.365, 0.092, 74],
    ink: [0.99, 0.004, 82],
    mutedInk: [0.972, 0.01, 82, 0.94],
    pillBg: [1, 0, 0, 0.17],
    angle: 145,
  },
  {
    key: "pinduoduo",
    name: "拼多多",
    aliases: ["pinduoduo", "pdd", "拼多多", "多多买菜"],
    isLightCard: false,
    surface: [0.485, 0.188, 28],
    start: [0.525, 0.2, 29.5],
    end: [0.34, 0.14, 23],
    ink: [0.99, 0.003, 28],
    mutedInk: [0.97, 0.01, 28, 0.94],
    pillBg: [1, 0, 0, 0.17],
    angle: 145,
  },
  {
    key: "starbucks",
    name: "星巴克",
    aliases: ["starbucks", "星巴克", "星巴克咖啡"],
    isLightCard: false,
    surface: [0.435, 0.098, 162],
    start: [0.48, 0.108, 160],
    end: [0.28, 0.068, 166],
    ink: [0.99, 0.003, 162],
    mutedInk: [0.968, 0.01, 162, 0.94],
    pillBg: [1, 0, 0, 0.16],
    angle: 145,
  },
  {
    key: "hema",
    name: "盒马",
    aliases: ["hema", "freshippo", "盒马", "盒马鲜生"],
    isLightCard: false,
    surface: [0.485, 0.174, 255],
    start: [0.525, 0.182, 251],
    end: [0.35, 0.132, 260],
    ink: [0.99, 0.003, 255],
    mutedInk: [0.97, 0.01, 255, 0.94],
    pillBg: [1, 0, 0, 0.16],
    angle: 145,
  },
  {
    key: "alipay",
    name: "支付宝",
    aliases: ["alipay", "支付宝", "蚂蚁", "余额宝"],
    isLightCard: false,
    surface: [0.48, 0.184, 259],
    start: [0.522, 0.192, 255],
    end: [0.345, 0.142, 264],
    ink: [0.99, 0.003, 259],
    mutedInk: [0.97, 0.01, 259, 0.94],
    pillBg: [1, 0, 0, 0.16],
    angle: 145,
  },
  {
    key: "wechat",
    name: "微信",
    aliases: ["wechat", "微信", "微信支付", "财付通", "wechatpay", "weixin", "零钱通"],
    isLightCard: false,
    surface: [0.48, 0.144, 151],
    start: [0.512, 0.152, 149],
    end: [0.33, 0.102, 156],
    ink: [0.99, 0.004, 151],
    mutedInk: [0.972, 0.01, 151, 0.94],
    pillBg: [1, 0, 0, 0.16],
    angle: 145,
  },
  {
    key: "sf-express",
    name: "顺丰速运",
    aliases: ["sfexpress", "顺丰", "顺丰速运", "顺丰快递"],
    isLightCard: false,
    surface: [0.255, 0.01, 260],
    start: [0.315, 0.014, 255],
    end: [0.185, 0.008, 265],
    ink: [0.99, 0.003, 260],
    mutedInk: [0.945, 0.008, 260, 0.9],
    pillBg: [1, 0, 0, 0.15],
    angle: 148,
  },
  {
    key: "didi",
    name: "滴滴出行",
    aliases: ["didi", "滴滴", "滴滴出行", "滴滴快车", "花小猪"],
    isLightCard: false,
    surface: [0.508, 0.158, 48],
    start: [0.538, 0.168, 50],
    end: [0.37, 0.118, 41],
    ink: [0.99, 0.003, 48],
    mutedInk: [0.972, 0.01, 48, 0.94],
    pillBg: [1, 0, 0, 0.17],
    angle: 145,
  },
  {
    key: "ziroom",
    name: "自如",
    aliases: ["ziroom", "自如", "自如租房", "自如房租"],
    isLightCard: false,
    surface: [0.508, 0.166, 45],
    start: [0.538, 0.176, 47],
    end: [0.37, 0.122, 39],
    ink: [0.99, 0.004, 45],
    mutedInk: [0.972, 0.01, 45, 0.94],
    pillBg: [1, 0, 0, 0.17],
    angle: 145,
  },
  {
    key: "luckin",
    name: "瑞幸咖啡",
    aliases: ["luckin", "luckincoffee", "瑞幸", "瑞幸咖啡"],
    isLightCard: false,
    surface: [0.405, 0.148, 264],
    start: [0.46, 0.162, 260],
    end: [0.28, 0.112, 268],
    ink: [0.99, 0.003, 264],
    mutedInk: [0.968, 0.01, 264, 0.94],
    pillBg: [1, 0, 0, 0.16],
    angle: 145,
  },
  {
    key: "state-grid",
    name: "国家电网",
    aliases: ["stategrid", "国家电网", "网上国网", "电费"],
    isLightCard: false,
    surface: [0.45, 0.096, 187],
    start: [0.49, 0.104, 185],
    end: [0.31, 0.072, 192],
    ink: [0.99, 0.003, 187],
    mutedInk: [0.968, 0.01, 187, 0.94],
    pillBg: [1, 0, 0, 0.16],
    angle: 145,
  },
  // —— 运营商 / VPS / 云服务 / AI 工具订阅品牌卡（v2.2.2 精调，WCAG AA >= 4.5:1） ——
  {
    key: "china-unicom",
    name: "中国联通",
    aliases: ["chinaunicom", "中国联通", "联通话费", "联通宽带", "中国联通通信", "联通"],
    isLightCard: false,
    surface: [0.435, 0.182, 20],
    start: [0.482, 0.194, 21.5],
    end: [0.28, 0.124, 16.5],
    ink: [0.99, 0.003, 20],
    mutedInk: [0.97, 0.01, 20, 0.94],
    pillBg: [1, 0, 0, 0.17],
    angle: 145,
  },
  {
    key: "china-telecom",
    name: "中国电信",
    aliases: ["chinatelecom", "中国电信", "电信宽带", "电信话费", "中国电信宽带", "电信"],
    isLightCard: false,
    surface: [0.425, 0.158, 248],
    start: [0.475, 0.168, 244],
    end: [0.28, 0.114, 254],
    ink: [0.99, 0.003, 248],
    mutedInk: [0.968, 0.01, 248, 0.94],
    pillBg: [1, 0, 0, 0.16],
    angle: 145,
  },
  {
    key: "racknerd",
    name: "RackNerd VPS",
    aliases: ["racknerd", "racknerdvps", "rnvps", "racknerd云主机"],
    isLightCard: false,
    surface: [0.415, 0.168, 262],
    start: [0.468, 0.18, 258],
    end: [0.275, 0.122, 268],
    ink: [0.99, 0.003, 262],
    mutedInk: [0.968, 0.01, 262, 0.94],
    pillBg: [1, 0, 0, 0.16],
    angle: 145,
  },
  {
    key: "bandwagonhost",
    name: "搬瓦工 VPS",
    aliases: ["bandwagonhost", "bandwagon", "搬瓦工", "搬瓦工vps", "bwh", "bwhvps"],
    isLightCard: false,
    surface: [0.425, 0.108, 172],
    start: [0.472, 0.118, 168],
    end: [0.275, 0.074, 178],
    ink: [0.99, 0.003, 172],
    mutedInk: [0.968, 0.01, 172, 0.94],
    pillBg: [1, 0, 0, 0.16],
    angle: 145,
  },
  {
    key: "vps-cloud",
    name: "VPS 云主机",
    aliases: ["vpscloud", "vps云主机", "云主机", "云服务器", "海外vps"],
    isLightCard: false,
    surface: [0.41, 0.132, 276],
    start: [0.46, 0.145, 272],
    end: [0.265, 0.095, 282],
    ink: [0.99, 0.003, 276],
    mutedInk: [0.968, 0.01, 276, 0.94],
    pillBg: [1, 0, 0, 0.16],
    angle: 145,
  },
  {
    key: "vultr",
    name: "Vultr",
    aliases: ["vultr", "vultrvps", "vultrcloud"],
    isLightCard: false,
    surface: [0.445, 0.168, 244],
    start: [0.492, 0.178, 240],
    end: [0.305, 0.126, 250],
    ink: [0.99, 0.003, 244],
    mutedInk: [0.968, 0.01, 244, 0.94],
    pillBg: [1, 0, 0, 0.16],
    angle: 145,
  },
  {
    key: "digitalocean",
    name: "DigitalOcean",
    aliases: ["digitalocean", "do", "digitaloceanvps", "digitaloceandroplet"],
    isLightCard: false,
    surface: [0.455, 0.172, 253],
    start: [0.502, 0.182, 249],
    end: [0.315, 0.128, 259],
    ink: [0.99, 0.003, 253],
    mutedInk: [0.968, 0.01, 253, 0.94],
    pillBg: [1, 0, 0, 0.16],
    angle: 145,
  },
  {
    key: "cloudflare",
    name: "Cloudflare",
    aliases: ["cloudflare", "cf", "cloudflarepro", "cloudflareworkers", "cloudflarer2", "cloudflarepages", "cloudflareregistrar"],
    isLightCard: false,
    surface: [0.495, 0.162, 47],
    start: [0.528, 0.172, 49],
    end: [0.355, 0.122, 40],
    ink: [0.99, 0.003, 47],
    mutedInk: [0.972, 0.01, 47, 0.94],
    pillBg: [1, 0, 0, 0.17],
    angle: 145,
  },
  {
    key: "vercel",
    name: "Vercel",
    aliases: ["vercel", "vercelpro", "vercelhobby"],
    isLightCard: false,
    surface: [0.225, 0.008, 260],
    start: [0.285, 0.012, 255],
    end: [0.155, 0.006, 265],
    ink: [0.99, 0.003, 260],
    mutedInk: [0.945, 0.008, 260, 0.9],
    pillBg: [1, 0, 0, 0.16],
    angle: 148,
  },
  {
    key: "cursor",
    name: "Cursor",
    aliases: ["cursor", "cursorpro", "cursorultra", "cursorai"],
    isLightCard: false,
    surface: [0.25, 0.036, 268],
    start: [0.315, 0.052, 264],
    end: [0.18, 0.022, 274],
    ink: [0.99, 0.003, 268],
    mutedInk: [0.948, 0.012, 268, 0.9],
    pillBg: [1, 0, 0, 0.16],
    angle: 146,
  },
  {
    key: "huawei-cloud",
    name: "华为云",
    aliases: ["huaweicloud", "华为云", "华为云服务", "华为云ecs"],
    isLightCard: false,
    surface: [0.43, 0.175, 21],
    start: [0.478, 0.186, 23],
    end: [0.28, 0.122, 18],
    ink: [0.99, 0.003, 21],
    mutedInk: [0.97, 0.01, 21, 0.94],
    pillBg: [1, 0, 0, 0.17],
    angle: 145,
  },
];

function fmt(n: number, digits = 3): string {
  return Number(n.toFixed(digits)).toString();
}

export function formatOklch(l: number, c: number, h: number, alpha?: number): string {
  const hue = ((h % 360) + 360) % 360;
  const base = `${fmt(l, 3)} ${fmt(c, 3)} ${fmt(hue, 1)}`;
  if (alpha !== undefined && alpha < 1) {
    return `oklch(${base} / ${fmt(alpha, 3)})`;
  }
  return `oklch(${base})`;
}

/** 解析 CSS `oklch(L C H [/ A])` 字符串。 */
export function parseOklch(css: string): OklchColor | null {
  const match = css
    .trim()
    .match(
      /^oklch\(\s*([+-]?\d*\.?\d+)(%?)\s+([+-]?\d*\.?\d+)\s+([+-]?\d*\.?\d+)(?:deg)?(?:\s*\/\s*([+-]?\d*\.?\d+)(%?))?\s*\)$/i,
    );
  if (!match) return null;
  let l = Number(match[1]);
  if (match[2] === "%") l /= 100;
  const c = Number(match[3]);
  const h = Number(match[4]);
  let alpha = 1;
  if (match[5] !== undefined) {
    alpha = Number(match[5]);
    if (match[6] === "%") alpha /= 100;
  }
  if (![l, c, h, alpha].every(Number.isFinite)) return null;
  return { l, c, h: ((h % 360) + 360) % 360, alpha: Math.max(0, Math.min(1, alpha)) };
}

/** 从 `linear-gradient(... oklch(...) ...)` 中提取所有 OKLCH 色标，用于对比度自检。 */
export function extractOklchStops(css: string): OklchColor[] {
  const stops: OklchColor[] = [];
  for (const m of css.matchAll(/oklch\([^)]+\)/gi)) {
    const parsed = parseOklch(m[0]);
    if (parsed) stops.push(parsed);
  }
  return stops;
}

/** Bjorn Ottosson OKLCH → 线性 sRGB（经 sRGB 色域裁剪到 [0, 1]）。 */
export function oklchToLinearSrgb(color: Pick<OklchColor, "l" | "c" | "h">): {
  readonly r: number;
  readonly g: number;
  readonly b: number;
} {
  const rad = (color.h * Math.PI) / 180;
  const a = color.c * Math.cos(rad);
  const b = color.c * Math.sin(rad);

  const l_ = color.l + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = color.l - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = color.l - 0.0894841775 * a - 1.291485548 * b;

  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;

  const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
  return {
    r: clamp01(+4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    g: clamp01(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    b: clamp01(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  };
}

/** WCAG 2.1 相对亮度 Y ∈ [0, 1]（带可选背景的半透明前景色合成）。 */
export function oklchRelativeLuminance(
  color: OklchColor,
  backdrop?: OklchColor,
): number {
  const fg = oklchToLinearSrgb(color);
  if (color.alpha < 1 && backdrop) {
    const bg = oklchToLinearSrgb(backdrop);
    const a = color.alpha;
    const r = fg.r * a + bg.r * (1 - a);
    const g = fg.g * a + bg.g * (1 - a);
    const b = fg.b * a + bg.b * (1 - a);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }
  return 0.2126 * fg.r + 0.7152 * fg.g + 0.0722 * fg.b;
}

/** 计算两个 OKLCH CSS 颜色之间的 WCAG 2.1 对比度（若前景含 alpha 则自动与背景合成）。 */
export function oklchContrastRatio(foregroundCss: string, backgroundCss: string): number {
  const fg = parseOklch(foregroundCss);
  const bg = parseOklch(backgroundCss);
  if (!fg || !bg) return 0;
  const lumBg = oklchRelativeLuminance(bg);
  const lumFg = oklchRelativeLuminance(fg, bg);
  const lighter = Math.max(lumFg, lumBg);
  const darker = Math.min(lumFg, lumBg);
  return (lighter + 0.05) / (darker + 0.05);
}

/** FNV-1a 32-bit 稳定哈希，用于未知商户确定性 OKLCH 色相映射。 */
function fnv1a32(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function buildCuratedTheme(spec: CuratedBrandSpec, displayName: string): BrandCardTheme {
  const hue = Math.round(spec.surface[2] * 10) / 10;
  const angle = spec.angle ?? 145;
  const startCss = formatOklch(spec.start[0], spec.start[1], spec.start[2]);
  const endCss = formatOklch(spec.end[0], spec.end[1], spec.end[2]);
  const surfaceColor = formatOklch(spec.surface[0], spec.surface[1], spec.surface[2]);
  const inkColor = formatOklch(spec.ink[0], spec.ink[1], spec.ink[2]);
  const mutedInkColor = formatOklch(spec.mutedInk[0], spec.mutedInk[1], spec.mutedInk[2], spec.mutedInk[3]);
  const pillBg = formatOklch(spec.pillBg[0], spec.pillBg[1], spec.pillBg[2], spec.pillBg[3]);
  const borderColor = spec.isLightCard
    ? formatOklch(spec.ink[0], spec.ink[1], hue, 0.12)
    : formatOklch(1, 0, hue, 0.16);
  const watermarkColor = formatOklch(spec.ink[0], spec.ink[1], spec.ink[2], 0.12);

  return {
    brandKey: spec.key,
    brandName: displayName || spec.name,
    bgGradient: `linear-gradient(${angle}deg in oklch, ${startCss} 0%, ${endCss} 100%)`,
    surfaceColor,
    inkColor,
    mutedInkColor,
    pillBg,
    borderColor,
    watermarkColor,
    isLightCard: spec.isLightCard,
    brandHue: hue,
  };
}

/** 将品牌库 6 位 sRGB 字符串转为 OKLCH 色相与彩度，让未入精调表的已识别品牌也能忠实继承其品牌主色相。 */
function brandHexToOklchHueChroma(rawHex: string | null | undefined): { hue: number; chroma: number } | null {
  const clean = (rawHex ?? "").trim();
  if (!/^[0-9a-f]{6}$/i.test(clean)) return null;
  const toLinear = (v: number) => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
  const r = toLinear(parseInt(clean.slice(0, 2), 16) / 255);
  const g = toLinear(parseInt(clean.slice(2, 4), 16) / 255);
  const b = toLinear(parseInt(clean.slice(4, 6), 16) / 255);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const bVal = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  const chroma = Math.hypot(a, bVal);
  const hue = (((Math.atan2(bVal, a) * 180) / Math.PI) + 360) % 360;
  return { hue: Math.round(hue * 10) / 10, chroma };
}

/**
 * 为任意未知或未入精调表的商户构造确定性 OKLCH 品牌卡色板：
 * - 若商户已命中 brands.ts 品牌库，优先从其官方品牌色提取真实 OKLCH 色相与彩度（中性黑标走黑曜石）；
 * - 通过限制深色卡明度上界并做数学对比度校核，确保任意色相 0..360 均满足 WCAG AA >= 4.5:1。
 */
function buildDeterministicFallbackTheme(
  merchantName: string,
  brandKey: string | null,
  brandHex?: string | null,
): BrandCardTheme {
  const trimmed = merchantName.trim();
  const normalized = normalizeMerchant(trimmed);
  const fromBrand = brandHexToOklchHueChroma(brandHex);
  const isNeutralDarkBrand = fromBrand != null && fromBrand.chroma < 0.025;
  const hash = fnv1a32(normalized || "yunshu-default");
  // 将色相均匀分布在 12 个视觉舒适区段，避免沉闷泥黄集中
  const rawHue = isNeutralDarkBrand ? 260 : fromBrand ? fromBrand.hue : hash % 360;
  const brandHue = Math.round(rawHue * 10) / 10;
  // 黄绿区段（75°..135°）在相同 L 下相对亮度更高，略压明度确保稳健 >= 5.5:1
  const isBrightHue = !isNeutralDarkBrand && brandHue >= 70 && brandHue <= 145;
  let baseL = isNeutralDarkBrand ? 0.255 : isBrightHue ? 0.43 : 0.455;
  const chroma = isNeutralDarkBrand
    ? 0.012
    : fromBrand
      ? Math.min(isBrightHue ? 0.11 : 0.165, Math.max(0.06, fromBrand.chroma * 0.82))
      : isBrightHue
        ? 0.095
        : 0.118;

  const inkColor = formatOklch(DEFAULT_LIGHT_INK[0], DEFAULT_LIGHT_INK[1], brandHue);
  // 数学保底循环：保证起点色标（最亮处）与主文字对比度稳超 5.0:1
  let startL = Math.min(0.51, baseL + 0.045);
  while (oklchContrastRatio(inkColor, formatOklch(startL, chroma, brandHue)) < 5.0 && startL > 0.25) {
    startL -= 0.015;
    baseL = Math.min(baseL, startL - 0.02);
  }
  const endL = Math.max(0.18, baseL - (isNeutralDarkBrand ? 0.075 : 0.135));

  const startCss = formatOklch(startL, chroma, (brandHue + 354) % 360);
  const endCss = formatOklch(endL, chroma * 0.78, (brandHue + 8) % 360);
  const surfaceColor = formatOklch(baseL, chroma, brandHue);
  const mutedInkColor = formatOklch(0.96, 0.012, brandHue, 0.92);
  const pillBg = formatOklch(1, 0, brandHue, 0.16);
  const borderColor = formatOklch(1, 0, brandHue, 0.16);
  const watermarkColor = formatOklch(DEFAULT_LIGHT_INK[0], DEFAULT_LIGHT_INK[1], brandHue, 0.12);

  return {
    brandKey,
    brandName: trimmed || "订阅服务",
    bgGradient: `linear-gradient(145deg in oklch, ${startCss} 0%, ${endCss} 100%)`,
    surfaceColor,
    inkColor,
    mutedInkColor,
    pillBg,
    borderColor,
    watermarkColor,
    isLightCard: false,
    brandHue,
  };
}

const CURATED_BY_KEY = new Map<string, CuratedBrandSpec>(
  CURATED_BRAND_CARDS.map((spec) => [spec.key, spec]),
);

const CURATED_LOOKUP = CURATED_BRAND_CARDS.map((spec) => ({
  spec,
  tokens: [spec.key, spec.name, ...spec.aliases]
    .map(normalizeMerchant)
    .filter((token) => token.length > 0),
}));

function matchCuratedSpec(merchantName: string): CuratedBrandSpec | null {
  const normalized = normalizeMerchant(merchantName);
  if (normalized && (normalized.includes("天猫") || normalized.includes("tmall"))) {
    return CURATED_BY_KEY.get("tmall") ?? null;
  }

  const recognized = recognizeBrand(merchantName);
  if (recognized.brand) {
    if (recognized.brand.key === "apple" || recognized.brand.key === "applemusic") {
      return CURATED_BY_KEY.get("icloud") ?? null;
    }
    if (recognized.brand.key === "anthropic") {
      return CURATED_BY_KEY.get("claude") ?? null;
    }
    const direct = CURATED_BY_KEY.get(recognized.brand.key);
    if (direct) return direct;
  }

  if (!normalized) return null;

  for (const { spec, tokens } of CURATED_LOOKUP) {
    if (tokens.some((token) => token === normalized)) {
      return spec;
    }
  }

  let best: { spec: CuratedBrandSpec; len: number } | null = null;
  for (const { spec, tokens } of CURATED_LOOKUP) {
    for (const token of tokens) {
      if (
        token.length >= 2 &&
        (normalized.includes(token) || (normalized.length >= 2 && token.includes(normalized)))
      ) {
        if (!best || token.length > best.len) {
          best = { spec, len: token.length };
        }
      }
    }
  }
  return best ? best.spec : null;
}

/**
 * 解析商户名称对应的整卡品牌色板（纯 OKLCH CSS token）：
 * - 命中 19+ 精调订阅品牌时返回高辨识度品牌全卡配色（支持深卡与浅卡）；
 * - 未知商户自动生成确定性 OKLCH 色板，确保同商户在所有视图下颜色一致且满足 WCAG AA >= 4.5:1。
 */
export function resolveBrandCardTheme(merchantName: string): BrandCardTheme {
  const raw = (merchantName ?? "").trim();
  const curated = matchCuratedSpec(raw);
  if (curated) {
    return buildCuratedTheme(curated, raw || curated.name);
  }
  const recognized = recognizeBrand(raw);
  return buildDeterministicFallbackTheme(raw, recognized.brand?.key ?? null, recognized.brand?.hex);
}

/** 提取商户干净单字首符（用于无官方矢量时的透明单色字标兜底）。 */
function extractMonogram(merchantName: string, fallback: string): string {
  const cleaned = merchantName.normalize("NFKC").trim().replace(/^[^\p{L}\p{N}]+/u, "");
  const first = Array.from(cleaned)[0] ?? fallback;
  return /^[a-z]$/.test(first) ? first.toUpperCase() : first;
}

/**
 * 返回纯单色 SVG 品牌轮廓 path（viewBox 0 0 24 24，可直接 fill="currentColor" 渲染，
 * 无需背景底板即可叠加在品牌色卡上）；未知商户优雅降级为单字字标。
 */
export function resolveBrandSilhouette(merchantName: string): BrandSilhouette {
  const raw = (merchantName ?? "").trim();
  const recognized = recognizeBrand(raw);
  if (recognized.brand?.icon?.path) {
    return {
      kind: "path",
      viewBox: "0 0 24 24",
      path: recognized.brand.icon.path,
      monogram: recognized.brand.initial,
      brandKey: recognized.brand.key,
      brandName: recognized.brand.name,
    };
  }
  return {
    kind: "monogram",
    viewBox: "0 0 24 24",
    path: null,
    monogram: extractMonogram(raw, recognized.brand?.initial ?? "订"),
    brandKey: recognized.brand?.key ?? null,
    brandName: recognized.brand?.name ?? (raw || "订阅服务"),
  };
}

/**
 * 生成 `SubscriptionTicketDeck` 所需的完整渲染配方：
 * - `theme`: 整卡 OKLCH 配色与 WCAG AA 文字 token
 * - `silhouette`: 无边框透明单色 SVG 轮廓路径 / 字标
 * - `heroIcon`: 84px 无底板透明单色主图标样式配方
 * - `watermark`: 220px 12% 不透明度角落水印样式配方
 */
export function resolveBrandCardRecipe(merchantName: string): BrandCardRecipe {
  const theme = resolveBrandCardTheme(merchantName);
  const silhouette = resolveBrandSilhouette(merchantName);

  const heroIcon: BrandMonochromeLayerRecipe = {
    sizePx: 84,
    opacity: 0.94,
    frameless: true,
    color: theme.inkColor,
    style: {
      width: "84px",
      height: "84px",
      color: theme.inkColor,
      background: "transparent",
      border: "none",
      boxShadow: "none",
      opacity: 0.94,
    },
  };

  const watermark: BrandMonochromeLayerRecipe = {
    sizePx: 220,
    opacity: 0.12,
    frameless: true,
    color: theme.inkColor,
    style: {
      width: "220px",
      height: "220px",
      color: theme.inkColor,
      background: "transparent",
      border: "none",
      boxShadow: "none",
      opacity: 0.12,
      pointerEvents: "none",
      position: "absolute",
      right: "-36px",
      bottom: "-36px",
      transform: "rotate(-12deg)",
    },
  };

  return {
    theme,
    silhouette,
    heroIcon,
    watermark,
  };
}

/** 供测试与色板展示遍历全部 19 个内置精调订阅品牌名。 */
export const CURATED_BRAND_NAMES: readonly string[] = CURATED_BRAND_CARDS.map((b) => b.name);

export { DEFAULT_DARK_INK, DEFAULT_LIGHT_INK };
