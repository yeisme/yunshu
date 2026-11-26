// 同步冲突审阅的纯逻辑层：字段名 / 值的人话化、设备标注、逐字段三方视图，以及「接受现状」的本机持久化。
// 数据来自 Go 绑定 Sync.Conflicts（internal/syncclient.ConflictRecord，字段级 LWW 合并记录），这里只读不写账本。
import type { ConflictRecord, FieldConflict } from "@/mygo";
import { ACCOUNT_STATUS_LABEL, ACCOUNT_TYPE_LABEL } from "@/components/yunshu/account/account-service";
import { BILLING_PERIOD_LABEL, SUB_LIFECYCLE_LABEL } from "@/components/yunshu/subscription/subscription-service";
import { GOAL_STATUS_LABEL } from "@/components/yunshu/goal/goal-service";
import { CATEGORY_KIND_LABEL, getManagedCategoryById, SEED_SYSTEM_CATEGORIES } from "@/lib/categories";
import { money, PENDING_REASON } from "@/lib/format";
import { ENTRY_STATUS_LABEL } from "@/lib/search";
import { VENTURE_KIND_LABEL, VENTURE_STATUS_META } from "@/lib/ventures";
import { formatInstant } from "./conflict-store";

export { formatInstant };

export const ENTITY_TYPE_LABEL: Record<string, string> = {
  ledger_entry: "账目",
  subscription: "订阅",
  goal: "目标",
  account: "账户",
  venture: "事业",
  category: "分类",
};

export function entityTypeLabel(entityType: string): string {
  return ENTITY_TYPE_LABEL[entityType] ?? entityType;
}

const COMMON_FIELD_LABEL: Record<string, string> = {
  name: "名称",
  currency: "币种",
  status: "状态",
  note: "备注",
  notes: "备注",
  merchant_name: "商户",
  account_id: "账户",
  source_id: "来源",
  category_id: "分类",
  created_at: "创建时间",
  updated_at: "更新时间",
};

const FIELD_LABEL: Record<string, Record<string, string>> = {
  ledger_entry: {
    amount_minor: "金额",
    direction: "收支方向",
    occurred_at: "发生时间",
    pending_reason: "待确认原因",
    confirmed_at: "确认时间",
    excluded_reason: "不计入原因",
    voided_at: "作废时间",
    void_reason: "作废原因",
    external_ref: "外部单号",
    import_batch_id: "导入批次",
    lineage_id: "溯源链",
    source_refs: "来源凭据",
  },
  subscription: {
    plan_name: "套餐",
    price_minor: "价格",
    billing_period: "计费周期",
    next_renewal_at: "下次扣费",
    lifecycle_status: "订阅状态",
    account_id: "扣费账户",
  },
  goal: {
    target_amount_minor: "目标金额",
    target_date: "目标日期",
    funds_needed_by: "资金到位日",
    funds_needed_reason: "用钱原因",
    priority_rank: "优先级",
  },
  account: {
    account_type: "账户类型",
    institution: "机构",
    last4: "卡号尾号",
    opened_on: "开户日",
    closed_on: "销户日",
  },
  venture: {
    kind: "事业类型",
    started_on: "开始日",
    ended_on: "结束日",
    revenue_target_minor: "收入目标",
  },
  category: {
    kind: "分类类型",
    is_system: "系统分类",
    sort_order: "排序",
  },
};

/** 字段的人话名；没有登记的字段原样显示 snake_case 键名（等宽），不瞎猜。 */
export function fieldLabel(entityType: string, field: string): { text: string; known: boolean } {
  const label = FIELD_LABEL[entityType]?.[field] ?? COMMON_FIELD_LABEL[field];
  return label ? { text: label, known: true } : { text: field, known: false };
}

