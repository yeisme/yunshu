import type { LedgerCalendarDaySummary } from "@/components/yunshu/ledger/LedgerCalendarView";

export const planningMonth = "2026-12";

// Signed CNY cents: deposits are positive, purchases are negative.
const entries: readonly [day: number, merchant: string, category: string, minor: number][] = [
  [1, "地铁通勤", "交通", -600],
  [1, "街角面馆", "午餐", -2600],
  [2, "社区菜场", "买菜", -7340],
  [3, "楼下咖啡", "饮品", -1800],
  [5, "十二月房租", "住房", -380000],
  [5, "周末聚餐", "餐饮", -23680],
  [6, "家庭早茶", "餐饮", -18200],
  [6, "社区超市", "日用", -7850],
  [7, "公交卡充值", "交通", -5000],
  [8, "书店", "阅读", -5800],
  [10, "宽带月费", "通信", -8900],
  [11, "街角面馆", "午餐", -2400],
  [12, "同学小聚", "餐饮", -29600],
  [13, "周末烘焙", "买菜", -9200],
  [14, "地铁通勤", "交通", -600],
  [15, "十二月工资", "工资", 1620000],
  [15, "社区菜场", "买菜", -6380],
  [16, "水果摊", "买菜", -3240],
  [18, "水电缴费", "住房", -16823],
  [19, "家人晚餐", "餐饮", -31200],
  [20, "电影院", "休闲", -9600],
  [21, "午间简餐", "午餐", -3200],
  [23, "社区药房", "医疗", -4820],
  [24, "地铁通勤", "交通", -600],
  [25, "差旅报销", "报销", 38600],
  [26, "朋友聚餐", "餐饮", -26800],
  [27, "周末菜场", "买菜", -11860],
  [29, "社区超市", "日用", -5600],
  [31, "跨年晚餐", "餐饮", -21900],
];

export const planningDays = Array.from({ length: 31 }, (_, index) => {
  const date = planningMonth + "-" + String(index + 1).padStart(2, "0");
  const transactions = entries
    .filter(([day]) => day === index + 1)
    .map(([, merchant, category, minor]) => ({ merchant, category, minor }));
  const summary: LedgerCalendarDaySummary = {
    date,
    count: transactions.length,
    expense_minor: transactions.reduce((sum, row) => sum - Math.min(0, row.minor), 0),
    income_minor: transactions.reduce((sum, row) => sum + Math.max(0, row.minor), 0),
  };
  return { date, transactions, summary };
});
export const planningSummaries = planningDays.map((day) => day.summary);
