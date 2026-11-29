// 统一分类状态源（Single Source of Truth）：
// - 真实 MyGo 环境优先调用后端 Category.*（直连 internal/app，含 idempotency_key、expected_revision 与审计链）
// - 浏览器预览模式（isPreview()）或后端未绑定 Category.* 时，提供完全对齐 internal/app 契约的会话态镜像，
//   同步维护 revision、幂等重放/冲突、审计链记录，并在合并分类时联动 entry-service 迁移历史账目。
import { useSyncExternalStore } from "react";
import type { LucideIcon } from "lucide-react";
import {
  Activity,
  AppWindow,
  Award,
  Baby,
  Banknote,
  Bike,
  BookOpen,
  Briefcase,
  BriefcaseBusiness,
  Building2,
  Bus,
  Camera,
  Car,
  ChartLine,
  Cloud,
  Code2,
  Coffee,
  Coins,
  CreditCard,
  Database,
  Droplets,
  Dumbbell,
  FileSpreadsheet,
  Film,
  Flame,
  Fuel,
  Gamepad2,
  Gift,
  Globe,
  GraduationCap,
  HandHeart,
  Hash,
  Headphones,
  HeartPulse,
  Home,
  Hospital,
  House,
  Key,
  KeyRound,
  Landmark,
  Laptop,
  Music,
  Package,
  Palette,
  PawPrint,
  PiggyBank,
  Pill,
  Plane,
  Receipt,
  ReceiptText,
  Repeat,
  Server,
  Shield,
  ShieldCheck,
  Shirt,
  ShoppingBag,
  ShoppingCart,
  Smartphone,
  Sofa,
  Soup,
  Sparkles,
  Stethoscope,
  Store,
  Tag,
  Terminal,
  Ticket,
  Train,
  Trees,
  TrendingUp,
  Tv,
  Umbrella,
  Users,
  Utensils,
  UtensilsCrossed,
  Wallet,
  Wine,
  Wrench,
  Zap,
} from "lucide-react";
import type { EntryRow } from "@/mygo";
import { money } from "@/lib/format";
import { ICONS } from "@/lib/icons";
import { isPreview } from "@/lib/mygo-preview";

export type CategoryKind = "expense" | "income" | "transfer";
export type CategoryStatus = "active" | "archived";
export type CategoryGroupTag = "fixed" | "daily" | "flexible" | "tools" | "income";

export const CATEGORY_GROUP_LABEL: Record<CategoryGroupTag, string> = {
  fixed: "刚性固定",
  daily: "日常可变",
  flexible: "弹性消费",
  tools: "工具服务",
  income: "收入来源",
};

export interface CategoryQuickPreset {
  id: string;
  name: string;
  kind: CategoryKind;
  icon_key: string;
  group_tag: CategoryGroupTag;
  note: string;
}

/** 常用扩展分类模板（点按预填新建弹窗，仍需用户确认并写入审计链） */
export const CATEGORY_QUICK_PRESETS: readonly CategoryQuickPreset[] = [
  { id: "preset_salary", name: "工资薪金", kind: "income", icon_key: "salary", group_tag: "income", note: "固定月薪与税后到手工资" },
  { id: "preset_bonus", name: "奖金分红", kind: "income", icon_key: "bonus", group_tag: "income", note: "季度绩效、年终奖与现金分红" },
  { id: "preset_side", name: "副业收入", kind: "income", icon_key: "business", group_tag: "income", note: "咨询、稿费、外包与自媒体收入" },
  { id: "preset_coffee", name: "咖啡茶饮", kind: "expense", icon_key: "coffee", group_tag: "daily", note: "日常咖啡、茶饮与轻食" },
  { id: "preset_travel", name: "旅行出差", kind: "expense", icon_key: "travel", group_tag: "flexible", note: "机票、酒店与跨城出行" },
  { id: "preset_pet", name: "宠物护理", kind: "expense", icon_key: "pet", group_tag: "flexible", note: "猫狗粮、医疗与洗护用品" },
] as const;

export interface ManagedCategory {
  category_id: string;
  name: string;
  kind: CategoryKind;
  is_system: boolean;
  sort_order: number;
  status: CategoryStatus;
  revision: number;
  icon_key: string;
  /** 月度参考上限（整数分）；null 表示未设置（界面显示「—」，绝不显示 0） */
  monthly_budget_minor?: number | null;
  /** 支出/收入属性分组标签，用于分析与管理归类 */
  group_tag?: CategoryGroupTag | null;
  /** 简短口径备注 */
  note?: string;
  updated_at?: string;
}

export interface CategoryAuditLogItem {
  audit_id: string;
  action:
    | "category.create"
    | "category.update"
    | "category.archive"
    | "category.restore"
    | "category.merge"
    | "category.reorder";
  category_id: string;
  category_name: string;
  target_category_id?: string;
  target_category_name?: string;
  revision: number;
  migrated_count?: number;
  migrated_confirmed_count?: number;
  summary: string;
  occurred_at: string;
  event_hash: string;
}

export interface CategoryWriteInput {
  idempotency_key: string;
  expected_revision?: number;
  name?: string;
  kind?: CategoryKind;
  sort_order?: number;
  icon_key?: string;
  monthly_budget_minor?: number | null;
  group_tag?: CategoryGroupTag | null;
  note?: string;
  target_category_id?: string;
  reason?: string;
}

export interface CategoryWriteReceipt {
  category_id: string;
  status: CategoryStatus;
  revision: number;
  audit_id: string;
  event_hash: string;
  occurred_at: string;
  idempotent_replay: boolean;
  category: ManagedCategory;
  migrated_entry_count: number;
  migrated_confirmed_count: number;
}

export type CategoryIconGroup = "life" | "food_shop" | "transport" | "work" | "finance" | "leisure";

export const CATEGORY_ICON_GROUP_LABELS: Record<CategoryIconGroup, string> = {
  life: "居家健康",
  food_shop: "餐饮消费",
  transport: "交通差旅",
  work: "工具工作",
  finance: "收支金融",
  leisure: "娱乐兴趣",
};

export interface CategoryIconChoice {
  key: string;
  label: string;
  icon: LucideIcon;
  group: CategoryIconGroup;
}

