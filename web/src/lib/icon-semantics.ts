import type { LucideIcon } from "lucide-react";
import type { SimpleIcon } from "simple-icons";
import { ICONS } from "@/lib/icons";
import { BRANDS, BRAND_LIST, recognizeBrand, type Brand, type BrandMatch, type BrandKey } from "@/lib/brands";

export type IconStatus = "complete" | "empty" | "partial" | "error";
export type IconCategory = "housing" | "food" | "transport" | "subscription" | "cloud" | "software" | "shopping" | "health" | "family" | "travel" | "education" | "other" | "uncategorized";
export type IconSource = "csv" | "bank" | "wallet" | "manual" | "import" | "unknown";
export type IconAction = "search" | "refresh" | "csv_import" | "csv_export" | "classify" | "confirm" | "retry" | "close" | "more" | "add" | "undo";

type BrandSemantic = `brand.${BrandKey}`;
type StatusSemantic = `status.${IconStatus}`;
type CategorySemantic = `cat.${IconCategory}`;
type SourceSemantic = `source.${IconSource}`;
type ActionSemantic = `action.${IconAction}`;
export type IconSemantic = BrandSemantic | "brand.unknown" | StatusSemantic | CategorySemantic | SourceSemantic | ActionSemantic;

export type IconTier = "glyph" | "initial" | "category" | "status" | "source" | "action";

export interface IconSemanticContext {
  merchant?: string | null;
  categoryId?: string | null;
  match?: BrandMatch;
}

export interface IconResolutionBase { semantic: IconSemantic; tier: IconTier; label: string; title: string; }
export interface BrandGlyphResolution extends IconResolutionBase { kind: "brand-glyph"; tier: "glyph"; icon: SimpleIcon; brand: Brand; color: string; }
export interface BrandInitialResolution extends IconResolutionBase { kind: "brand-initial"; tier: "initial"; brand: Brand; initial: string; color: string; }
export interface LucideResolution extends IconResolutionBase { kind: "lucide"; tier: "category" | "status" | "source" | "action"; icon: LucideIcon; }
export type IconResolution = BrandGlyphResolution | BrandInitialResolution | LucideResolution;

const CATEGORY_BY_ID: Record<string, IconCategory> = {
  cat_housing: "housing", cat_food: "food", cat_transport: "transport", cat_subscription: "subscription", cat_cloud: "cloud", cat_software: "software", cat_shopping: "shopping", cat_health: "health", cat_family: "family", cat_travel: "travel", cat_education: "education", cat_other: "other",
};
const CATEGORY_LABELS: Record<IconCategory, string> = {
  housing: "居住", food: "餐饮", transport: "交通", subscription: "订阅", cloud: "云服务", software: "软件", shopping: "购物", health: "医疗健康", family: "家庭", travel: "旅行", education: "教育", other: "其他", uncategorized: "未分类",
};
const STATUS_LABELS: Record<IconStatus, { label: string; title: string }> = {
  complete: { label: "数据完整", title: "状态：数据完整" }, empty: { label: "暂无记录", title: "状态：暂无记录" }, partial: { label: "部分数据", title: "状态：部分数据，统计范围存在缺口" }, error: { label: "读取失败", title: "状态：读取失败，可重试" },
};
const SOURCE_ICONS: Record<IconSource, LucideIcon> = { csv: ICONS.data.source, bank: ICONS.asset.liability, wallet: ICONS.asset.cash, manual: ICONS.action.add, import: ICONS.action.import, unknown: ICONS.data.source };
const SOURCE_LABELS: Record<IconSource, string> = { csv: "CSV 文件", bank: "银行账户", wallet: "钱包", manual: "手动记录", import: "导入批次", unknown: "未知来源" };
const ACTION_ICONS: Record<IconAction, LucideIcon> = { search: ICONS.action.search, refresh: ICONS.action.refresh, csv_import: ICONS.action.import, csv_export: ICONS.action.export, classify: ICONS.action.classify, confirm: ICONS.status.confirmed, retry: ICONS.action.refresh, close: ICONS.action.close, more: ICONS.action.more, add: ICONS.action.add, undo: ICONS.action.undo };
const ACTION_LABELS: Record<IconAction, string> = { search: "搜索", refresh: "刷新", csv_import: "导入 CSV", csv_export: "导出 CSV", classify: "归类", confirm: "确认", retry: "重试", close: "关闭", more: "更多", add: "新增", undo: "撤销" };
const CATEGORY_ICONS: Record<IconCategory, LucideIcon> = { housing: ICONS.category.housing, food: ICONS.category.food, transport: ICONS.category.transport, subscription: ICONS.category.subscription, cloud: ICONS.category.cloud, software: ICONS.category.software, shopping: ICONS.category.shopping, health: ICONS.category.health, family: ICONS.category.family, travel: ICONS.category.travel, education: ICONS.category.education, other: ICONS.category.other, uncategorized: ICONS.category.uncategorized };
const STATUS_ICONS: Record<IconStatus, LucideIcon> = { complete: ICONS.status.confirmed, empty: ICONS.status.noRecord, partial: ICONS.status.pending, error: ICONS.status.failed };

export interface IconSemanticRegistry { brands: Readonly<Record<string, Brand>>; categories: Readonly<Record<IconCategory, LucideIcon>>; statuses: Readonly<Record<IconStatus, LucideIcon>>; sources: Readonly<Record<IconSource, LucideIcon>>; actions: Readonly<Record<IconAction, LucideIcon>>; }
export const ICON_SEMANTICS: IconSemanticRegistry = { brands: Object.fromEntries(BRAND_LIST.map((brand) => [brand.key, brand])), categories: CATEGORY_ICONS, statuses: STATUS_ICONS, sources: SOURCE_ICONS, actions: ACTION_ICONS };

