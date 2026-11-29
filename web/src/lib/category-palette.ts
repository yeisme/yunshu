export type CategoryToneIndex = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7;

export interface CategoryColorTokens {
  index: CategoryToneIndex;
  color: string;
  bg: string;
  isUncategorized: boolean;
}

const BY_ID_OR_ICON: Record<string, CategoryToneIndex> = {
  // 0: 居住 / 房屋 / 物业 / 能源 (Cobalt)
  cat_housing: 0,
  housing: 0,
  home: 0,
  keyround: 0,
  flame: 0,
  droplets: 0,
  // 1: 餐饮 / 咖啡 / 生鲜 (Teal)
  cat_food: 1,
  food: 1,
  coffee: 1,
  dining: 1,
  soup: 1,
  wine: 1,
  // 2: 购物 / 宠物 / 礼赠 (Amber)
  cat_shopping: 2,
  shopping: 2,
  cart: 2,
  clothing: 2,
  gift: 2,
  pet: 2,
  package: 2,
  // 3: 订阅 / 软件 / 云服务 / 数码 / 效率 (Indigo)
  cat_subscription: 3,
  cat_cloud: 3,
  cat_software: 3,
  subscription: 3,
  cloud: 3,
  software: 3,
  laptop: 3,
  phone: 3,
  code: 3,
  terminal: 3,
  database: 3,
  server: 3,
  tool: 3,
  // 4: 医疗 / 家庭 / 保险 / 人情 (Coral/Rose)
  cat_health: 4,
  cat_family: 4,
  health: 4,
  medical: 4,
  pill: 4,
  fitness: 4,
  family: 4,
  baby: 4,
  umbrella: 4,
  handheart: 4,
  sparkles: 4,
  // 5: 交通 / 出行 / 车辆 / 加油 (Sky)
  cat_transport: 5,
  transport: 5,
  vehicle: 5,
  fuel: 5,
  bus: 5,
  bike: 5,
  // 6: 教育 / 阅读 / 收入 / 金融 (Leaf Green)
  cat_education: 6,
  education: 6,
  book: 6,
  salary: 6,
  bonus: 6,
  business: 6,
  invest: 6,
  chartline: 6,
  bank: 6,
  savings: 6,
  wallet: 6,
  card: 6,
  // 7: 旅行 / 文娱 / 其他 (Violet)
  cat_travel: 7,
  cat_other: 7,
  travel: 7,
  film: 7,
  music: 7,
  audio: 7,
  game: 7,
  camera: 7,
  ticket: 7,
  palette: 7,
  nature: 7,
  other: 7,
};

function hashToneIndex(key: string): CategoryToneIndex {
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return ((h >>> 0) % 8) as CategoryToneIndex;
}

export function isUncategorizedCategory(categoryId: string | null | undefined, iconKey?: string | null): boolean {
  return categoryId === "uncategorized" || iconKey === "uncategorized";
}

/** Resolves a deterministic 0..7 palette index for built-in and custom categories. */
export function resolveCategoryColorIndex(categoryId: string | null | undefined, iconKey?: string | null): CategoryToneIndex {
  const iconNorm = (iconKey ?? "").trim().toLowerCase();
  if (iconNorm && iconNorm in BY_ID_OR_ICON) {
    return BY_ID_OR_ICON[iconNorm]!;
  }
  const idNorm = (categoryId ?? "").trim().toLowerCase();
  if (idNorm && idNorm in BY_ID_OR_ICON) {
    return BY_ID_OR_ICON[idNorm]!;
  }
  const seed = idNorm || iconNorm || "other";
  return hashToneIndex(seed);
}

/** Returns CSS variable tokens (--cat-N / --cat-N-bg or warning for uncategorized). */
export function resolveCategoryTokens(categoryId: string | null | undefined, iconKey?: string | null): CategoryColorTokens {
  if (isUncategorizedCategory(categoryId, iconKey)) {
    return {
      index: 2,
      color: "var(--state-warning)",
      bg: "var(--state-warning-bg)",
      isUncategorized: true,
    };
  }
  const idx = resolveCategoryColorIndex(categoryId, iconKey);
  const slot = idx + 1;
  return {
    index: idx,
    color: `var(--cat-${slot})`,
    bg: `var(--cat-${slot}-bg)`,
    isUncategorized: false,
  };
}