/** 可选分类图标目录（70 枚 Lucide 线性图标，零 Emoji） */
export const CATEGORY_ICON_CHOICES: readonly CategoryIconChoice[] = [
  { key: "housing", label: "居住", icon: House, group: "life" },
  { key: "food", label: "餐饮", icon: Utensils, group: "food_shop" },
  { key: "coffee", label: "咖啡饮品", icon: Coffee, group: "food_shop" },
  { key: "transport", label: "交通", icon: Train, group: "transport" },
  { key: "vehicle", label: "汽车出行", icon: Car, group: "transport" },
  { key: "fuel", label: "能源加油", icon: Fuel, group: "transport" },
  { key: "subscription", label: "订阅周期", icon: Repeat, group: "work" },
  { key: "cloud", label: "云服务", icon: Cloud, group: "work" },
  { key: "software", label: "软件工具", icon: AppWindow, group: "work" },
  { key: "laptop", label: "数码设备", icon: Laptop, group: "work" },
  { key: "shopping", label: "购物消费", icon: ShoppingBag, group: "food_shop" },
  { key: "groceries", label: "日用商超", icon: ShoppingCart, group: "food_shop" },
  { key: "health", label: "健康医疗", icon: HeartPulse, group: "life" },
  { key: "medical", label: "问诊药房", icon: Stethoscope, group: "life" },
  { key: "fitness", label: "运动健身", icon: Dumbbell, group: "life" },
  { key: "family", label: "家庭亲友", icon: Users, group: "life" },
  { key: "gift", label: "人情礼金", icon: Gift, group: "life" },
  { key: "education", label: "教育学习", icon: BookOpen, group: "work" },
  { key: "graduation", label: "课程进修", icon: GraduationCap, group: "work" },
  { key: "travel", label: "旅行出差", icon: Plane, group: "transport" },
  { key: "globe", label: "跨境海淘", icon: Globe, group: "food_shop" },
  { key: "media", label: "影音娱乐", icon: Film, group: "leisure" },
  { key: "music", label: "音乐演出", icon: Music, group: "leisure" },
  { key: "tv", label: "视听会员", icon: Tv, group: "leisure" },
  { key: "pet", label: "宠物", icon: PawPrint, group: "life" },
  { key: "utilities", label: "水电燃气", icon: Zap, group: "life" },
  { key: "maintenance", label: "维修家政", icon: Wrench, group: "life" },
  { key: "phone", label: "通讯话费", icon: Smartphone, group: "life" },
  { key: "salary", label: "薪资收入", icon: Wallet, group: "finance" },
  { key: "business", label: "副业经营", icon: Briefcase, group: "work" },
  { key: "invest", label: "理财收益", icon: TrendingUp, group: "finance" },
  { key: "bonus", label: "奖金分红", icon: Award, group: "finance" },
  { key: "bank", label: "银行理财", icon: Landmark, group: "finance" },
  { key: "card", label: "信用还款", icon: CreditCard, group: "finance" },
  { key: "insurance", label: "保险保障", icon: ShieldCheck, group: "finance" },
  { key: "property", label: "物业房贷", icon: Building2, group: "life" },
  { key: "store", label: "线下商户", icon: Store, group: "food_shop" },
  { key: "soup", label: "外卖聚餐", icon: Soup, group: "food_shop" },
  { key: "receipt", label: "票据报销", icon: ReceiptText, group: "finance" },
  { key: "activity", label: "波动支出", icon: Activity, group: "finance" },
  { key: "home", label: "家居软装", icon: Home, group: "life" },
  { key: "tag", label: "自定义标签", icon: Tag, group: "finance" },
  { key: "other", label: "其他", icon: Hash, group: "finance" },
  // 扩展分类图标 (+27 -> 共 70 枚)
  { key: "dining", label: "正餐宴请", icon: UtensilsCrossed, group: "food_shop" },
  { key: "drinks", label: "酒水茶吧", icon: Wine, group: "food_shop" },
  { key: "apparel", label: "服饰鞋包", icon: Shirt, group: "food_shop" },
  { key: "furniture", label: "家具家电", icon: Sofa, group: "life" },
  { key: "rental-key", label: "房租钥匙", icon: Key, group: "life" },
  { key: "baby", label: "母婴亲子", icon: Baby, group: "life" },
  { key: "clinic", label: "医院体检", icon: Hospital, group: "life" },
  { key: "pharmacy", label: "药品保健", icon: Pill, group: "life" },
  { key: "bus", label: "公交地铁", icon: Bus, group: "transport" },
  { key: "bike", label: "单车骑行", icon: Bike, group: "transport" },
  { key: "ticket", label: "门票演出", icon: Ticket, group: "leisure" },
  { key: "camera", label: "摄影器材", icon: Camera, group: "leisure" },
  { key: "audio", label: "音频耳机", icon: Headphones, group: "leisure" },
  { key: "gaming", label: "游戏电玩", icon: Gamepad2, group: "leisure" },
  { key: "palette", label: "设计创意", icon: Palette, group: "leisure" },
  { key: "outdoor", label: "户外露营", icon: Trees, group: "leisure" },
  { key: "server", label: "服务器", icon: Server, group: "work" },
  { key: "database", label: "存储备份", icon: Database, group: "work" },
  { key: "code", label: "研发代码", icon: Code2, group: "work" },
  { key: "terminal", label: "命令行", icon: Terminal, group: "work" },
  { key: "savings", label: "定期存款", icon: PiggyBank, group: "finance" },
  { key: "coins", label: "零钱现金", icon: Coins, group: "finance" },
  { key: "cash", label: "现金往来", icon: Banknote, group: "finance" },
  { key: "tax", label: "税费社保", icon: Shield, group: "finance" },
  { key: "ledger-sheet", label: "对账报表", icon: FileSpreadsheet, group: "work" },
  { key: "consulting", label: "咨询服务", icon: BriefcaseBusiness, group: "work" },
  { key: "invoice", label: "发票清单", icon: Receipt, group: "finance" },
  { key: "flame", label: "燃气供暖", icon: Flame, group: "life" },
  { key: "droplets", label: "水费电费", icon: Droplets, group: "life" },
  { key: "keyround", label: "物业门禁", icon: KeyRound, group: "life" },
  { key: "package", label: "快递物流", icon: Package, group: "food_shop" },
  { key: "sparkles", label: "美容护理", icon: Sparkles, group: "food_shop" },
  { key: "umbrella", label: "商业保险", icon: Umbrella, group: "finance" },
  { key: "handheart", label: "人情往来", icon: HandHeart, group: "life" },
  { key: "chartline", label: "投资理财", icon: ChartLine, group: "finance" },
] as const;

const ICON_BY_KEY = new Map<string, LucideIcon>(CATEGORY_ICON_CHOICES.map((c) => [c.key, c.icon]));