const DIRECTION_LABEL: Record<string, string> = { expense: "支出", income: "收入", refund: "退款", transfer: "转账" };
const LEDGER_STATUS_LABEL: Record<string, string> = { ...ENTRY_STATUS_LABEL, voided: "已作废" };
const CATEGORY_STATUS_LABEL: Record<string, string> = { active: "启用中", archived: "已归档" };
const VENTURE_STATUS_LABEL: Record<string, string> = Object.fromEntries(
  Object.entries(VENTURE_STATUS_META).map(([k, v]) => [k, v.label]),
);

/** 枚举值 → 中文（按实体类型 + 字段定位到各页已有的同一份标签表）。 */
const ENUM_LABEL: Record<string, Record<string, Record<string, string>>> = {
  ledger_entry: { status: LEDGER_STATUS_LABEL, direction: DIRECTION_LABEL, pending_reason: PENDING_REASON },
  subscription: { billing_period: BILLING_PERIOD_LABEL, lifecycle_status: SUB_LIFECYCLE_LABEL },
  goal: { status: GOAL_STATUS_LABEL },
  account: { account_type: ACCOUNT_TYPE_LABEL, status: ACCOUNT_STATUS_LABEL },
  venture: { kind: VENTURE_KIND_LABEL, status: VENTURE_STATUS_LABEL },
  category: { kind: CATEGORY_KIND_LABEL, status: CATEGORY_STATUS_LABEL },
};

/** 只当作标识符展示（等宽、可断行）的字段 */
const ID_FIELDS = new Set(["account_id", "source_id", "import_batch_id", "lineage_id", "external_ref", "entry_id", "goal_id", "subscription_id", "venture_id"]);

export interface FormattedValue {
  /** 展示文本 */
  text: string;
  /** null / 缺失 / 空字符串：这一侧没有值 */
  empty: boolean;
  /** 标识符或原始 JSON：等宽显示 */
  mono: boolean;
  /** 悬停可见的原始值（人话化之后仍可核对原值） */
  title?: string;
}

const ISO_DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function categoryName(id: string): string | null {
  return getManagedCategoryById(id)?.name ?? SEED_SYSTEM_CATEGORIES.find((c) => c.category_id === id)?.name ?? null;
}

export interface FormatContext {
  /** 金额字段的币种（取自该实体快照的 currency） */
  currency?: string;
  timeZone?: string;
}

/** 单个字段值的人话化：金额按分转元、时间转业务时区、枚举转中文、分类 ID 转分类名。 */
export function formatConflictValue(entityType: string, field: string, value: unknown, ctx: FormatContext = {}): FormattedValue {
  if (value === null || value === undefined) return { text: "空", empty: true, mono: false };
  if (typeof value === "string" && value.trim() === "") return { text: "空", empty: true, mono: false, title: '""' };

  if (typeof value === "boolean") return { text: value ? "是" : "否", empty: false, mono: false };

  if (typeof value === "number") {
    if (field.endsWith("_minor")) {
      if (!Number.isSafeInteger(value)) {
        return { text: "金额数据异常", empty: false, mono: true, title: `${value}（应为安全整数分）` };
      }
      return { text: money(value, ctx.currency || "CNY"), empty: false, mono: false, title: `${value}（分）` };
    }
    if (field === "priority_rank") return { text: `第 ${value} 顺位`, empty: false, mono: false };
    return { text: String(value), empty: false, mono: false };
  }

  if (typeof value === "string") {
    const enumMap = ENUM_LABEL[entityType]?.[field];
    if (enumMap) {
      const label = enumMap[value];
      return label ? { text: label, empty: false, mono: false, title: value } : { text: value, empty: false, mono: true };
    }
    if (field === "category_id") {
      if (value === "uncategorized") return { text: "未归类", empty: false, mono: false, title: value };
      const name = categoryName(value);
      return name ? { text: name, empty: false, mono: false, title: value } : { text: value, empty: false, mono: true };
    }
    if (ISO_DATETIME.test(value)) {
      const { full } = formatInstant(value, ctx.timeZone);
      return { text: full, empty: false, mono: false, title: value };
    }
    if (ISO_DATE.test(value)) return { text: value, empty: false, mono: false };
    if (ID_FIELDS.has(field)) return { text: value, empty: false, mono: true };
    return { text: value, empty: false, mono: false };
  }

  // 数组 / 对象：原样 JSON（等宽），保证任何字段都能看到真值
  let text: string;
  try {
    text = JSON.stringify(value);
  } catch {
    text = String(value);
  }
  return { text, empty: false, mono: true };
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/** 合并后的快照（= 账本里的现状）；缺失时退回远端 / 本地快照。 */
export function currentSnapshot(rec: ConflictRecord): Record<string, unknown> {
  return asRecord(rec.merged_snapshot) ?? asRecord(rec.remote_snapshot) ?? asRecord(rec.local_snapshot) ?? {};
}

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isSafeInteger(v) ? v : null);

