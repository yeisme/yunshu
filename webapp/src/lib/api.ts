// 页面唯一的数据入口。方法名与返回形状 = web/ 里 Go 绑定服务（mygo generate 产物）= spec/ui-contract.md，
// 现在由 aggregation.ts / planner.ts 在浏览器里对 mock.ts 计算；后端就绪后把这里的实现换成
// fetch("/ui/today") 之类即可，页面与组件一行不用改。
// 每次返回都 structuredClone 一份，模拟「过了一次网络」：页面改了返回值也不会污染 mock。
import * as agg from "./aggregation";
import { DATASETS, type Dataset } from "./mock";
import * as planner from "./planner";
import type { WorkspaceInfo } from "./contract";

export type * from "./contract";

let current: Dataset["key"] = "real";
const active = () => DATASETS[current];
const call = async <T>(fn: () => T): Promise<T> => structuredClone(fn());

export const Ledger = {
  /** GET /ui/today：今日页一次拿全 */
  today: () => call(() => agg.today(active())),
  monthSpend: () => call(() => agg.mtd(active())),
  compare: () => call(() => agg.compare(active())),
  dailyExpense: () => call(() => agg.daily(active())),
  weeklyExpense: () => call(() => agg.weekly(active())),
  monthlyTrend: () => call(() => agg.monthly(active())),
  categoryBreakdown: () => call(() => agg.categories(active())),
  pendingQueue: () => call(() => agg.pending(active())),
  /** 账目行，新的在前；status: all|pending|confirmed|excluded；from/to 业务日（含）；limit ≤ 0 不限 */
  entries: (from: string, to: string, status: string, limit: number) => call(() => agg.entries(active(), from, to, status, limit)),
} as const;

export const Planner = {
  goals: () => call(() => planner.goals()),
  /** POST /plan/simulate：纯计算，不落库 */
  simulate: (goalId: string, paceMinor: number, annualRate: number) => call(() => planner.simulate(goalId, paceMinor, annualRate)),
} as const;

export const BalanceSheet = {
  snapshot: () => call(() => planner.balanceSheet()),
} as const;

function info(): WorkspaceInfo {
  const d = active();
  const datasets = Object.values(DATASETS)
    .map((x) => ({ key: x.key, label: x.label, description: x.description, entry_count: x.entries.length }))
    .sort((a, b) => (a.key < b.key ? 1 : -1));
  return { dataset: d.key, datasets, as_of: d.as_of, timezone: "Asia/Shanghai", data_source: "前端 mock · src/lib/mock.ts" };
}

export const Workspace = {
  info: () => call(info),
  /** 在「真实快照」与「演示数据」之间切换 */
  setDataset: (key: string) =>
    call(() => {
      if (key !== "real" && key !== "demo") throw new Error(`unknown dataset "${key}"`);
      current = key;
      return info();
    }),
} as const;