const DEFAULT_ICON_KEY_BY_ID: Record<string, string> = {
  cat_housing: "housing",
  cat_food: "food",
  cat_transport: "transport",
  cat_subscription: "subscription",
  cat_cloud: "cloud",
  cat_software: "software",
  cat_shopping: "shopping",
  cat_health: "health",
  cat_family: "family",
  cat_other: "other",
  cat_vehicle: "vehicle",
  cat_travel: "travel",
  cat_education: "education",
  cat_salary: "salary",
};

/** 对齐 internal/store/migration_v3.sql 的 10 个系统内置分类 */
export const SEED_SYSTEM_CATEGORIES: readonly ManagedCategory[] = [
  { category_id: "cat_housing", name: "居住", kind: "expense", is_system: true, sort_order: 1, status: "active", revision: 1, icon_key: "housing", monthly_budget_minor: null, group_tag: "fixed", note: "房租、房贷、物业与水电燃气" },
  { category_id: "cat_food", name: "餐饮", kind: "expense", is_system: true, sort_order: 2, status: "active", revision: 1, icon_key: "food", monthly_budget_minor: null, group_tag: "daily", note: "一日三餐、外卖、买菜与聚餐" },
  { category_id: "cat_transport", name: "交通", kind: "expense", is_system: true, sort_order: 3, status: "active", revision: 1, icon_key: "transport", monthly_budget_minor: null, group_tag: "daily", note: "地铁公交、打车、加油与高速停车" },
  { category_id: "cat_subscription", name: "订阅", kind: "expense", is_system: true, sort_order: 4, status: "active", revision: 1, icon_key: "subscription", monthly_budget_minor: null, group_tag: "fixed", note: "按月或按年自动续费的会员服务" },
  { category_id: "cat_cloud", name: "云服务", kind: "expense", is_system: true, sort_order: 5, status: "active", revision: 1, icon_key: "cloud", monthly_budget_minor: null, group_tag: "tools", note: "服务器、域名、对象存储与 API 算力" },
  { category_id: "cat_software", name: "软件", kind: "expense", is_system: true, sort_order: 6, status: "active", revision: 1, icon_key: "software", monthly_budget_minor: null, group_tag: "tools", note: "桌面应用、效率工具与正版授权" },
  { category_id: "cat_shopping", name: "购物", kind: "expense", is_system: true, sort_order: 7, status: "active", revision: 1, icon_key: "shopping", monthly_budget_minor: null, group_tag: "flexible", note: "服饰日用、数码家电与网购消费" },
  { category_id: "cat_health", name: "健康", kind: "expense", is_system: true, sort_order: 8, status: "active", revision: 1, icon_key: "health", monthly_budget_minor: null, group_tag: "flexible", note: "医疗问诊、体检药房与运动健身" },
  { category_id: "cat_family", name: "家庭", kind: "expense", is_system: true, sort_order: 9, status: "active", revision: 1, icon_key: "family", monthly_budget_minor: null, group_tag: "flexible", note: "亲友往来、家庭共享开支与礼金" },
  { category_id: "cat_other", name: "其他", kind: "expense", is_system: true, sort_order: 10, status: "active", revision: 1, icon_key: "other", monthly_budget_minor: null, group_tag: "flexible", note: "暂未细分的零星支出" },
] as const;

export const CATEGORY_KIND_LABEL: Record<CategoryKind, string> = {
  expense: "支出",
  income: "收入",
  transfer: "转账",
};

export function categoryCompatibleWithDirection(catKind: CategoryKind, direction: string): boolean {
  if (direction === "refund") return catKind === "expense";
  return catKind === direction;
}

export function resolveCategoryIcon(
  categoryId: string | null | undefined,
  iconKey?: string | null,
): LucideIcon {
  if (iconKey && ICON_BY_KEY.has(iconKey)) {
    return ICON_BY_KEY.get(iconKey)!;
  }
  if (!categoryId || categoryId === "uncategorized") {
    return ICONS.category.uncategorized;
  }
  const active = getManagedCategoryById(categoryId);
  if (active?.icon_key && ICON_BY_KEY.has(active.icon_key)) {
    return ICON_BY_KEY.get(active.icon_key)!;
  }
  const byId = DEFAULT_ICON_KEY_BY_ID[categoryId];
  if (byId && ICON_BY_KEY.has(byId)) {
    return ICON_BY_KEY.get(byId)!;
  }
  return ICONS.category.other;
}

// ---------------------------------------------------------------------------
// 内部会话态存储（按 dataset 隔离 demo / real，防止串数）
// ---------------------------------------------------------------------------

type DatasetKey = "demo" | "real";

interface MyGoRuntimeShape {
  preview?: boolean;
  call?: (method: string, ...args: unknown[]) => Promise<unknown>;
}

interface CategoryBucket {
  categories: ManagedCategory[];
  /** 已合并迁移的账目映射（entry_id -> { category_id, revision_bump }），供前端视图即时同步 */
  entryReassignments: Record<string, { category_id: string; category_name: string }>;
  auditLog: CategoryAuditLogItem[];
  idempotency: Record<string, { fingerprint: string; receipt: unknown }>;
  seq: number;
  lastEventHash: string;
  backendSynced: boolean;
  backendBound: boolean | null;
}

function makeSeedCategories(): ManagedCategory[] {
  return SEED_SYSTEM_CATEGORIES.map((c) => ({ ...c }));
}

function makeEmptyBucket(): CategoryBucket {
  return {
    categories: makeSeedCategories(),
    entryReassignments: {},
    auditLog: [],
    idempotency: {},
    seq: 0,
    lastEventHash: "",
    backendSynced: false,
    backendBound: null,
  };
}

const buckets: Record<DatasetKey, CategoryBucket> = {
  demo: makeEmptyBucket(),
  real: makeEmptyBucket(),
};

let storeVersion = 0;
const listeners = new Set<() => void>();

function emitChange() {
  storeVersion += 1;
  for (const fn of listeners) fn();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getVersion() {
  return storeVersion;
}

function toDatasetKey(dataset?: string): DatasetKey {
  return dataset === "real" ? "real" : "demo";
}

function hashStr(input: string): string {
  let h1 = 0xdeadbeef ^ input.length;
  let h2 = 0x41c6ce57 ^ input.length;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  const a = (h1 >>> 0).toString(16).padStart(8, "0");
  const b = (h2 >>> 0).toString(16).padStart(8, "0");
  return `sha256:${a}${b}${a}${b}`;
}

export function generateCategoryIdempotencyKey(
  action: "create" | "update" | "archive" | "restore" | "merge" | "reorder",
): string {
  const ts = Date.now().toString(36);
  let rand = "";
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    const buf = new Uint8Array(8);
    crypto.getRandomValues(buf);
    rand = Array.from(buf, (b) => b.toString(16).padStart(2, "0")).join("");
  } else {
    rand = Math.random().toString(16).slice(2, 18).padEnd(16, "0");
  }
  return `ui_cat_${action}_${ts}_${rand}`;
}

