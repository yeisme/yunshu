// 品牌徽记（design/visual-v9 品牌体系）：simple-icons 的真实品牌 path + 三级降级。
//   1 品牌：simple-icons 有官方图形 → 内联 SVG path，品牌色
//   2 首字母：simple-icons 没收录（多为国内品牌未授权）→ 品牌色底 + 首字
//   3 分类：识别不出品牌 → 分类图标（BrandIcon 里用 lucide）
// 识别链 recognizeBrand：精确 → 别名 → 模糊（包含，最长者胜）→ 降级。只在本机识别，商户名不出网。
import type { SimpleIcon } from "simple-icons";
import { BANK_EMBLEMS } from "./bank-emblems";
import { BRAND_EMBLEMS } from "./brand-emblems";
import {
  si1password,
  siAirbnb,
  siAirchina,
  siAlibabacloud,
  siAlibabadotcom,
  siAlipay,
  siAmericanexpress,
  siAnthropic,
  siApple,
  siApplemusic,
  siApplepay,
  siBaidu,
  siBilibili,
  siBookingdotcom,
  siBytedance,
  siChinaeasternairlines,
  siChinarailway,
  siChinasouthernairlines,
  siClaude,
  siCloudflare,
  siCursor,
  siDeepseek,
  siDigitalocean,
  siDiscord,
  siDocker,
  siDouban,
  siDropbox,
  siFigma,
  siGithub,
  siGoogle,
  siGooglecloud,
  siGooglegemini,
  siHilton,
  siHsbc,
  siHuawei,
  siIcloud,
  siIkea,
  siJcb,
  siJetbrains,
  siKfc,
  siKuaishou,
  siLinear,
  siMarriott,
  siMastercard,
  siMcdonalds,
  siMeituan,
  siNeteasecloudmusic,
  siNetflix,
  siNotion,
  siObsidian,
  siPatreon,
  siPaypal,
  siPerplexity,
  siPlaystation,
  siQq,
  siRailway,
  siRaycast,
  siSamsclub,
  siSinaweibo,
  siSpotify,
  siStarbucks,
  siSteam,
  siStripe,
  siSubstack,
  siSupabase,
  siTailscale,
  siTaobao,
  siTarget,
  siTesla,
  siTiktok,
  siTripdotcom,
  siUber,
  siUniqlo,
  siVercel,
  siVisa,
  siVultr,
  siWechat,
  siWeread,
  siWise,
  siX,
  siXiaohongshu,
  siXiaomi,
  siYoutube,
  siZhihu,
  siZoom,
} from "simple-icons";

