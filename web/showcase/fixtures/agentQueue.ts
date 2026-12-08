export interface PendingEntry {
  id: string;
  date: string;
  merchant: string;
  category: string;
  minor: number;
}
export const agentQueue: readonly PendingEntry[] = [
  { id: "p01", date: "12-01", merchant: "街角面馆", category: "工作午餐", minor: 2850 },
  { id: "p02", date: "12-01", merchant: "地铁出行", category: "通勤", minor: 600 },
  { id: "p03", date: "12-02", merchant: "盒马鲜生", category: "生鲜采买", minor: 12380 },
  { id: "p04", date: "12-02", merchant: "Apple Music", category: "订阅", minor: 1100 },
  { id: "p05", date: "12-03", merchant: "方所书店", category: "书籍", minor: 6800 },
];