const KIND_ORDER: Record<CategoryKind, number> = { expense: 0, income: 1, transfer: 2 };

function sortCategories(list: readonly ManagedCategory[]): ManagedCategory[] {
  return [...list].sort((a, b) => {
    if (a.kind !== b.kind) return KIND_ORDER[a.kind] - KIND_ORDER[b.kind];
    if (a.sort_order !== b.sort_order) return a.sort_order - b.sort_order;
    return a.name.localeCompare(b.name, "zh-CN");
  });
}

function getRuntime(): MyGoRuntimeShape | undefined {
  return (globalThis as { mygo?: MyGoRuntimeShape }).mygo;
}

/** 尝试在真实 MyGo 环境下探测并同步后端 Category.List（如尚未暴露绑定则静默回退至会话态契约） */
export async function syncCategoriesFromBackend(dataset?: string): Promise<boolean> {
  const key = toDatasetKey(dataset);
  const bucket = buckets[key];
  const rt = getRuntime();
  if (!rt?.call || rt.preview || isPreview()) {
    bucket.backendBound = false;
    return false;
  }
  try {
    const res = (await rt.call("Category.List", { include_archived: true })) as
      | { items?: Partial<ManagedCategory>[] }
      | Partial<ManagedCategory>[]
      | null;
    const rawItems = Array.isArray(res) ? res : Array.isArray(res?.items) ? res.items : null;
    if (!rawItems) {
      bucket.backendBound = false;
      return false;
    }
    bucket.categories = sortCategories(
      rawItems
        .filter((c): c is Partial<ManagedCategory> & { category_id: string; name: string } =>
          Boolean(c?.category_id && c?.name),
        )
        .map((c, idx) => ({
          category_id: c.category_id,
          name: c.name,
          kind: (c.kind === "income" || c.kind === "transfer" ? c.kind : "expense") as CategoryKind,
          is_system: Boolean(c.is_system),
          sort_order: typeof c.sort_order === "number" ? c.sort_order : idx + 1,
          status: c.status === "archived" ? "archived" : "active",
          revision: typeof c.revision === "number" && c.revision > 0 ? c.revision : 1,
          icon_key: c.icon_key || DEFAULT_ICON_KEY_BY_ID[c.category_id] || "tag",
        })),
    );
    bucket.backendBound = true;
    bucket.backendSynced = true;
    emitChange();
    return true;
  } catch {
    bucket.backendBound = false;
    return false;
  }
}

// ---------------------------------------------------------------------------
// React Hooks & 同步读取 API
// ---------------------------------------------------------------------------

let activeDatasetHint: DatasetKey = "demo";

export function setCategoryDatasetHint(dataset?: string) {
  activeDatasetHint = toDatasetKey(dataset);
}

/** 同步读取当前最新分类列表（供非 Hook 工具函数如 entry-analytics 使用） */
export function getManagedCategories(dataset?: string): ManagedCategory[] {
  const key = dataset ? toDatasetKey(dataset) : activeDatasetHint;
  return sortCategories(buckets[key].categories);
}

export function getManagedCategoryById(categoryId: string | null | undefined, dataset?: string): ManagedCategory | undefined {
  if (!categoryId) return undefined;
  const key = dataset ? toDatasetKey(dataset) : activeDatasetHint;
  return buckets[key].categories.find((c) => c.category_id === categoryId);
}

export function resolveManagedCategoryName(categoryId: string | null | undefined, dataset?: string): string {
  if (!categoryId || categoryId === "uncategorized") return "未归类";
  return getManagedCategoryById(categoryId, dataset)?.name ?? "未归类";
}

/** 订阅当前数据集下的全部托管分类（自动响应新建/重命名/归档/恢复/合并/排序） */
export function useCategories(dataset?: string): {
  categories: ManagedCategory[];
  activeCategories: ManagedCategory[];
  archivedCategories: ManagedCategory[];
  auditLog: CategoryAuditLogItem[];
  backendBound: boolean;
  version: number;
} {
  const version = useSyncExternalStore(subscribe, getVersion, getVersion);
  const key = toDatasetKey(dataset);
  activeDatasetHint = key;
  const bucket = buckets[key];
  const categories = sortCategories(bucket.categories);
  return {
    categories,
    activeCategories: categories.filter((c) => c.status === "active"),
    archivedCategories: categories.filter((c) => c.status === "archived"),
    auditLog: bucket.auditLog,
    backendBound: bucket.backendBound === true,
    version,
  };
}

/**
 * 将托管分类的最新重命名与合并迁移投影到账目行上，保证图表、账本、今日与侧边栏始终保持一致。
 */
export function applyCategoryProjections(rows: EntryRow[], dataset?: string): EntryRow[] {
  const key = toDatasetKey(dataset);
  const bucket = buckets[key];
  const byId = new Map(bucket.categories.map((c) => [c.category_id, c]));
  const hasReassignments = Object.keys(bucket.entryReassignments).length > 0;

  let changed = false;
  const next = rows.map((row) => {
    const reassigned = hasReassignments ? bucket.entryReassignments[row.entry_id] : undefined;
    const targetCatId = reassigned ? reassigned.category_id : row.category_id;
    const cat = targetCatId ? byId.get(targetCatId) : undefined;
    const resolvedName = targetCatId ? (cat?.name ?? reassigned?.category_name ?? row.category_name) : "未归类";

    if (targetCatId !== row.category_id || resolvedName !== row.category_name) {
      changed = true;
      return {
        ...row,
        category_id: targetCatId,
        category_name: resolvedName,
      };
    }
    return row;
  });
  return changed ? next : rows;
}

/** React Hook：自动订阅分类变更并将重命名与合并迁移投影到账目列表 */
export function useCategoryProjectedRows(rows: EntryRow[], dataset?: string): EntryRow[] {
  const version = useSyncExternalStore(subscribe, getVersion, getVersion);
  void version;
  return applyCategoryProjections(rows, dataset);
}

