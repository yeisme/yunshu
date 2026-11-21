// 口径层契约类型：字段名逐字对齐 spec/domain-model.md、spec/aggregation.md、spec/ui-contract.md
// 与 design/plan-v10-goals.md §3/§8（snake_case）。后端接手时，接口返回这些形状，页面代码不用改。
// 屏幕类型与 web/ 里 Go 服务（mygo generate 产物）同构；LedgerEntry / Account / Category 按 domain-model 手写。

/** domain-model §2.1 账目。amount_minor 永远 ≥ 0，方向看 direction。 */
export interface LedgerEntry {
  entry_id: string;
  occurred_at: string;
  business_date: string;
  amount_minor: number;
  currency: string;
  /** expense|income|refund|transfer */
  direction: string;
  account_id: string;
  category_id: string | null;
  merchant_name: string | null;
  note: string | null;
  /** pending|confirmed|excluded */
  status: string;
  /** missing_evidence|amount_inferred|source_conflict|duplicate_candidate|invalid_mapping */
  pending_reason: string | null;
  confirmed_at: string | null;
  /** duplicate|not_personal|user_excluded|reversed */
  excluded_reason: string | null;
  dedupe_key: string;
  import_batch_id: string | null;
  lineage_id: string;
  external_ref: string | null;
  revision: number;
  source_refs: string[];
}

/** domain-model §3 账户。 */
export interface Account {
  account_id: string;
  name: string;
  /** bank|card|wallet|cash|service|investment|other */
  account_type: string;
  institution: string | null;
  currency: string;
  status: string;
  source_id: string | null;
}

/** domain-model §4 分类。 */
export interface Category {
  category_id: string;
  name: string;
  kind: string;
  is_system: boolean;
  sort_order: number;
  status: string;
}

export interface AchievedGoal {
  goal_id: string;
  name: string;
  amount_minor: number;
  achieved_at: string;
  converted_asset_id: string;
  note: string;
}

export interface AssetValuation {
  asset_id: string;
  name: string;
  /** cash|fixed_income|equity|mixed|locked|self_use */
  asset_class: string;
  liquidity: string;
  market_value_minor: number;
  cost_minor: number | null;
  valuation_source: string;
  valuation_at: string | null;
  stale_after_days: number | null;
  stale_days: number | null;
  /** observed|stale|unavailable|pending */
  valuation_status: string;
  goal_id: string | null;
  auto_inflow_minor: number | null;
}

export interface BalanceSheetScreen {
  meta: Meta;
  assumption_set_id: string;
  data_note: string;
  thresholds: Thresholds;
  assets: AssetValuation[];
  liabilities: Liability[];
  net_worth_series: NetWorthPoint[];
  net_worth_change: NetWorthChange;
  health: HealthPoint[];
}

/** Budget is "本月支出占可支配" for the gauge. Unavailable without an income basis (no guessing). */
export interface Budget {
  /** observed|unavailable */
  state: string;
  disposable_minor: number | null;
  spent_minor: number | null;
  ratio: number | null;
  basis: string;
  unavailable_cause: string;
}

/** CategoryShare is aggregation §7 in the ui-contract §4 shape. Uncategorized is a virtual row that is always kept. */
export interface CategoryShare {
  category_id: string;
  name: string;
  amount_minor: number;
  share: number | null;
  delta_minor: number | null;
  /** up|down|flat|unknown */
  direction: string;
  entry_count: number;
}

/** Comparison is aggregation §3 (previous_mtd_expense) in the ui-contract §2 shape. */
export interface Comparison {
  /** comparable|not_comparable|zero_base|unavailable */
  state: string;
  current_minor: number | null;
  previous_minor: number | null;
  delta_minor: number | null;
  ratio: number | null;
  truncated: boolean;
  /** e.g. 10-01 至 10-21 */
  previous_label: string;
  reason: string;
}

/** DailyPoint is aggregation §4: observed|no_record|future|unavailable. Amounts only for observed days. */
export interface DailyPoint {
  business_date: string;
  state: string;
  amount_minor: number | null;
  entry_count: number;
  cumulative_minor: number | null;
}

export interface DatasetInfo {
  key: string;
  label: string;
  description: string;
  entry_count: number;
}

export interface EntriesPage {
  meta: Meta;
  rows: EntryRow[];
}

