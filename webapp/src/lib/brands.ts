// 品牌徽记（design/visual-v9 品牌体系）：simple-icons 的真实品牌 path + 三级降级。
//   1 品牌：simple-icons 有官方图形 → 内联 SVG path，品牌色
//   2 首字母：simple-icons 没收录（多为国内品牌未授权）→ 品牌色底 + 首字
//   3 分类：识别不出品牌 → 分类图标（BrandIcon 里用 lucide）
// 识别链 recognizeBrand：精确 → 别名 → 模糊（包含，最长者胜）→ 降级。只在本机识别，商户名不出网。
import type { SimpleIcon } from "simple-icons";
import {
  siAlibabacloud, siAlipay, siApple, siApplemusic, siBaidu, siBilibili, siBytedance, siChinarailway, siIcloud, siKuaishou,
  siMcdonalds, siMeituan, siNeteasecloudmusic, siNetflix, siQq, siSamsclub, siSinaweibo, siSpotify, siStarbucks, siTaobao,
  siTiktok, siTripdotcom, siWechat, siXiaohongshu, siXiaomi, siHuawei, siZhihu,
} from "simple-icons";

export type BrandCategory = "food" | "transport" | "shopping" | "subscription" | "cloud" | "software" | "housing" | "health" | "finance" | "travel" | "other";

export interface Brand {
  key: string;
  name: string;
  /** 品牌色（无 #） */
  hex: string;
  /** simple-icons 图形；null = 走第 2 级（首字母 + 品牌色） */
  icon: SimpleIcon | null;
  /** 第 2 级显示的字 */
  initial: string;
  category: BrandCategory;
  aliases: string[];
}

type BrandDef = Omit<Brand, "key">;