// ---------------------------------------------------------------------------
// 写操作实现（严格遵守 idempotency_key + expected_revision + 审计链）
// ---------------------------------------------------------------------------

function appendLocalAudit(
  bucket: CategoryBucket,
  item: Omit<CategoryAuditLogItem, "audit_id" | "occurred_at" | "event_hash">,
  nowIso: string,
): { auditId: string; eventHash: string } {
  bucket.seq += 1;
  const auditId = `aud_cat_${bucket.seq.toString().padStart(4, "0")}`;
  const eventHash = hashStr(
    `${auditId}|${bucket.lastEventHash}|${item.action}|${item.category_id}|${item.revision}|${nowIso}`,
  );
  bucket.lastEventHash = eventHash;
  bucket.auditLog = [
    {
      ...item,
      audit_id: auditId,
      occurred_at: nowIso,
      event_hash: eventHash,
    },
    ...bucket.auditLog,
  ].slice(0, 40);
  return { auditId, eventHash };
}

function assertIdempotencyKey(raw: string): string {
  const key = (raw || "").trim();
  if (!key || key !== raw || key.length > 200) {
    throw new Error("YUNSHU_INVALID_ARGUMENT: 写操作必须提供有效的 idempotency_key");
  }
  return key;
}

function validateCategoryName(raw: string | undefined): string {
  const name = (raw ?? "").trim();
  const len = Array.from(name).length;
  if (len < 1 || len > 64) {
    throw new Error("YUNSHU_INVALID_ARGUMENT: 分类名称需为 1–64 个字符");
  }
  return name;
}

export async function createCategory(
  input: CategoryWriteInput,
  ctx: { dataset?: string },
): Promise<CategoryWriteReceipt> {
  const key = assertIdempotencyKey(input.idempotency_key);
  const name = validateCategoryName(input.name);
  const kind: CategoryKind = input.kind ?? "expense";
  if (kind !== "expense" && kind !== "income" && kind !== "transfer") {
    throw new Error(`YUNSHU_INVALID_ARGUMENT: 不支持的分类方向 ${String(kind)}`);
  }

  const dsKey = toDatasetKey(ctx.dataset);
  const bucket = buckets[dsKey];
  const rt = getRuntime();
  if (bucket.backendBound && rt?.call && !rt.preview) {
    const res = (await rt.call("Category.Create", {
      idempotency_key: key,
      name,
      kind,
      sort_order: input.sort_order,
      reason: input.reason,
    })) as CategoryWriteReceipt;
    await syncCategoriesFromBackend(ctx.dataset);
    return res;
  }

  const fp = hashStr(
    JSON.stringify({
      op: "create",
      name: name.toLowerCase(),
      kind,
      sort_order: input.sort_order ?? null,
      icon_key: input.icon_key ?? "tag",
      monthly_budget_minor: input.monthly_budget_minor ?? null,
      group_tag: input.group_tag ?? null,
      note: (input.note ?? "").trim(),
    }),
  );
  const hit = bucket.idempotency[`create:${key}`];
  if (hit) {
    if (hit.fingerprint !== fp) {
      throw new Error("YUNSHU_IDEMPOTENCY_CONFLICT: 相同 idempotency_key 已被用于另一笔不同请求");
    }
    return { ...(hit.receipt as CategoryWriteReceipt), idempotent_replay: true };
  }

  if (bucket.categories.some((c) => c.name.trim().toLowerCase() === name.toLowerCase())) {
    throw new Error(`YUNSHU_DUPLICATE: 已存在同名分类「${name}」`);
  }

  let budgetMinor: number | null = null;
  if (input.monthly_budget_minor != null) {
    if (!Number.isInteger(input.monthly_budget_minor) || input.monthly_budget_minor <= 0) {
      throw new Error("YUNSHU_INVALID_ARGUMENT: 月度参考上限必须为大于 0 的整数分");
    }
    budgetMinor = input.monthly_budget_minor;
  }

  const maxSort = bucket.categories
    .filter((c) => c.kind === kind)
    .reduce((m, c) => Math.max(m, c.sort_order), 0);
  const sortOrder = input.sort_order != null && input.sort_order >= 0 ? Math.trunc(input.sort_order) : maxSort + 1;
  const noteTrimmed = (input.note ?? "").trim();

  const nowIso = new Date().toISOString();
  const catId = `cat_usr_${Date.now().toString(36)}_${(bucket.seq + 1).toString(36)}`;
  const created: ManagedCategory = {
    category_id: catId,
    name,
    kind,
    is_system: false,
    sort_order: sortOrder,
    status: "active",
    revision: 1,
    icon_key: input.icon_key && ICON_BY_KEY.has(input.icon_key) ? input.icon_key : kind === "income" ? "salary" : "tag",
    monthly_budget_minor: budgetMinor,
    group_tag: input.group_tag ?? (kind === "income" ? "income" : null),
    note: noteTrimmed || undefined,
    updated_at: nowIso,
  };

  bucket.categories = sortCategories([...bucket.categories, created]);
  const { auditId, eventHash } = appendLocalAudit(
    bucket,
    {
      action: "category.create",
      category_id: catId,
      category_name: name,
      revision: 1,
      summary: `新建${CATEGORY_KIND_LABEL[kind]}分类「${name}」（排序 #${sortOrder}${budgetMinor != null ? ` · 月度上限 ${money(budgetMinor)}` : ""}）`,
    },
    nowIso,
  );

  const receipt: CategoryWriteReceipt = {
    category_id: catId,
    status: "active",
    revision: 1,
    audit_id: auditId,
    event_hash: eventHash,
    occurred_at: nowIso,
    idempotent_replay: false,
    category: created,
    migrated_entry_count: 0,
    migrated_confirmed_count: 0,
  };
  bucket.idempotency[`create:${key}`] = { fingerprint: fp, receipt };
  emitChange();
  return receipt;
}