export type BrandCategory =
  | "food"
  | "transport"
  | "shopping"
  | "subscription"
  | "cloud"
  | "software"
  | "housing"
  | "health"
  | "finance"
  | "travel"
  | "other";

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
  // —— 原有核心品牌（保持 key 与测试用例如 baidu/tencent-cloud 稳定） ——
  "wechat": { name: "微信", hex: siWechat.hex, icon: siWechat, initial: "微", category: "finance", aliases: ["微信支付", "财付通", "WeChat Pay", "Weixin", "tenpay", "零钱通"] },
  "alipay": { name: "支付宝", hex: siAlipay.hex, icon: siAlipay, initial: "支", category: "finance", aliases: ["Alipay", "蚂蚁", "余额宝"] },
  "taobao": { name: "淘宝", hex: siTaobao.hex, icon: siTaobao, initial: "淘", category: "shopping", aliases: ["Taobao", "天猫", "淘宝网", "tmall"] },
  "alibabacloud": { name: "阿里云", hex: siAlibabacloud.hex, icon: siAlibabacloud, initial: "阿", category: "cloud", aliases: ["Alibaba Cloud", "aliyun", "阿里云计算"] },
  "baidu": { name: "百度", hex: siBaidu.hex, icon: siBaidu, initial: "百", category: "subscription", aliases: ["Baidu", "百度网盘", "百度网盘会员", "百度文库"] },
  "meituan": { name: "美团", hex: siMeituan.hex, icon: siMeituan, initial: "美", category: "food", aliases: ["Meituan", "美团外卖", "美团单车", "美团买菜", "美团优选"] },
  "samsclub": { name: "山姆", hex: siSamsclub.hex, icon: siSamsclub, initial: "山", category: "shopping", aliases: ["山姆会员商店", "Sam's Club", "Sams Club", "山姆会员店"] },
  "mcdonalds": { name: "麦当劳", hex: siMcdonalds.hex, icon: siMcdonalds, initial: "麦", category: "food", aliases: ["McDonald's", "McDonalds", "金拱门"] },
  "starbucks": { name: "星巴克", hex: siStarbucks.hex, icon: siStarbucks, initial: "星", category: "food", aliases: ["Starbucks", "星巴克咖啡"] },
  "apple": { name: "Apple", hex: siApple.hex, icon: siApple, initial: "A", category: "software", aliases: ["苹果", "App Store", "apple.com/bill", "Apple Store"] },
  "applemusic": { name: "Apple Music", hex: siApplemusic.hex, icon: siApplemusic, initial: "♪", category: "subscription", aliases: ["苹果音乐"] },
  "icloud": { name: "iCloud", hex: siIcloud.hex, icon: siIcloud, initial: "i", category: "subscription", aliases: ["iCloud+", "iCloud 存储"] },
  "netflix": { name: "Netflix", hex: siNetflix.hex, icon: siNetflix, initial: "N", category: "subscription", aliases: ["网飞", "奈飞"] },
  "spotify": { name: "Spotify", hex: siSpotify.hex, icon: siSpotify, initial: "S", category: "subscription", aliases: ["Spotify Premium"] },
  "bilibili": { name: "哔哩哔哩", hex: siBilibili.hex, icon: siBilibili, initial: "B", category: "subscription", aliases: ["Bilibili", "B站", "B站大会员", "大会员"] },
  "neteasecloudmusic": { name: "网易云音乐", hex: siNeteasecloudmusic.hex, icon: siNeteasecloudmusic, initial: "网", category: "subscription", aliases: ["NetEase Cloud Music", "网易云", "网易"] },
  "douyin": { name: "抖音", hex: siTiktok.hex, icon: siTiktok, initial: "抖", category: "shopping", aliases: ["抖音商城", "Douyin", "TikTok", "抖音电商"] },
  "xiaomi": { name: "小米", hex: siXiaomi.hex, icon: siXiaomi, initial: "米", category: "shopping", aliases: ["Xiaomi", "小米之家", "小米商城", "MI"] },
  "huawei": { name: "华为", hex: siHuawei.hex, icon: siHuawei, initial: "华", category: "shopping", aliases: ["HUAWEI", "华为商城", "华为终端"] },
  "qq": { name: "QQ", hex: siQq.hex, icon: siQq, initial: "Q", category: "subscription", aliases: ["腾讯QQ", "QQ会员", "超级会员"] },
  "chinarailway": { name: "中国铁路 12306", hex: siChinarailway.hex, icon: siChinarailway, initial: "铁", category: "transport", aliases: ["12306", "中国铁路", "铁路客票"] },
  "tripdotcom": { name: "携程", hex: siTripdotcom.hex, icon: siTripdotcom, initial: "携", category: "travel", aliases: ["Trip.com", "Ctrip", "携程旅行"] },
  "zhihu": { name: "知乎", hex: siZhihu.hex, icon: siZhihu, initial: "知", category: "subscription", aliases: ["Zhihu", "知乎盐选"] },
  "weibo": { name: "微博", hex: siSinaweibo.hex, icon: siSinaweibo, initial: "微", category: "subscription", aliases: ["新浪微博", "Weibo", "微博会员"] },
  "xiaohongshu": { name: "小红书", hex: siXiaohongshu.hex, icon: siXiaohongshu, initial: "红", category: "shopping", aliases: ["RED", "Xiaohongshu"] },
  "kuaishou": { name: "快手", hex: siKuaishou.hex, icon: siKuaishou, initial: "快", category: "shopping", aliases: ["Kuaishou", "快手小店"] },
  "bytedance": { name: "字节跳动", hex: siBytedance.hex, icon: siBytedance, initial: "字", category: "software", aliases: ["ByteDance", "火山引擎"] },

  // —— 扩展第 1 级（simple-icons@16.38.0 官方矢量） ——
  "anthropic": { name: "Anthropic", hex: siAnthropic.hex, icon: siAnthropic, initial: "A", category: "software", aliases: ["Anthropic API"] },
  "claude": { name: "Claude", hex: siClaude.hex, icon: siClaude, initial: "C", category: "subscription", aliases: ["Claude Pro", "Claude Max"] },
  "googlegemini": { name: "Gemini", hex: siGooglegemini.hex, icon: siGooglegemini, initial: "G", category: "subscription", aliases: ["Google Gemini", "Gemini Advanced"] },
  "deepseek": { name: "DeepSeek", hex: siDeepseek.hex, icon: siDeepseek, initial: "D", category: "software", aliases: ["深度求索", "DeepSeek API"] },
  "perplexity": { name: "Perplexity", hex: siPerplexity.hex, icon: siPerplexity, initial: "P", category: "subscription", aliases: ["Perplexity Pro"] },
  "cursor": { name: "Cursor", hex: siCursor.hex, icon: siCursor, initial: "C", category: "software", aliases: ["Cursor Pro", "Cursor Ultra", "Cursor AI"] },
  "github": { name: "GitHub", hex: siGithub.hex, icon: siGithub, initial: "G", category: "software", aliases: ["GitHub Copilot", "GitHub Pro"] },
  "jetbrains": { name: "JetBrains", hex: siJetbrains.hex, icon: siJetbrains, initial: "J", category: "software", aliases: ["IntelliJ", "GoLand", "WebStorm"] },
  "linear": { name: "Linear", hex: siLinear.hex, icon: siLinear, initial: "L", category: "software", aliases: ["Linear App"] },
  "notion": { name: "Notion", hex: siNotion.hex, icon: siNotion, initial: "N", category: "subscription", aliases: ["Notion Plus", "Notion AI"] },
  "obsidian": { name: "Obsidian", hex: siObsidian.hex, icon: siObsidian, initial: "O", category: "software", aliases: ["Obsidian Sync"] },
  "figma": { name: "Figma", hex: siFigma.hex, icon: siFigma, initial: "F", category: "software", aliases: ["Figma Pro"] },
  "raycast": { name: "Raycast", hex: siRaycast.hex, icon: siRaycast, initial: "R", category: "software", aliases: ["Raycast Pro"] },
  "1password": { name: "1Password", hex: si1password.hex, icon: si1password, initial: "1", category: "subscription", aliases: ["1Password Families"] },
  "tailscale": { name: "Tailscale", hex: siTailscale.hex, icon: siTailscale, initial: "T", category: "software", aliases: ["Tailscale Personal"] },
  "dropbox": { name: "Dropbox", hex: siDropbox.hex, icon: siDropbox, initial: "D", category: "cloud", aliases: ["Dropbox Plus"] },
  "zoom": { name: "Zoom", hex: siZoom.hex, icon: siZoom, initial: "Z", category: "software", aliases: ["Zoom Pro", "Zoom Meetings"] },
  "google": { name: "Google", hex: siGoogle.hex, icon: siGoogle, initial: "G", category: "software", aliases: ["Google LLC", "Google Services"] },
  "googlecloud": { name: "Google Cloud", hex: siGooglecloud.hex, icon: siGooglecloud, initial: "G", category: "cloud", aliases: ["GCP"] },
  "cloudflare": { name: "Cloudflare", hex: siCloudflare.hex, icon: siCloudflare, initial: "C", category: "cloud", aliases: ["CF", "Cloudflare Pro", "Cloudflare Workers", "Cloudflare R2", "Cloudflare Pages", "Cloudflare Registrar"] },
  "vercel": { name: "Vercel", hex: siVercel.hex, icon: siVercel, initial: "V", category: "cloud", aliases: ["Vercel Pro", "Vercel Hobby"] },
  "digitalocean": { name: "DigitalOcean", hex: siDigitalocean.hex, icon: siDigitalocean, initial: "D", category: "cloud", aliases: ["DO", "DigitalOcean VPS", "DigitalOcean Droplet"] },
  "vultr": { name: "Vultr", hex: siVultr.hex, icon: siVultr, initial: "V", category: "cloud", aliases: ["Vultr VPS", "Vultr Cloud"] },
  "supabase": { name: "Supabase", hex: siSupabase.hex, icon: siSupabase, initial: "S", category: "cloud", aliases: ["Supabase Pro"] },
  "railway": { name: "Railway", hex: siRailway.hex, icon: siRailway, initial: "R", category: "cloud", aliases: ["Railway App"] },
  "docker": { name: "Docker", hex: siDocker.hex, icon: siDocker, initial: "D", category: "software", aliases: ["Docker Hub", "Docker Pro"] },
  "youtube": { name: "YouTube", hex: siYoutube.hex, icon: siYoutube, initial: "Y", category: "subscription", aliases: ["YouTube Premium", "油管"] },
  "x": { name: "X", hex: siX.hex, icon: siX, initial: "X", category: "subscription", aliases: ["Twitter", "X Premium"] },
  "discord": { name: "Discord", hex: siDiscord.hex, icon: siDiscord, initial: "D", category: "subscription", aliases: ["Discord Nitro"] },
  "steam": { name: "Steam", hex: siSteam.hex, icon: siSteam, initial: "S", category: "subscription", aliases: ["Steam商店", "Valve"] },
  "playstation": { name: "PlayStation", hex: siPlaystation.hex, icon: siPlaystation, initial: "P", category: "subscription", aliases: ["PSN", "PS Plus", "Sony PlayStation"] },
  "substack": { name: "Substack", hex: siSubstack.hex, icon: siSubstack, initial: "S", category: "subscription", aliases: ["Substack Newsletter"] },
  "patreon": { name: "Patreon", hex: siPatreon.hex, icon: siPatreon, initial: "P", category: "subscription", aliases: ["Patreon赞助"] },
  "douban": { name: "豆瓣", hex: siDouban.hex, icon: siDouban, initial: "豆", category: "subscription", aliases: ["Douban", "豆瓣时间"] },
  "stripe": { name: "Stripe", hex: siStripe.hex, icon: siStripe, initial: "S", category: "finance", aliases: ["Stripe Payments"] },
  "paypal": { name: "PayPal", hex: siPaypal.hex, icon: siPaypal, initial: "P", category: "finance", aliases: ["贝宝"] },
  "wise": { name: "Wise", hex: siWise.hex, icon: siWise, initial: "W", category: "finance", aliases: ["TransferWise"] },
  "visa": { name: "Visa", hex: siVisa.hex, icon: siVisa, initial: "V", category: "finance", aliases: ["维萨卡"] },
  "mastercard": { name: "Mastercard", hex: siMastercard.hex, icon: siMastercard, initial: "M", category: "finance", aliases: ["万事达"] },
  "amex": { name: "American Express", hex: siAmericanexpress.hex, icon: siAmericanexpress, initial: "A", category: "finance", aliases: ["Amex", "美国运通", "运通", "运通卡"] },
  "jcb": { name: "JCB", hex: siJcb.hex, icon: siJcb, initial: "J", category: "finance", aliases: ["JCB卡"] },
  "hsbc": { name: "汇丰银行", hex: siHsbc.hex, icon: siHsbc, initial: "汇", category: "finance", aliases: ["汇丰", "HSBC", "汇丰中国"] },
  "applepay": { name: "Apple Pay", hex: siApplepay.hex, icon: siApplepay, initial: "A", category: "finance", aliases: ["AppleCard"] },
  "kfc": { name: "肯德基", hex: siKfc.hex, icon: siKfc, initial: "肯", category: "food", aliases: ["KFC", "肯德基宅急送"] },
  "ikea": { name: "宜家", hex: siIkea.hex, icon: siIkea, initial: "宜", category: "housing", aliases: ["IKEA", "宜家家居"] },
  "uniqlo": { name: "优衣库", hex: siUniqlo.hex, icon: siUniqlo, initial: "优", category: "shopping", aliases: ["UNIQLO"] },
  "target": { name: "Target", hex: siTarget.hex, icon: siTarget, initial: "T", category: "shopping", aliases: ["Target Store"] },
  "alibabadotcom": { name: "1688", hex: siAlibabadotcom.hex, icon: siAlibabadotcom, initial: "1", category: "shopping", aliases: ["阿里巴巴", "Alibaba.com", "闲鱼"] },
  "tesla": { name: "Tesla", hex: siTesla.hex, icon: siTesla, initial: "T", category: "transport", aliases: ["特斯拉", "特斯拉超级充电"] },
  "uber": { name: "Uber", hex: siUber.hex, icon: siUber, initial: "U", category: "transport", aliases: ["优步", "Uber Eats"] },
  "airbnb": { name: "Airbnb", hex: siAirbnb.hex, icon: siAirbnb, initial: "A", category: "travel", aliases: ["爱彼迎"] },
  "bookingdotcom": { name: "Booking.com", hex: siBookingdotcom.hex, icon: siBookingdotcom, initial: "B", category: "travel", aliases: ["缤客"] },
  "marriott": { name: "万豪", hex: siMarriott.hex, icon: siMarriott, initial: "万", category: "travel", aliases: ["Marriott", "Marriott Bonvoy", "万豪旅享家"] },
  "hilton": { name: "希尔顿", hex: siHilton.hex, icon: siHilton, initial: "希", category: "travel", aliases: ["Hilton", "Hilton Honors"] },

  // —— 定制几何矢量徽记（国内云/出行/零售/影音/运营商/公用事业） ——
  "tencent-cloud": { name: "腾讯云", hex: BRAND_EMBLEMS["tencent-cloud"].hex, icon: BRAND_EMBLEMS["tencent-cloud"], initial: "腾", category: "cloud", aliases: ["Tencent Cloud", "qcloud", "腾讯云计算"] },
  "didi": { name: "滴滴出行", hex: BRAND_EMBLEMS.didi.hex, icon: BRAND_EMBLEMS.didi, initial: "滴", category: "transport", aliases: ["滴滴", "DiDi", "滴滴快车", "花小猪"] },
  "jd": { name: "京东", hex: BRAND_EMBLEMS.jd.hex, icon: BRAND_EMBLEMS.jd, initial: "京", category: "shopping", aliases: ["JD", "JD.com", "京东商城", "京东到家", "京东白条"] },
  "hema": { name: "盒马", hex: BRAND_EMBLEMS.hema.hex, icon: BRAND_EMBLEMS.hema, initial: "盒", category: "food", aliases: ["盒马鲜生", "Freshippo", "Hema"] },
  "adobe": { name: "Adobe", hex: BRAND_EMBLEMS.adobe.hex, icon: BRAND_EMBLEMS.adobe, initial: "A", category: "software", aliases: ["Adobe Creative Cloud", "Adobe Systems", "Photoshop"] },
  "iqiyi": { name: "爱奇艺", hex: BRAND_EMBLEMS.iqiyi.hex, icon: BRAND_EMBLEMS.iqiyi, initial: "爱", category: "subscription", aliases: ["iQIYI", "爱奇艺VIP", "奇异果"] },
  "youku": { name: "优酷", hex: BRAND_EMBLEMS.youku.hex, icon: BRAND_EMBLEMS.youku, initial: "优", category: "subscription", aliases: ["Youku", "优酷VIP"] },
  "keep": { name: "Keep", hex: "584F60", icon: null, initial: "K", category: "health", aliases: ["Keep会员", "卡路里科技"] },
  "wps": { name: "WPS", hex: BRAND_EMBLEMS.wps.hex, icon: BRAND_EMBLEMS.wps, initial: "W", category: "software", aliases: ["WPS Office", "金山办公", "WPS会员"] },
  "pinduoduo": { name: "拼多多", hex: BRAND_EMBLEMS.pinduoduo.hex, icon: BRAND_EMBLEMS.pinduoduo, initial: "拼", category: "shopping", aliases: ["PDD", "Pinduoduo", "多多买菜"] },
  "china-mobile": { name: "中国移动", hex: BRAND_EMBLEMS["china-mobile"].hex, icon: BRAND_EMBLEMS["china-mobile"], initial: "移", category: "subscription", aliases: ["China Mobile", "移动话费", "中国移动通信"] },
  "state-grid": { name: "国家电网", hex: BRAND_EMBLEMS["state-grid"].hex, icon: BRAND_EMBLEMS["state-grid"], initial: "电", category: "housing", aliases: ["State Grid", "网上国网", "电费"] },
  "ziroom": { name: "自如", hex: BRAND_EMBLEMS.ziroom.hex, icon: BRAND_EMBLEMS.ziroom, initial: "自", category: "housing", aliases: ["Ziroom", "自如租房", "房租"] },
  "cmb": { name: "招商银行", hex: BANK_EMBLEMS.cmb.hex, icon: BANK_EMBLEMS.cmb, initial: "招", category: "finance", aliases: ["招行", "CMB", "招商银行信用卡", "招商银行储蓄卡", "掌上生活"] },
  "luckin": { name: "瑞幸咖啡", hex: BRAND_EMBLEMS.luckin.hex, icon: BRAND_EMBLEMS.luckin, initial: "瑞", category: "food", aliases: ["瑞幸", "luckin coffee", "Luckin"] },

  // 国内主流银行与证券卡（已内置 23+ 定制几何矢量徽记）
  "icbc": { name: "工商银行", hex: BANK_EMBLEMS.icbc.hex, icon: BANK_EMBLEMS.icbc, initial: "工", category: "finance", aliases: ["工行", "ICBC", "中国工商银行", "工银e生活"] },
  "ccb": { name: "建设银行", hex: BANK_EMBLEMS.ccb.hex, icon: BANK_EMBLEMS.ccb, initial: "建", category: "finance", aliases: ["建行", "CCB", "中国建设银行"] },
  "abc": { name: "农业银行", hex: BANK_EMBLEMS.abc.hex, icon: BANK_EMBLEMS.abc, initial: "农", category: "finance", aliases: ["农行", "ABC", "中国农业银行"] },
  "boc": { name: "中国银行", hex: BANK_EMBLEMS.boc.hex, icon: BANK_EMBLEMS.boc, initial: "中", category: "finance", aliases: ["中行", "BOC", "Bank of China"] },
  "bocom": { name: "交通银行", hex: BANK_EMBLEMS.bocom.hex, icon: BANK_EMBLEMS.bocom, initial: "交", category: "finance", aliases: ["交行", "BOCOM", "买单吧"] },
  "spdb": { name: "浦发银行", hex: BANK_EMBLEMS.spdb.hex, icon: BANK_EMBLEMS.spdb, initial: "浦", category: "finance", aliases: ["浦发", "SPDB"] },
  "citic": { name: "中信银行", hex: BANK_EMBLEMS.citic.hex, icon: BANK_EMBLEMS.citic, initial: "信", category: "finance", aliases: ["中信", "CITIC Bank", "动卡空间"] },
  "cib": { name: "兴业银行", hex: BANK_EMBLEMS.cib.hex, icon: BANK_EMBLEMS.cib, initial: "兴", category: "finance", aliases: ["兴业", "CIB"] },
  "cmbc": { name: "民生银行", hex: BANK_EMBLEMS.cmbc.hex, icon: BANK_EMBLEMS.cmbc, initial: "民", category: "finance", aliases: ["民生", "CMBC"] },
  "pab": { name: "平安银行", hex: BANK_EMBLEMS.pab.hex, icon: BANK_EMBLEMS.pab, initial: "平", category: "finance", aliases: ["平安口袋银行", "PingAn Bank"] },
  "ceb": { name: "光大银行", hex: BANK_EMBLEMS.ceb.hex, icon: BANK_EMBLEMS.ceb, initial: "光", category: "finance", aliases: ["光大", "CEB", "阳光惠生活"] },
  "psbc": { name: "邮储银行", hex: BANK_EMBLEMS.psbc.hex, icon: BANK_EMBLEMS.psbc, initial: "邮", category: "finance", aliases: ["中国邮政储蓄", "PSBC"] },
  "huaxia": { name: "华夏银行", hex: BANK_EMBLEMS.huaxia.hex, icon: BANK_EMBLEMS.huaxia, initial: "华", category: "finance", aliases: ["华夏信用卡"] },
  "cgb": { name: "广发银行", hex: BANK_EMBLEMS.cgb.hex, icon: BANK_EMBLEMS.cgb, initial: "广", category: "finance", aliases: ["广发", "CGB", "发现精彩"] },
  "standardchartered": { name: "渣打银行", hex: "0072AA", icon: null, initial: "渣", category: "finance", aliases: ["渣打", "Standard Chartered", "SCB"] },
  "dbs": { name: "星展银行", hex: "DC1E32", icon: null, initial: "星", category: "finance", aliases: ["星展", "DBS Bank", "星展中国"] },
  "bankofbeijing": { name: "北京银行", hex: BANK_EMBLEMS.bankofbeijing.hex, icon: BANK_EMBLEMS.bankofbeijing, initial: "京", category: "finance", aliases: ["BOB"] },
  "bankofshanghai": { name: "上海银行", hex: BANK_EMBLEMS.bankofshanghai.hex, icon: BANK_EMBLEMS.bankofshanghai, initial: "沪", category: "finance", aliases: ["BOS"] },
  "ningbobank": { name: "宁波银行", hex: BANK_EMBLEMS.ningbobank.hex, icon: BANK_EMBLEMS.ningbobank, initial: "宁", category: "finance", aliases: ["宁行", "NBCB", "Bank of Ningbo"] },
  "unionpay": { name: "中国银联", hex: BANK_EMBLEMS.unionpay.hex, icon: BANK_EMBLEMS.unionpay, initial: "银", category: "finance", aliases: ["云闪付", "UnionPay"] },
  "huabei": { name: "花呗", hex: "1677FF", icon: null, initial: "花", category: "finance", aliases: ["蚂蚁花呗", "借呗"] },
  "antfortune": { name: "蚂蚁财富", hex: "108EE9", icon: null, initial: "财", category: "finance", aliases: ["Ant Fortune"] },
  "tiantian": { name: "天天基金", hex: "F5501E", icon: null, initial: "基", category: "finance", aliases: ["东方财富", "Eastmoney"] },
  "futu": { name: "富途牛牛", hex: BANK_EMBLEMS.futu.hex, icon: BANK_EMBLEMS.futu, initial: "富", category: "finance", aliases: ["Futu", "moomoo"] },
  "ibkr": { name: "盈透证券", hex: BANK_EMBLEMS.ibkr.hex, icon: BANK_EMBLEMS.ibkr, initial: "盈", category: "finance", aliases: ["Interactive Brokers"] },
  "schwab": { name: "嘉信理财", hex: BANK_EMBLEMS.schwab.hex, icon: BANK_EMBLEMS.schwab, initial: "嘉", category: "finance", aliases: ["Charles Schwab", "Schwab"] },
  "tiger": { name: "老虎证券", hex: BANK_EMBLEMS.tiger.hex, icon: BANK_EMBLEMS.tiger, initial: "虎", category: "finance", aliases: ["Tiger Brokers", "Tiger Trade"] },

  // AI / 云计算 / SaaS
  "openai": { name: "OpenAI", hex: BRAND_EMBLEMS.openai.hex, icon: BRAND_EMBLEMS.openai, initial: "O", category: "subscription", aliases: ["ChatGPT", "ChatGPT Plus", "OpenAI API"] },
  "aws": { name: "AWS", hex: BRAND_EMBLEMS.aws.hex, icon: BRAND_EMBLEMS.aws, initial: "A", category: "cloud", aliases: ["Amazon Web Services", "亚马逊云"] },
  "slack": { name: "Slack", hex: "4A154B", icon: null, initial: "S", category: "software", aliases: ["Slack Pro"] },
  "microsoft365": { name: "Microsoft 365", hex: BRAND_EMBLEMS.microsoft365.hex, icon: BRAND_EMBLEMS.microsoft365, initial: "M", category: "software", aliases: ["Microsoft", "微软", "Office 365", "OneDrive"] },
  "google-one": { name: "Google One", hex: siGoogle.hex, icon: siGoogle, initial: "G", category: "cloud", aliases: ["Google Storage", "Google Play", "Google Workspace", "Google Fi", "Google Drive"] },
  "greencloudvps": { name: "GreenCloudVPS", hex: BRAND_EMBLEMS.greencloudvps.hex, icon: BRAND_EMBLEMS.greencloudvps, initial: "绿", category: "cloud", aliases: ["绿云", "GreenCloud", "绿云VPS"] },
  "racknerd": { name: "RackNerd VPS", hex: BRAND_EMBLEMS.racknerd.hex, icon: BRAND_EMBLEMS.racknerd, initial: "R", category: "cloud", aliases: ["RackNerd", "RN VPS", "RackNerd 云主机"] },
  "bandwagonhost": { name: "搬瓦工 VPS", hex: BRAND_EMBLEMS.bandwagonhost.hex, icon: BRAND_EMBLEMS.bandwagonhost, initial: "瓦", category: "cloud", aliases: ["搬瓦工", "BandwagonHost", "Bandwagon", "BWH", "BWH VPS"] },
  "vps-cloud": { name: "VPS 云主机", hex: BRAND_EMBLEMS["vps-cloud"].hex, icon: BRAND_EMBLEMS["vps-cloud"], initial: "云", category: "cloud", aliases: ["云主机", "云服务器", "海外VPS"] },
  "huawei-cloud": { name: "华为云", hex: BRAND_EMBLEMS["huawei-cloud"].hex, icon: BRAND_EMBLEMS["huawei-cloud"], initial: "华", category: "cloud", aliases: ["Huawei Cloud", "华为云服务", "华为云ECS"] },
  "feishu": { name: "飞书", hex: BRAND_EMBLEMS.feishu.hex, icon: BRAND_EMBLEMS.feishu, initial: "飞", category: "software", aliases: ["Lark", "飞书文档"] },
  "dingtalk": { name: "钉钉", hex: BRAND_EMBLEMS.dingtalk.hex, icon: BRAND_EMBLEMS.dingtalk, initial: "钉", category: "software", aliases: ["DingTalk"] },
  "quark": { name: "夸克网盘", hex: BRAND_EMBLEMS.quark.hex, icon: BRAND_EMBLEMS.quark, initial: "夸", category: "cloud", aliases: ["夸克", "Quark"] },
  "aliyunpan": { name: "阿里云盘", hex: BRAND_EMBLEMS.aliyunpan.hex, icon: BRAND_EMBLEMS.aliyunpan, initial: "盘", category: "cloud", aliases: ["Aliyun Drive"] },
  "weread": { name: "微信读书", hex: siWeread.hex, icon: siWeread, initial: "读", category: "subscription", aliases: ["WeRead", "微信读书会员"] },
  "dedao": { name: "得到", hex: "FA7418", icon: null, initial: "得", category: "subscription", aliases: ["得到App", "罗辑思维"] },
  "yuque": { name: "语雀", hex: BRAND_EMBLEMS.yuque.hex, icon: BRAND_EMBLEMS.yuque, initial: "雀", category: "software", aliases: ["Yuque"] },
  "flomo": { name: "flomo", hex: "30CF79", icon: null, initial: "f", category: "software", aliases: ["浮墨笔记"] },

  // 餐饮 / 茶饮 / 商超
  "heytea": { name: "喜茶", hex: "18181B", icon: null, initial: "喜", category: "food", aliases: ["HEYTEA", "喜茶GO"] },
  "chagee": { name: "霸王茶姬", hex: "B91C1C", icon: null, initial: "茶", category: "food", aliases: ["CHAGEE"] },
  "mixue": { name: "蜜雪冰城", hex: "E60012", icon: null, initial: "雪", category: "food", aliases: ["MIXUE"] },
  "nayuki": { name: "奈雪的茶", hex: "84BD00", icon: null, initial: "奈", category: "food", aliases: ["奈雪", "Nayuki"] },
  "manner": { name: "Manner", hex: "27272A", icon: null, initial: "M", category: "food", aliases: ["Manner Coffee", "Manner咖啡"] },
  "eleme": { name: "饿了么", hex: "0097FF", icon: null, initial: "饿", category: "food", aliases: ["Ele.me", "淘宝小时达"] },
  "decathlon": { name: "迪卡侬", hex: "0082C3", icon: null, initial: "迪", category: "shopping", aliases: ["Decathlon"] },
  "muji": { name: "无印良品", hex: "7F0019", icon: null, initial: "无", category: "shopping", aliases: ["MUJI"] },
  "costco": { name: "Costco", hex: "E31837", icon: null, initial: "C", category: "shopping", aliases: ["开市客", "Costco开市客"] },
  "yonghui": { name: "永辉超市", hex: "E60012", icon: null, initial: "永", category: "shopping", aliases: ["永辉生活", "Yonghui"] },
  "walmart": { name: "沃尔玛", hex: "0071CE", icon: null, initial: "沃", category: "shopping", aliases: ["Walmart"] },
  "pangdonglai": { name: "胖东来", hex: "D97706", icon: null, initial: "胖", category: "shopping", aliases: ["DL胖东来"] },

  // 出行 / 新能源 / 运营商 / 快递 / 文娱
  "gaode": { name: "高德打车", hex: "2676FF", icon: null, initial: "高", category: "transport", aliases: ["高德地图", "Amap"] },
  "hellobike": { name: "哈啰", hex: "009DFF", icon: null, initial: "哈", category: "transport", aliases: ["哈啰单车", "哈啰出行", "Hello"] },
  "feizhu": { name: "飞猪", hex: "FFC900", icon: null, initial: "猪", category: "travel", aliases: ["飞猪旅行", "Fliggy"] },
  "qunar": { name: "去哪儿", hex: "00BCD4", icon: null, initial: "去", category: "travel", aliases: ["去哪儿网", "Qunar"] },
  "csair": { name: "南方航空", hex: siChinasouthernairlines.hex, icon: siChinasouthernairlines, initial: "南", category: "travel", aliases: ["南航", "China Southern"] },
  "ceair": { name: "东方航空", hex: siChinaeasternairlines.hex, icon: siChinaeasternairlines, initial: "东", category: "travel", aliases: ["东航", "China Eastern"] },
  "airchina": { name: "中国国航", hex: siAirchina.hex, icon: siAirchina, initial: "国", category: "travel", aliases: ["国航", "Air China"] },
  "nio": { name: "蔚来", hex: "00B2A9", icon: null, initial: "蔚", category: "transport", aliases: ["NIO", "蔚来汽车", "NIO Power"] },
  "xpeng": { name: "小鹏汽车", hex: "0D75F8", icon: null, initial: "鹏", category: "transport", aliases: ["小鹏", "XPeng"] },
  "lixiang": { name: "理想汽车", hex: "005A4B", icon: null, initial: "理", category: "transport", aliases: ["Li Auto", "理想"] },
  "byd": { name: "比亚迪", hex: "D91E2A", icon: null, initial: "比", category: "transport", aliases: ["BYD", "比亚迪海洋"] },
  "china-unicom": { name: "中国联通", hex: BRAND_EMBLEMS["china-unicom"].hex, icon: BRAND_EMBLEMS["china-unicom"], initial: "联", category: "subscription", aliases: ["China Unicom", "联通话费", "联通宽带", "中国联通通信", "联通"] },
  "china-telecom": { name: "中国电信", hex: BRAND_EMBLEMS["china-telecom"].hex, icon: BRAND_EMBLEMS["china-telecom"], initial: "信", category: "subscription", aliases: ["China Telecom", "电信宽带", "电信话费", "中国电信宽带", "电信"] },
  "sinopec": { name: "中国石化", hex: "E60012", icon: null, initial: "石", category: "transport", aliases: ["中石化", "易捷", "Sinopec"] },
  "petrochina": { name: "中国石油", hex: "E62117", icon: null, initial: "油", category: "transport", aliases: ["中石油", "PetroChina"] },
  "sf-express": { name: "顺丰速运", hex: BRAND_EMBLEMS["sf-express"].hex, icon: BRAND_EMBLEMS["sf-express"], initial: "顺", category: "other", aliases: ["顺丰", "SF Express"] },
  "cainiao": { name: "菜鸟", hex: "006EFF", icon: null, initial: "菜", category: "other", aliases: ["菜鸟驿站", "菜鸟裹裹"] },
  "qq-music": { name: "QQ音乐", hex: BRAND_EMBLEMS["qq-music"].hex, icon: BRAND_EMBLEMS["qq-music"], initial: "音", category: "subscription", aliases: ["QQMusic", "绿钻"] },
  "tencent-video": { name: "腾讯视频", hex: BRAND_EMBLEMS["tencent-video"].hex, icon: BRAND_EMBLEMS["tencent-video"], initial: "视", category: "subscription", aliases: ["Tencent Video", "腾讯视频VIP"] },
  "mango-tv": { name: "芒果TV", hex: "FF6A00", icon: null, initial: "芒", category: "subscription", aliases: ["MangoTV"] },
  "ximalaya": { name: "喜马拉雅", hex: "F86442", icon: null, initial: "喜", category: "subscription", aliases: ["Ximalaya", "喜马拉雅FM"] },
  "xiaoyuzhou": { name: "小宇宙", hex: "48A4D6", icon: null, initial: "宇", category: "subscription", aliases: ["小宇宙播客"] },
  "nintendo": { name: "Nintendo", hex: "E60012", icon: null, initial: "N", category: "subscription", aliases: ["任天堂", "Nintendo eShop", "Nintendo Switch"] },
  "dazhongdianping": { name: "大众点评", hex: "FF6633", icon: null, initial: "评", category: "food", aliases: ["点评"] },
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