export const BRANDS = {
  'wechat': { name: "微信", hex: siWechat.hex, icon: siWechat, initial: "微", category: "finance", aliases: ["微信支付", "财付通", "WeChat Pay", "Weixin", "tenpay"] },
  'alipay': { name: "支付宝", hex: siAlipay.hex, icon: siAlipay, initial: "支", category: "finance", aliases: ["Alipay", "蚂蚁", "余额宝"] },
  'taobao': { name: "淘宝", hex: siTaobao.hex, icon: siTaobao, initial: "淘", category: "shopping", aliases: ["Taobao", "天猫", "淘宝网", "tmall"] },
  'alibabacloud': { name: "阿里云", hex: siAlibabacloud.hex, icon: siAlibabacloud, initial: "阿", category: "cloud", aliases: ["Alibaba Cloud", "aliyun", "阿里云计算"] },
  'baidu': { name: "百度", hex: siBaidu.hex, icon: siBaidu, initial: "百", category: "subscription", aliases: ["Baidu", "百度网盘", "百度网盘会员", "百度文库"] },
  'meituan': { name: "美团", hex: siMeituan.hex, icon: siMeituan, initial: "美", category: "food", aliases: ["Meituan", "美团外卖", "美团单车", "美团买菜", "美团优选"] },
  'samsclub': { name: "山姆", hex: siSamsclub.hex, icon: siSamsclub, initial: "山", category: "shopping", aliases: ["山姆会员商店", "Sam's Club", "Sams Club"] },
  'mcdonalds': { name: "麦当劳", hex: siMcdonalds.hex, icon: siMcdonalds, initial: "麦", category: "food", aliases: ["McDonald's", "McDonalds", "金拱门"] },
  'starbucks': { name: "星巴克", hex: siStarbucks.hex, icon: siStarbucks, initial: "星", category: "food", aliases: ["Starbucks", "星巴克咖啡"] },
  'apple': { name: "Apple", hex: siApple.hex, icon: siApple, initial: "A", category: "software", aliases: ["苹果", "App Store", "apple.com/bill", "Apple Store"] },
  'applemusic': { name: "Apple Music", hex: siApplemusic.hex, icon: siApplemusic, initial: "♪", category: "subscription", aliases: ["苹果音乐"] },
  'icloud': { name: "iCloud", hex: siIcloud.hex, icon: siIcloud, initial: "i", category: "subscription", aliases: ["iCloud+", "iCloud 存储"] },
  'netflix': { name: "Netflix", hex: siNetflix.hex, icon: siNetflix, initial: "N", category: "subscription", aliases: ["网飞", "奈飞"] },
  'spotify': { name: "Spotify", hex: siSpotify.hex, icon: siSpotify, initial: "S", category: "subscription", aliases: ["Spotify Premium"] },
  'bilibili': { name: "哔哩哔哩", hex: siBilibili.hex, icon: siBilibili, initial: "B", category: "subscription", aliases: ["Bilibili", "B站", "B站大会员", "大会员"] },
  'neteasecloudmusic': { name: "网易云音乐", hex: siNeteasecloudmusic.hex, icon: siNeteasecloudmusic, initial: "网", category: "subscription", aliases: ["NetEase Cloud Music", "网易云", "网易"] },
  'douyin': { name: "抖音", hex: siTiktok.hex, icon: siTiktok, initial: "抖", category: "shopping", aliases: ["抖音商城", "Douyin", "TikTok", "抖音电商"] },
  'xiaomi': { name: "小米", hex: siXiaomi.hex, icon: siXiaomi, initial: "米", category: "shopping", aliases: ["Xiaomi", "小米之家", "小米商城", "MI"] },
  'huawei': { name: "华为", hex: siHuawei.hex, icon: siHuawei, initial: "华", category: "shopping", aliases: ["HUAWEI", "华为商城", "华为终端"] },
  'qq': { name: "QQ", hex: siQq.hex, icon: siQq, initial: "Q", category: "subscription", aliases: ["腾讯QQ", "QQ会员", "超级会员"] },
  'chinarailway': { name: "中国铁路 12306", hex: siChinarailway.hex, icon: siChinarailway, initial: "铁", category: "transport", aliases: ["12306", "中国铁路", "铁路客票"] },
  'tripdotcom': { name: "携程", hex: siTripdotcom.hex, icon: siTripdotcom, initial: "携", category: "travel", aliases: ["Trip.com", "Ctrip", "携程旅行"] },
  'zhihu': { name: "知乎", hex: siZhihu.hex, icon: siZhihu, initial: "知", category: "subscription", aliases: ["Zhihu", "知乎盐选"] },
  'weibo': { name: "微博", hex: siSinaweibo.hex, icon: siSinaweibo, initial: "微", category: "subscription", aliases: ["新浪微博", "Weibo", "微博会员"] },
  'xiaohongshu': { name: "小红书", hex: siXiaohongshu.hex, icon: siXiaohongshu, initial: "红", category: "shopping", aliases: ["RED", "Xiaohongshu"] },
  'kuaishou': { name: "快手", hex: siKuaishou.hex, icon: siKuaishou, initial: "快", category: "shopping", aliases: ["Kuaishou", "快手小店"] },
  'bytedance': { name: "字节跳动", hex: siBytedance.hex, icon: siBytedance, initial: "字", category: "software", aliases: ["ByteDance", "飞书", "火山引擎"] },
  // —— simple-icons 未收录：第 2 级（品牌色 + 首字） ——
  'tencent-cloud': { name: "腾讯云", hex: "006EFF", icon: null, initial: "腾", category: "cloud", aliases: ["Tencent Cloud", "qcloud", "腾讯云计算"] },
  'didi': { name: "滴滴出行", hex: "FC9153", icon: null, initial: "滴", category: "transport", aliases: ["滴滴", "DiDi", "滴滴快车", "花小猪"] },
  'jd': { name: "京东", hex: "E1251B", icon: null, initial: "京", category: "shopping", aliases: ["JD", "JD.com", "京东商城", "京东到家", "京东白条"] },
  'hema': { name: "盒马", hex: "1A84F8", icon: null, initial: "盒", category: "food", aliases: ["盒马鲜生", "Freshippo", "Hema"] },
  'adobe': { name: "Adobe", hex: "FA0F00", icon: null, initial: "A", category: "software", aliases: ["Adobe Creative Cloud", "Adobe Systems", "Photoshop"] },
  'iqiyi': { name: "爱奇艺", hex: "00BE06", icon: null, initial: "爱", category: "subscription", aliases: ["iQIYI", "爱奇艺VIP", "奇异果"] },
  'youku': { name: "优酷", hex: "1EBEF0", icon: null, initial: "优", category: "subscription", aliases: ["Youku", "优酷VIP"] },
  'keep': { name: "Keep", hex: "584F60", icon: null, initial: "K", category: "health", aliases: ["Keep会员", "卡路里科技"] },
  'wps': { name: "WPS", hex: "D52D24", icon: null, initial: "W", category: "software", aliases: ["WPS Office", "金山办公", "WPS会员"] },
  'pinduoduo': { name: "拼多多", hex: "E02E24", icon: null, initial: "拼", category: "shopping", aliases: ["PDD", "Pinduoduo", "多多买菜"] },
  'china-mobile': { name: "中国移动", hex: "0085D0", icon: null, initial: "移", category: "subscription", aliases: ["China Mobile", "移动话费", "中国移动通信"] },
  'state-grid': { name: "国家电网", hex: "00857D", icon: null, initial: "电", category: "housing", aliases: ["State Grid", "网上国网", "电费"] },
  'ziroom': { name: "自如", hex: "FF6B00", icon: null, initial: "自", category: "housing", aliases: ["Ziroom", "自如租房", "房租"] },
  'cmb': { name: "招商银行", hex: "C8102E", icon: null, initial: "招", category: "finance", aliases: ["招行", "CMB", "招商银行信用卡", "招商银行储蓄卡"] },
  'luckin': { name: "瑞幸咖啡", hex: "1B3C8E", icon: null, initial: "瑞", category: "food", aliases: ["瑞幸", "luckin coffee", "Luckin"] },
} satisfies Record<string, BrandDef>;