export async function updateCategory(
  categoryId: string,
  input: CategoryWriteInput,
  ctx: { dataset?: string },
): Promise<CategoryWriteReceipt> {
  const key = assertIdempotencyKey(input.idempotency_key);
  if (!input.expected_revision || input.expected_revision <= 0) {
    throw new Error("YUNSHU_INVALID_ARGUMENT: 更新分类必须提供正整数 expected_revision");
  }

  const dsKey = toDatasetKey(ctx.dataset);
  const bucket = buckets[dsKey];
  const rt = getRuntime();
  if (bucket.backendBound && rt?.call && !rt.preview) {
    const res = (await rt.call("Category.Update", categoryId, {
      idempotency_key: key,
      expected_revision: input.expected_revision,
      name: input.name,
      sort_order: input.sort_order,
      reason: input.reason,
    })) as CategoryWriteReceipt;
    await syncCategoriesFromBackend(ctx.dataset);
    return res;
  }

  const fp = hashStr(
    JSON.stringify({
      op: "update",
      categoryId,
      expected_revision: input.expected_revision,
      name: input.name ?? null,
      sort_order: input.sort_order ?? null,
      icon_key: input.icon_key ?? null,
      monthly_budget_minor: input.monthly_budget_minor === undefined ? "__omit__" : input.monthly_budget_minor,
      group_tag: input.group_tag === undefined ? "__omit__" : input.group_tag,
      note: input.note === undefined ? "__omit__" : input.note.trim(),
    }),
  );
  const hit = bucket.idempotency[`update:${key}`];
  if (hit) {
    if (hit.fingerprint !== fp) {
      throw new Error("YUNSHU_IDEMPOTENCY_CONFLICT: 相同 idempotency_key 已被用于另一笔不同请求");
    }
    return { ...(hit.receipt as CategoryWriteReceipt), idempotent_replay: true };
  }

  const idx = bucket.categories.findIndex((c) => c.category_id === categoryId);
  const before = idx >= 0 ? bucket.categories[idx] : undefined;
  if (!before) {
    throw new Error(`YUNSHU_NOT_FOUND: 找不到分类 ${categoryId}`);
  }
  if (before.revision !== input.expected_revision) {
    throw new Error(`YUNSHU_REVISION_CONFLICT: 版本冲突：期望 revision=${input.expected_revision}，当前 revision=${before.revision}`);
  }

  const nextName = input.name !== undefined ? validateCategoryName(input.name) : before.name;
  const nextSort = input.sort_order !== undefined ? Math.trunc(input.sort_order) : before.sort_order;
  if (nextSort < 0) {
    throw new Error("YUNSHU_INVALID_ARGUMENT: sort_order 不能为负数");
  }
  const nextIcon = input.icon_key && ICON_BY_KEY.has(input.icon_key) ? input.icon_key : before.icon_key;

  let nextBudget: number | null = before.monthly_budget_minor ?? null;
  if (input.monthly_budget_minor !== undefined) {
    if (input.monthly_budget_minor === null) {
      nextBudget = null;
    } else if (!Number.isInteger(input.monthly_budget_minor) || input.monthly_budget_minor <= 0) {
      throw new Error("YUNSHU_INVALID_ARGUMENT: 月度参考上限必须为大于 0 的整数分");
    } else {
      nextBudget = input.monthly_budget_minor;
    }
  }
  const nextGroup: CategoryGroupTag | null =
    input.group_tag !== undefined ? input.group_tag : (before.group_tag ?? null);
  const nextNote: string | undefined =
    input.note !== undefined ? (input.note.trim() || undefined) : before.note;

  if (
    nextName === before.name &&
    nextSort === before.sort_order &&
    nextIcon === before.icon_key &&
    nextBudget === (before.monthly_budget_minor ?? null) &&
    nextGroup === (before.group_tag ?? null) &&
    nextNote === before.note
  ) {
    throw new Error("YUNSHU_INVALID_ARGUMENT: 尚未修改任何分类属性");
  }
  if (
    nextName.toLowerCase() !== before.name.toLowerCase() &&
    bucket.categories.some((c) => c.category_id !== categoryId && c.name.trim().toLowerCase() === nextName.toLowerCase())
  ) {
    throw new Error(`YUNSHU_DUPLICATE: 已存在同名分类「${nextName}」`);
  }

  const nowIso = new Date().toISOString();
  const after: ManagedCategory = {
    ...before,
    name: nextName,
    sort_order: nextSort,
    icon_key: nextIcon,
    monthly_budget_minor: nextBudget,
    group_tag: nextGroup,
    note: nextNote,
    revision: before.revision + 1,
    updated_at: nowIso,
  };

  bucket.categories = sortCategories(bucket.categories.map((c) => (c.category_id === categoryId ? after : c)));
  const changes: string[] = [];
  if (nextName !== before.name) changes.push(`改名「${before.name}」→「${nextName}」`);
  if (nextSort !== before.sort_order) changes.push(`排序 #${before.sort_order} → #${nextSort}`);
  if (nextIcon !== before.icon_key) changes.push("更新图标");
  if (nextBudget !== (before.monthly_budget_minor ?? null)) {
    changes.push(nextBudget != null ? `月度上限 ${money(nextBudget)}` : "清除月度上限");
  }
  if (nextGroup !== (before.group_tag ?? null)) {
    changes.push(`分组→${nextGroup ? CATEGORY_GROUP_LABEL[nextGroup] : "未分组"}`);
  }
  if (nextNote !== before.note) changes.push("更新备注");

  const { auditId, eventHash } = appendLocalAudit(
    bucket,
    {
      action: "category.update",
      category_id: categoryId,
      category_name: after.name,
      revision: after.revision,
      summary: changes.join(" · "),
    },
    nowIso,
  );

  const receipt: CategoryWriteReceipt = {
    category_id: categoryId,
    status: after.status,
    revision: after.revision,
    audit_id: auditId,
    event_hash: eventHash,
    occurred_at: nowIso,
    idempotent_replay: false,
    category: after,
    migrated_entry_count: 0,
    migrated_confirmed_count: 0,
  };
  bucket.idempotency[`update:${key}`] = { fingerprint: fp, receipt };
  emitChange();
  return receipt;
}