/** EntryRow is one row of the ledger screen (ui-contract §3), also used for "recent entries". */
export interface EntryRow {
  entry_id: string;
  business_date: string;
  occurred_at: string;
  merchant_name: string | null;
  category_id: string | null;
  category_name: string;
  account_name: string;
  amount_minor: number;
  currency: string;
  direction: string;
  status: string;
  pending_reason: string | null;
  source_ref_count: number;
  revision: number;
}

export interface ExtraCost {
  label: string;
  amount_minor: number;
  /** estimate|quote|contract */
  basis: string;
}

export interface Feasibility {
  /** easy|adjust|unreal|insufficient_data */
  tier: string;
  label: string;
  reasons: string[];
  levers: Lever[];
  capacity_done: string | null;
  buy_date: string | null;
  avg_ratio: number | null;
  required_return_capacity: number | null;
  bucket: string;
}

export interface Goal {
  goal_id: string;
  name: string;
  short_name: string;
  /** one_time|financed|recurring */
  kind: string;
  /** housing|vehicle|travel|education|other */
  category: string;
  currency: string;
  priority_rank: number;
  target_date: string;
  funds_needed_by: string;
  lead_reason: string;
  /** fixed|soft|flexible */
  date_flexibility: string;
  max_delay_months: number;
  target_amount_minor: number | null;
  price_minor: number | null;
  down_ratio: number | null;
  extra_costs: ExtraCost[];
  loan_plan: LoanPlan[];
  pace: Pace;
  progress: GoalProgress;
  required_monthly: RequiredMonthly;
  projected_date: string | null;
  late_months: number | null;
  required_return: number | null;
  urgency: number | null;
  feasibility: Feasibility;
  post_purchase_health: HealthMetrics | null;
}

export interface GoalProgress {
  saved_minor: number;
  paid_minor: number;
  total_minor: number;
  need_minor: number;
  remain_minor: number;
  pct: number;
  auto_inflow_minor: number;
}

export interface GoalsScreen {
  meta: Meta;
  assumption_set_id: string;
  data_note: string;
  profile: Profile;
  goals: Goal[];
  achieved: AchievedGoal[];
}

export interface HealthMetrics {
  net_worth_minor: number;
  assets_minor: number;
  liabilities_minor: number;
  debt_service_minor: number;
  income_minor: number;
  outflow_minor: number;
  liquid_minor: number;
  short_term_minor: number;
  debt_ratio: Indicator;
  dti: Indicator;
  emergency_months: Indicator;
  liquidity_ratio: Indicator;
  worst: string;
}

export interface HealthPoint {
  /** now|after_car|after_house */
  key: string;
  label: string;
  d: string;
  metrics: HealthMetrics;
}

export interface Indicator {
  value: number | null;
  /** green|yellow|red */
  tier: string;
}

export interface Installment {
  what: string;
  original_minor: number;
  term_months: number;
  fee_rate_monthly: number;
}

export interface Lever {
  key: string;
  title: string;
  detail: string;
}

export interface Liability {
  liability_id: string;
  name: string;
  /** mortgage|auto_loan|credit_card|consumer_loan|bnpl|other */
  type: string;
  /** linked|manual|unlinked (unlinked balance is null, not 0) */
  link_status: string;
  balance_minor: number | null;
  billed_minor: number | null;
  unbilled_minor: number | null;
  unbilled_known: boolean;
  short_term_minor: number | null;
  annual_rate: number | null;
  apr: number | null;
  installment: Installment | null;
  due_on: string | null;
  note: string;
}

export interface LoanPlan {
  name: string;
  principal_minor: number;
  annual_rate: number;
  term_months: number;
  /** annuity|equal_principal */
  method: string;
  payment_minor: number;
  total_interest_minor: number;
  rate_source: string;
}

/** Meta is the envelope every aggregation carries (ui-contract §1, aggregation §15). */
export interface Meta {
  request_id: string;
  as_of: string;
  timezone: string;
  data_scope: string;
  /** complete|partial|empty|unavailable|not_comparable|future_only */
  coverage_state: string;
  formula_id: string;
  formula_version: string;
  source_refs: string[];
  warnings: string[];
}

/** MonthPoint is aggregation §6: observed|zero|missing_coverage|unavailable. */
export interface MonthPoint {
  month: string;
  state: string;
  total_minor: number | null;
  is_current: boolean;
}