/** 冲突记录对应的实体叫什么（账目用商户名、订阅用商户 + 套餐、其余用名称）。 */
export function entityTitle(rec: ConflictRecord): string {
  const s = currentSnapshot(rec);
  switch (rec.entity_type) {
    case "ledger_entry":
      return str(s.merchant_name) ?? str(s.note) ?? "未命名账目";
    case "subscription":
      return [str(s.merchant_name), str(s.plan_name)].filter(Boolean).join(" · ") || "未命名订阅";
    default:
      return str(s.name) ?? rec.entity_id;
  }
}

/** 标题下的一行现状摘要（全部取合并后的快照，即现在账本里的值）。 */
export function entitySubtitle(rec: ConflictRecord, timeZone?: string): string {
  const s = currentSnapshot(rec);
  const currency = str(s.currency) ?? "CNY";
  const parts: string[] = [];
  switch (rec.entity_type) {
    case "ledger_entry": {
      const amount = num(s.amount_minor);
      if (amount != null) parts.push(money(amount, currency));
      const occurred = str(s.occurred_at);
      const bd = str(s.business_date) ?? (occurred ? formatInstant(occurred, timeZone).full.slice(0, 10) : null);
      if (bd) parts.push(bd);
      break;
    }
    case "subscription": {
      const price = num(s.price_minor);
      const period = str(s.billing_period);
      parts.push(price != null ? money(price, currency) : "价格未知");
      if (period) parts.push(BILLING_PERIOD_LABEL[period] ?? period);
      break;
    }
    case "goal": {
      const target = num(s.target_amount_minor);
      if (target != null) parts.push(`目标 ${money(target, currency)}`);
      const date = str(s.target_date);
      if (date) parts.push(date);
      break;
    }
    case "account": {
      const t = str(s.account_type);
      if (t) parts.push(ACCOUNT_TYPE_LABEL[t] ?? t);
      const last4 = str(s.last4);
      if (last4) parts.push(`尾号 ${last4}`);
      break;
    }
    case "venture": {
      const k = str(s.kind);
      if (k) parts.push(VENTURE_KIND_LABEL[k as keyof typeof VENTURE_KIND_LABEL] ?? k);
      break;
    }
    case "category": {
      const k = str(s.kind);
      if (k) parts.push(CATEGORY_KIND_LABEL[k as keyof typeof CATEGORY_KIND_LABEL] ?? k);
      break;
    }
  }
  return parts.join(" · ");
}

// ---------------------------------------------------------------------------------------------
// 设备标注
// ---------------------------------------------------------------------------------------------

export interface DeviceDirectory {
  /** 本机设备 ID（Sync.Status.device_id）；读不到时为 null，此时不标「本机」 */
  selfId: string | null;
  selfName: string | null;
  /** 其他已知设备名（例如云端会话列表）；没有就只显示编号 */
  names?: Readonly<Record<string, string>>;
}

export interface DeviceLabel {
  id: string;
  /** 编号缩写：dev_72529d90…2029 → 7252…2029 */
  short: string;
  isSelf: boolean;
  name: string | null;
  /** 行内短标签：「本机」/ 设备名 /「设备 7252…2029」 */
  label: string;
  /** 补充说明：本机的设备名或完整编号 */
  detail: string;
}