function categoryFromContext(categoryId: string | null | undefined): IconCategory {
  if (!categoryId) return "uncategorized";
  if (categoryId.startsWith("cat.")) { const category = categoryId.slice(4) as IconCategory; if (category in CATEGORY_ICONS) return category; }
  return CATEGORY_BY_ID[categoryId] ?? "uncategorized";
}
function brandForSemantic(semantic: IconSemantic, context: IconSemanticContext): BrandMatch {
  if (semantic === "brand.unknown") return context.match ?? recognizeBrand(context.merchant);
  if (!semantic.startsWith("brand.")) return { brand: null, via: "none" };
  const key = semantic.slice(6) as BrandKey;
  const brand = BRANDS[key];
  return brand ? { brand: { key, ...brand }, via: "exact", matched: brand.name } : { brand: null, via: "none" };
}
function brandTitle(brand: Brand, context: IconSemanticContext): string { return brand.name + (context.merchant ? "：" + context.merchant : ""); }
function resolveBrand(semantic: IconSemantic, context: IconSemanticContext): IconResolution {
  const brand = brandForSemantic(semantic, context).brand;
  const category = categoryFromContext(context.categoryId);
  if (brand?.icon) return { kind: "brand-glyph", semantic, tier: "glyph", icon: brand.icon, brand, color: "#" + brand.hex, label: brand.name, title: brandTitle(brand, context) };
  if (brand) return { kind: "brand-initial", semantic, tier: "initial", brand, initial: brand.initial, color: "#" + brand.hex, label: brand.name, title: brandTitle(brand, context) + "（品牌图形未收录）" };
  return { kind: "lucide", semantic, tier: "category", icon: CATEGORY_ICONS[category], label: context.merchant ? "未知商户，" + CATEGORY_LABELS[category] : CATEGORY_LABELS[category], title: context.merchant ? "未知商户：" + context.merchant + "，分类：" + CATEGORY_LABELS[category] : "分类：" + CATEGORY_LABELS[category] };
}

export function resolveIcon(semantic: IconSemantic, context: IconSemanticContext = {}): IconResolution {
  if (semantic.startsWith("brand.")) return resolveBrand(semantic, context);
  if (semantic.startsWith("status.")) { const status = semantic.slice(7) as IconStatus; const copy = STATUS_LABELS[status]; return { kind: "lucide", semantic, tier: "status", icon: STATUS_ICONS[status], label: copy.label, title: copy.title }; }
  if (semantic.startsWith("cat.")) { const category = semantic.slice(4) as IconCategory; const safeCategory = category in CATEGORY_ICONS ? category : "uncategorized"; return { kind: "lucide", semantic, tier: "category", icon: CATEGORY_ICONS[safeCategory], label: CATEGORY_LABELS[safeCategory], title: "分类：" + CATEGORY_LABELS[safeCategory] }; }
  if (semantic.startsWith("source.")) { const source = semantic.slice(7) as IconSource; const safeSource = source in SOURCE_ICONS ? source : "unknown"; return { kind: "lucide", semantic, tier: "source", icon: SOURCE_ICONS[safeSource], label: SOURCE_LABELS[safeSource], title: "来源：" + SOURCE_LABELS[safeSource] }; }
  const action = semantic.slice(7) as IconAction; const safeAction = action in ACTION_ICONS ? action : "more"; return { kind: "lucide", semantic, tier: "action", icon: ACTION_ICONS[safeAction], label: ACTION_LABELS[safeAction], title: ACTION_LABELS[safeAction] };
}
export function semanticForCategory(categoryId: string | null | undefined): CategorySemantic { return "cat." + categoryFromContext(categoryId) as CategorySemantic; }
export function semanticForMerchant(merchant: string | null | undefined): IconSemantic { const match = recognizeBrand(merchant); return match.brand ? "brand." + match.brand.key as BrandSemantic : "brand.unknown"; }
export const BRAND_SEMANTIC_KEYS = BRAND_LIST.map((brand) => "brand." + brand.key as BrandSemantic);

/** Static acceptance vectors kept beside the registry so both surfaces can be checked together. */
export const ICON_SEMANTIC_TEST_CASES = [
  { name: "baidu glyph", semantic: "brand.baidu", context: { merchant: "百度网盘会员", categoryId: "cat_subscription" }, tier: "glyph" },
  { name: "tencent cloud initial", semantic: "brand.tencent-cloud", context: { merchant: "腾讯云", categoryId: "cat_cloud" }, tier: "initial" },
  { name: "unknown merchant category", semantic: "brand.unknown", context: { merchant: "未登记商户", categoryId: "cat_food" }, tier: "category" },
] as const;

export function assertIconSemanticRegistry(): void {
  for (const testCase of ICON_SEMANTIC_TEST_CASES) {
    const result = resolveIcon(testCase.semantic, testCase.context);
    if (result.tier !== testCase.tier) throw new Error(testCase.name + ": expected " + testCase.tier + ", got " + result.tier);
  }
  const statuses = (["complete", "partial", "error"] as const).map((status) => resolveIcon(("status." + status) as StatusSemantic));
  if (new Set(statuses.map((status) => status.label)).size !== statuses.length) throw new Error("status labels must remain distinct");
  if (new Set(statuses.map((status) => status.kind === "lucide" ? status.icon : status.kind)).size !== statuses.length) throw new Error("status icons must remain distinct");
}