/** MtdExpense is aggregation §2 (mtd_expense). TotalMinor is null when there is no source (empty). */
export interface MtdExpense {
  meta: Meta;
  period_label: string;
  month_start: string;
  period_end: string;
  total_minor: number | null;
  currency: string;
  entry_count: number;
}

export interface NetWorthChange {
  delta_minor: number;
  savings_minor: number;
  market_minor: number;
  depreciation_minor: number;
}

export interface NetWorthPoint {
  d: string;
  nw_minor: number;
  assets_minor: number;
  liabilities_minor: number;
  cash_minor: number;
  fixed_minor: number;
  equity_minor: number;
  locked_minor: number;
  self_use_minor: number;
  flags: string[];
}

export interface Pace {
  v_minor: number;
  /** observed|planned */
  source: string;
}

/** PendingItem and PendingQueue are aggregation §8. */
export interface PendingItem {
  entry_id: string;
  business_date: string;
  merchant_name: string | null;
  amount_minor: number;
  currency: string;
  pending_reason: string;
}

export interface PendingQueue {
  count: number;
  amount_minor: number;
  cleared: boolean;
  items: PendingItem[];
}

export interface Profile {
  income_minor: number;
  expense_minor: number;
  debt_service_minor: number;
  surplus_minor: number;
  income_basis: string;
  expense_basis: string;
}

export interface RequiredMonthly {
  n: number;
  pmt_minor: number;
  pmt_r2_minor: number;
}

/** SimulateResult is POST /plan/simulate (plan-v10 §8): pure, same input → same output, never persisted. */
export interface SimulateResult {
  goal_id: string;
  pace_minor: number;
  annual_rate: number;
  n: number;
  required_monthly_minor: number;
  projected_date: string | null;
  late_months: number | null;
  on_time: boolean;
  never: boolean;
  formula_id: string;
}

/** Source is domain-model §11 (source). */
export interface Source {
  source_id: string;
  name: string;
  /** csv|ofx|health_connect|probe|manual|other */
  source_type: string;
  last_success_at: string | null;
  coverage_start: string | null;
  coverage_end: string | null;
  /** active|stale|failed|never_succeeded */
  status: string;
}

/** SourceCoverage is aggregation §9. */
export interface SourceCoverage {
  /** complete|partial|empty|unknown */
  state: string;
  covered: number;
  required: number;
  sources: Source[];
}

export interface Threshold {
  green_below: number | null;
  red_from: number | null;
  green_from: number | null;
  red_below: number | null;
}

export interface Thresholds {
  debt_ratio: Threshold;
  dti: Threshold;
  emergency_months: Threshold;
  liquidity_ratio: Threshold;
}

/** TodayData is GET /ui/today (ui-contract §2), plus the series the today page charts. */
export interface TodayData {
  period_label: string;
  mtd: MtdExpense;
  comparison: Comparison;
  pending: PendingQueue;
  confirmed_count: number;
  daily: DailyPoint[];
  weekly: WeekPoint[];
  monthly_trend: MonthPoint[];
  categories: CategoryShare[];
  recent_entries: EntryRow[];
  source_coverage: SourceCoverage;
  budget: Budget;
}

export interface TodayScreen {
  meta: Meta;
  data: TodayData;
}

/** WeekPoint is aggregation §5. Weeks run Monday 00:00 to Monday 00:00, Asia/Shanghai. */
export interface WeekPoint {
  week_start: string;
  week_end: string;
  /** closed|open|future|no_record|unavailable */
  state: string;
  amount_minor: number | null;
  entry_count: number;
  month_overlap: boolean;
}

/** WorkspaceInfo：当前在看哪一份 mock 数据集（前端 mock 层自己维护，后端接手后由服务端返回）。 */
export interface WorkspaceInfo {
  dataset: string;
  datasets: DatasetInfo[];
  as_of: string;
  timezone: string;
  /** 数据从哪来，例如「前端 mock · src/lib/mock.ts」 */
  data_source: string;
}

/** design/visual-v10 引擎导出的规划快照（src/lib/mock-plan.json 的形状）。 */
export interface PlanFixture {
  as_of: string;
  assumption_set_id: string;
  data_note: string;
  profile: Profile;
  thresholds: Thresholds;
  goals: Goal[];
  achieved: AchievedGoal[];
  assets: AssetValuation[];
  liabilities: Liability[];
  net_worth_series: NetWorthPoint[];
  net_worth_change: NetWorthChange;
  health: HealthPoint[];
}