export function shortDeviceId(id: string): string {
  const body = id.startsWith("dev_") ? id.slice(4) : id;
  return body.length > 10 ? `${body.slice(0, 4)}…${body.slice(-4)}` : body || "未知";
}

export function describeDevice(id: string, dir: DeviceDirectory): DeviceLabel {
  const short = shortDeviceId(id);
  const isSelf = Boolean(dir.selfId) && id === dir.selfId;
  const known = dir.names?.[id] ?? null;
  const name = isSelf ? (dir.selfName || known) : known;
  if (isSelf) return { id, short, isSelf, name, label: "本机", detail: name ? `${name} · ${short}` : short };
  return { id, short, isSelf, name, label: name ?? `设备 ${short}`, detail: name ? `${name} · ${short}` : id || "未知设备" };
}

// ---------------------------------------------------------------------------------------------
// 逐字段三方视图
// ---------------------------------------------------------------------------------------------

export type Side = "local" | "remote";

export interface FieldView {
  field: string;
  label: string;
  labelKnown: boolean;
  base: FormattedValue;
  local: FormattedValue;
  remote: FormattedValue;
  /** 胜出的一侧（其值已写入账本） */
  winner: Side;
}

export interface ConflictView {
  record: ConflictRecord;
  id: string;
  typeLabel: string;
  title: string;
  subtitle: string;
  createdFull: string;
  createdShort: string;
  local: DeviceLabel;
  remote: DeviceLabel;
  /** 表格列顺序：有「本机」时本机列总在前，跨卡片一致 */
  order: readonly [Side, Side];
  winner: Side;
  fields: FieldView[];
}

function winnerSideOf(rec: ConflictRecord, fields: readonly FieldConflict[]): Side {
  if (rec.winner_device_id && rec.winner_device_id === rec.local_device_id) return "local";
  if (rec.winner_device_id && rec.winner_device_id === rec.remote_device_id) return "remote";
  return fields[0]?.winner === "local" ? "local" : "remote";
}

export function buildConflictView(rec: ConflictRecord, dir: DeviceDirectory, timeZone = "Asia/Shanghai"): ConflictView {
  const snap = currentSnapshot(rec);
  const currency = str(snap.currency) ?? "CNY";
  const ctx: FormatContext = { currency, timeZone };
  const list = Array.isArray(rec.conflicting_fields) ? rec.conflicting_fields : [];
  const fields: FieldView[] = list.map((fc) => {
    const label = fieldLabel(rec.entity_type, fc.field);
    return {
      field: fc.field,
      label: label.text,
      labelKnown: label.known,
      base: formatConflictValue(rec.entity_type, fc.field, fc.base_value, ctx),
      local: formatConflictValue(rec.entity_type, fc.field, fc.local_value, ctx),
      remote: formatConflictValue(rec.entity_type, fc.field, fc.remote_value, ctx),
      winner: fc.winner === "local" ? "local" : "remote",
    };
  });
  const local = describeDevice(rec.local_device_id, dir);
  const remote = describeDevice(rec.remote_device_id, dir);
  const created = formatInstant(rec.created_at, timeZone);
  return {
    record: rec,
    id: rec.conflict_id,
    typeLabel: entityTypeLabel(rec.entity_type),
    title: entityTitle(rec),
    subtitle: entitySubtitle(rec, timeZone),
    createdFull: created.full,
    createdShort: created.short,
    local,
    remote,
    order: remote.isSelf && !local.isSelf ? ["remote", "local"] : ["local", "remote"],
    winner: winnerSideOf(rec, list),
    fields,
  };
}

/** 「哪台设备在哪个字段覆盖了谁」的一句话（规则名用 LWW 的中文：后写入者胜）。 */
export function overwriteSentence(view: ConflictView): string {
  const win = view.winner === "local" ? view.local : view.remote;
  const lose = view.winner === "local" ? view.remote : view.local;
  const names = view.fields.map((f) => `「${f.label}」`).join("");
  return `按「后写入者胜」保留了${win.label}的修改，${lose.label}改的${names || "字段"}被覆盖`;
}