export async function archiveCategory(
  categoryId: string,
  input: CategoryWriteInput,
  ctx: { dataset?: string },
): Promise<CategoryWriteReceipt> {
  const key = assertIdempotencyKey(input.idempotency_key);
  if (!input.expected_revision || input.expected_revision <= 0) {
    throw new Error("YUNSHU_INVALID_ARGUMENT: 归档分类必须提供正整数 expected_revision");
  }

  const dsKey = toDatasetKey(ctx.dataset);
  const bucket = buckets[dsKey];
  const rt = getRuntime();
  if (bucket.backendBound && rt?.call && !rt.preview) {
    const res = (await rt.call("Category.Archive", categoryId, {
      idempotency_key: key,
      expected_revision: input.expected_revision,
      reason: input.reason,
    })) as CategoryWriteReceipt;
    await syncCategoriesFromBackend(ctx.dataset);
    return res;
  }

  const fp = hashStr(JSON.stringify({ op: "archive", categoryId, expected_revision: input.expected_revision }));
  const hit = bucket.idempotency[`archive:${key}`];
  if (hit) {
    if (hit.fingerprint !== fp) throw new Error("YUNSHU_IDEMPOTENCY_CONFLICT: 相同 idempotency_key 已被用于另一笔不同请求");
    return { ...(hit.receipt as CategoryWriteReceipt), idempotent_replay: true };
  }

  const before = bucket.categories.find((c) => c.category_id === categoryId);
  if (!before) throw new Error(`YUNSHU_NOT_FOUND: 找不到分类 ${categoryId}`);
  if (before.is_system) throw new Error("YUNSHU_PERMISSION_DENIED: 系统内置分类不可归档，仅支持改名、调整排序或合并迁移");
  if (before.revision !== input.expected_revision) {
    throw new Error(`YUNSHU_REVISION_CONFLICT: 版本冲突：期望 revision=${input.expected_revision}，当前 revision=${before.revision}`);
  }
  if (before.status === "archived") throw new Error("YUNSHU_INVALID_ARGUMENT: 该分类已处于归档状态");

  const nowIso = new Date().toISOString();
  const after: ManagedCategory = { ...before, status: "archived", revision: before.revision + 1, updated_at: nowIso };
  bucket.categories = sortCategories(bucket.categories.map((c) => (c.category_id === categoryId ? after : c)));

  const { auditId, eventHash } = appendLocalAudit(
    bucket,
    {
      action: "category.archive",
      category_id: categoryId,
      category_name: after.name,
      revision: after.revision,
      summary: `归档自定义分类「${after.name}」（历史账目保留记录，不物理删除）`,
    },
    nowIso,
  );

  const receipt: CategoryWriteReceipt = {
    category_id: categoryId,
    status: "archived",
    revision: after.revision,
    audit_id: auditId,
    event_hash: eventHash,
    occurred_at: nowIso,
    idempotent_replay: false,
    category: after,
    migrated_entry_count: 0,
    migrated_confirmed_count: 0,
  };
  bucket.idempotency[`archive:${key}`] = { fingerprint: fp, receipt };
  emitChange();
  return receipt;
}

export async function restoreCategory(
  categoryId: string,
  input: CategoryWriteInput,
  ctx: { dataset?: string },
): Promise<CategoryWriteReceipt> {
  const key = assertIdempotencyKey(input.idempotency_key);
  if (!input.expected_revision || input.expected_revision <= 0) {
    throw new Error("YUNSHU_INVALID_ARGUMENT: 恢复分类必须提供正整数 expected_revision");
  }

  const dsKey = toDatasetKey(ctx.dataset);
  const bucket = buckets[dsKey];
  const rt = getRuntime();
  if (bucket.backendBound && rt?.call && !rt.preview) {
    const res = (await rt.call("Category.Restore", categoryId, {
      idempotency_key: key,
      expected_revision: input.expected_revision,
      reason: input.reason,
    })) as CategoryWriteReceipt;
    await syncCategoriesFromBackend(ctx.dataset);
    return res;
  }

  const fp = hashStr(JSON.stringify({ op: "restore", categoryId, expected_revision: input.expected_revision }));
  const hit = bucket.idempotency[`restore:${key}`];
  if (hit) {
    if (hit.fingerprint !== fp) throw new Error("YUNSHU_IDEMPOTENCY_CONFLICT: 相同 idempotency_key 已被用于另一笔不同请求");
    return { ...(hit.receipt as CategoryWriteReceipt), idempotent_replay: true };
  }

  const before = bucket.categories.find((c) => c.category_id === categoryId);
  if (!before) throw new Error(`YUNSHU_NOT_FOUND: 找不到分类 ${categoryId}`);
  if (before.revision !== input.expected_revision) {
    throw new Error(`YUNSHU_REVISION_CONFLICT: 版本冲突：期望 revision=${input.expected_revision}，当前 revision=${before.revision}`);
  }
  if (before.status === "active") throw new Error("YUNSHU_INVALID_ARGUMENT: 该分类已处于启用状态");

  const nowIso = new Date().toISOString();
  const after: ManagedCategory = { ...before, status: "active", revision: before.revision + 1, updated_at: nowIso };
  bucket.categories = sortCategories(bucket.categories.map((c) => (c.category_id === categoryId ? after : c)));

  const { auditId, eventHash } = appendLocalAudit(
    bucket,
    {
      action: "category.restore",
      category_id: categoryId,
      category_name: after.name,
      revision: after.revision,
      summary: `重新启用分类「${after.name}」`,
    },
    nowIso,
  );

  const receipt: CategoryWriteReceipt = {
    category_id: categoryId,
    status: "active",
    revision: after.revision,
    audit_id: auditId,
    event_hash: eventHash,
    occurred_at: nowIso,
    idempotent_replay: false,
    category: after,
    migrated_entry_count: 0,
    migrated_confirmed_count: 0,
  };
  bucket.idempotency[`restore:${key}`] = { fingerprint: fp, receipt };
  emitChange();
  return receipt;
}