/** 计算 6 位 hex 相对亮度（0..1），用于在浅/深模式下保护文字与图形对比度。 */
export function brandLuminance(hex: string): number {
  const clean = hex.replace(/^#/, "");
  if (clean.length !== 6) return 0.5;
  const v = (i: number) => parseInt(clean.slice(i, i + 2), 16) / 255;
  return 0.2126 * v(0) + 0.7152 * v(2) + 0.0722 * v(4);
}

/** 返回与当前主题背景保持足够对比度的品牌图形前景色。 */
export function brandContrastColor(hex: string, dark: boolean): string {
  const lum = brandLuminance(hex);
  const raw = "#" + hex.replace(/^#/, "");
  if (dark && lum < 0.18) return "var(--foreground)";
  if (!dark && lum > 0.72) return `color-mix(in oklab, ${raw} 58%, var(--foreground))`;
  return raw;
}

/** 返回用于品牌浅底/色块的背景色（高亮度黄色在浅底降低透明饱和并压暗边缘）。 */
export function brandSurfaceBg(hex: string, dark: boolean, mode: "glyph" | "initial"): string {
  const lum = brandLuminance(hex);
  const raw = "#" + hex.replace(/^#/, "");
  if (mode === "glyph") {
    const ratio = dark ? 22 : lum > 0.72 ? 20 : 12;
    return `color-mix(in oklab, ${raw} ${ratio}%, transparent)`;
  }
  if (!dark && lum > 0.68) {
    return `color-mix(in oklab, ${raw} 62%, var(--foreground))`;
  }
  return raw;
}

/** 规范化：全角转半角、去空白与常见后缀、小写。 */
export function normalizeMerchant(raw: string): string {
  return raw
    .normalize("NFKC")
    .toLowerCase()
    .replace(/(股份)?有限(责任)?公司|科技|信息技术|网络技术|商贸|旗舰店|官方|\(.*?\)|（.*?）/g, "")
    .replace(/[\s·・\-_.,，。:：'’"]/g, "");
}

const INDEX = BRAND_LIST.map((b) => ({
  b,
  names: [b.name, ...b.aliases].map(normalizeMerchant).filter((n) => n.length > 0),
}));

/** 识别链：精确（品牌名/键）→ 别名 → 模糊（包含任一名字，≥2 字，最长者胜）→ 降级为 none。 */
export function recognizeBrand(raw: string | null | undefined): BrandMatch {
  if (!raw) return { brand: null, via: "none" };
  const n = normalizeMerchant(raw);
  if (!n) return { brand: null, via: "none" };
  for (const { b } of INDEX) {
    if (normalizeMerchant(b.name) === n || normalizeMerchant(b.key) === n) {
      return { brand: b, via: "exact", matched: b.name };
    }
  }
  for (const { b, names } of INDEX) {
    const hit = names.find((x) => x === n);
    if (hit) return { brand: b, via: "alias", matched: hit };
  }
  let best: { b: Brand; hit: string } | null = null;
  for (const { b, names } of INDEX) {
    for (const x of names) {
      if (x.length >= 2 && (n.includes(x) || (n.length >= 2 && x.includes(n))) && (!best || x.length > best.hit.length)) {
        best = { b, hit: x };
      }
    }
  }
  return best ? { brand: best.b, via: "fuzzy", matched: best.hit } : { brand: null, via: "none" };
}