export type BrandKey = keyof typeof BRANDS;
export const BRAND_LIST: Brand[] = Object.entries(BRANDS).map(([key, b]) => ({ key, ...(b as BrandDef) }));

export type MatchVia = "exact" | "alias" | "fuzzy" | "none";
export interface BrandMatch {
  brand: Brand | null;
  via: MatchVia;
  /** 命中的那个名字（排查误识别用） */
  matched?: string;
}

/** 规范化：全角转半角、去空白与常见后缀、小写。 */
export function normalizeMerchant(raw: string): string {
  return raw
    .normalize("NFKC")
    .toLowerCase()
    .replace(/(股份)?有限(责任)?公司|科技|信息技术|网络技术|商贸|旗舰店|官方|\(.*?\)|（.*?）/g, "")
    .replace(/[\s·・\-_.,，。:：'’"]/g, "");
}

const INDEX = BRAND_LIST.map((b) => ({ b, names: [b.name, ...b.aliases].map(normalizeMerchant).filter((n) => n.length > 0) }));

/** 识别链：精确（品牌名/键）→ 别名 → 模糊（包含任一名字，≥2 字，最长者胜）→ 降级为 none。 */
export function recognizeBrand(raw: string | null | undefined): BrandMatch {
  if (!raw) return { brand: null, via: "none" };
  const n = normalizeMerchant(raw);
  if (!n) return { brand: null, via: "none" };
  for (const { b } of INDEX) if (normalizeMerchant(b.name) === n || b.key === n) return { brand: b, via: "exact", matched: b.name };
  for (const { b, names } of INDEX) {
    const hit = names.find((x) => x === n);
    if (hit) return { brand: b, via: "alias", matched: hit };
  }
  let best: { b: Brand; hit: string } | null = null;
  for (const { b, names } of INDEX) {
    for (const x of names) {
      if (x.length >= 2 && (n.includes(x) || (n.length >= 2 && x.includes(n))) && (!best || x.length > best.hit.length)) best = { b, hit: x };
    }
  }
  return best ? { brand: best.b, via: "fuzzy", matched: best.hit } : { brand: null, via: "none" };
}