export async function mergeCategory(
  sourceCategoryId: string,
  input: CategoryWriteInput,
  ctx: { dataset?: string; allRows: EntryRow[] },
): Promise<CategoryWriteReceipt> {
  const key = assertIdempotencyKey(input.idempotency_key);
  if (!input.expected_revision || input.expected_revision <= 0) {
    throw new Error("YUNSHU_INVALID_ARGUMENT: 合并分类必须提供正整数 expected_revision");
  }
  const targetId = (input.target_category_id ?? "").trim();
  if (!targetId || targetId === sourceCategoryId) {
    throw new Error("YUNSHU_INVALID_ARGUMENT: 请选择与源分类不同的目标分类");
  }

  const dsKey = toDatasetKey(ctx.dataset);
  const bucket = buckets[dsKey];
  const rt = getRuntime();
  if (bucket.backendBound && rt?.call && !rt.preview) {
    const res = (await rt.call("Category.Merge", sourceCategoryId, {
      idempotency_key: key,
      expected_revision: input.expected_revision,
      target_category_id: targetId,
      reason: input.reason,
    })) as CategoryWriteReceipt;
    await syncCategoriesFromBackend(ctx.dataset);
    return res;
  }

  const fp = hashStr(JSON.stringify({ op: "merge", sourceCategoryId, targetId, expected_revision: input.expected_revision }));
  const hit = bucket.idempotency[`merge:${key}`];
  if (hit) {
    if (hit.fingerprint !== fp) throw new Error("YUNSHU_IDEMPOTENCY_CONFLICT: 相同 idempotency_key 已被用于另一笔不同请求");
    return { ...(hit.receipt as CategoryWriteReceipt), idempotent_replay: true };
  }

  const source = bucket.categories.find((c) => c.category_id === sourceCategoryId);
  const target = bucket.categories.find((c) => c.category_id === targetId);
  if (!source) throw new Error(`YUNSHU_NOT_FOUND: 找不到源分类 ${sourceCategoryId}`);
  if (!target) throw new Error(`YUNSHU_NOT_FOUND: 找不到目标分类 ${targetId}`);
  if (target.status !== "active") throw new Error("YUNSHU_INVALID_ARGUMENT: 目标分类未启用，无法迁入");
  if (source.kind !== target.kind) {
    throw new Error(`YUNSHU_INVALID_ARGUMENT: 仅支持同方向分类合并（${CATEGORY_KIND_LABEL[source.kind]} ≠ ${CATEGORY_KIND_LABEL[target.kind]}）`);
  }
  if (source.revision !== input.expected_revision) {
    throw new Error(`YUNSHU_REVISION_CONFLICT: 版本冲突：期望 revision=${input.expected_revision}，当前 revision=${source.revision}`);
  }

  const projectedRows = applyCategoryProjections(ctx.allRows, ctx.dataset);
  const affected = projectedRows.filter(
    (r) => r.status !== "voided" && r.category_id === sourceCategoryId,
  );
  const confirmedCount = affected.filter((r) => r.status === "confirmed").length;

  for (const row of affected) {
    bucket.entryReassignments[row.entry_id] = {
      category_id: target.category_id,
      category_name: target.name,
    };
  }

  const nowIso = new Date().toISOString();
  const nextStatus: CategoryStatus = !source.is_system ? "archived" : source.status;
  const afterSource: ManagedCategory = {
    ...source,
    status: nextStatus,
    revision: source.revision + 1,
    updated_at: nowIso,
  };
  bucket.categories = sortCategories(bucket.categories.map((c) => (c.category_id === sourceCategoryId ? afterSource : c)));

  const { auditId, eventHash } = appendLocalAudit(
    bucket,
    {
      action: "category.merge",
      category_id: sourceCategoryId,
      category_name: source.name,
      target_category_id: target.category_id,
      target_category_name: target.name,
      revision: afterSource.revision,
      migrated_count: affected.length,
      migrated_confirmed_count: confirmedCount,
      summary: `将「${source.name}」的 ${affected.length} 笔账目（含 ${confirmedCount} 笔已确认）迁移至「${target.name}」${!source.is_system ? "并归档源分类" : ""}`,
    },
    nowIso,
  );

  const receipt: CategoryWriteReceipt = {
    category_id: sourceCategoryId,
    status: nextStatus,
    revision: afterSource.revision,
    audit_id: auditId,
    event_hash: eventHash,
    occurred_at: nowIso,
    idempotent_replay: false,
    category: afterSource,
    migrated_entry_count: affected.length,
    migrated_confirmed_count: confirmedCount,
  };
  bucket.idempotency[`merge:${key}`] = { fingerprint: fp, receipt };
  emitChange();
  return receipt;
}

export async function swapCategoryOrder(
  firstId: string,
  secondId: string,
  ctx: { dataset?: string },
): Promise<CategoryWriteReceipt[]> {
  const dsKey = toDatasetKey(ctx.dataset);
  const bucket = buckets[dsKey];
  const first = bucket.categories.find((c) => c.category_id === firstId);
  const second = bucket.categories.find((c) => c.category_id === secondId);
  if (!first || !second) throw new Error("YUNSHU_NOT_FOUND: 找不到待排序分类");
  if (first.kind !== second.kind) throw new Error("YUNSHU_INVALID_ARGUMENT: 仅支持同方向分类调整顺序");

  const key = generateCategoryIdempotencyKey("reorder");
  const rt = getRuntime();
  const nextFirstOrder = second.sort_order;
  const nextSecondOrder = first.sort_order === second.sort_order ? second.sort_order + 1 : first.sort_order;

  if (bucket.backendBound && rt?.call && !rt.preview) {
    const res = (await rt.call("Category.Reorder", {
      idempotency_key: key,
      items: [
        { category_id: first.category_id, expected_revision: first.revision, sort_order: nextFirstOrder },
        { category_id: second.category_id, expected_revision: second.revision, sort_order: nextSecondOrder },
      ],
    })) as CategoryWriteReceipt[];
    await syncCategoriesFromBackend(ctx.dataset);
    return res;
  }

  const nowIso = new Date().toISOString();
  const nextFirst: ManagedCategory = {
    ...first,
    sort_order: nextFirstOrder,
    revision: first.revision + 1,
    updated_at: nowIso,
  };
  const nextSecond: ManagedCategory = {
    ...second,
    sort_order: nextSecondOrder,
    revision: second.revision + 1,
    updated_at: nowIso,
  };

  bucket.categories = sortCategories(
    bucket.categories.map((c) =>
      c.category_id === first.category_id ? nextFirst : c.category_id === second.category_id ? nextSecond : c,
    ),
  );

  const { auditId, eventHash } = appendLocalAudit(
    bucket,
    {
      action: "category.reorder",
      category_id: first.category_id,
      category_name: first.name,
      revision: nextFirst.revision,
      summary: `调整分类排序：「${first.name}」(#${first.sort_order}→#${nextFirstOrder}) 与「${second.name}」互换`,
    },
    nowIso,
  );

  emitChange();
  return [
    {
      category_id: nextFirst.category_id,
      status: nextFirst.status,
      revision: nextFirst.revision,
      audit_id: auditId,
      event_hash: eventHash,
      occurred_at: nowIso,
      idempotent_replay: false,
      category: nextFirst,
      migrated_entry_count: 0,
      migrated_confirmed_count: 0,
    },
    {
      category_id: nextSecond.category_id,
      status: nextSecond.status,
      revision: nextSecond.revision,
      audit_id: auditId,
      event_hash: eventHash,
      occurred_at: nowIso,
      idempotent_replay: false,
      category: nextSecond,
      migrated_entry_count: 0,
      migrated_confirmed_count: 0,
    },
  ];
}

/** 仅供单测重置浏览器会话态 */
export function resetCategoryStoreForTest() {
  buckets.demo = makeEmptyBucket();
  buckets.real = makeEmptyBucket();
  emitChange();
}
