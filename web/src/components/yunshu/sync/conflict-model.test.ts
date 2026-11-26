import { describe, expect, test } from "bun:test";
import type { ConflictRecord, Status } from "@/mygo";
import { ACCOUNT_TYPE_LABEL } from "@/components/yunshu/account/account-service";
import { BILLING_PERIOD_LABEL } from "@/components/yunshu/subscription/subscription-service";
import fixture from "@/lib/sync-conflicts-preview.json";
import { buildConflictView, describeDevice, formatConflictValue, overwriteSentence, shortDeviceId, type DeviceDirectory } from "./conflict-model";
import { CONFLICT_ACK_LIMIT, CONFLICT_ACK_STORAGE_KEY, countUnread, createConflictAckStore, formatInstant, parseConflictAcks } from "./conflict-store";

// 夹具 = 真实 Go 两设备往返跑出的 Client.Conflicts() / Client.Status()（本机 MacBook Pro，对方 iPhone 15）
const records = fixture["Sync.Conflicts"] as unknown as ConflictRecord[];
const status = fixture["Sync.Status"] as unknown as Status;
const dir: DeviceDirectory = { selfId: status.device_id, selfName: status.device_name };
const byId = (id: string) => {
  const r = records.find((x) => x.conflict_id === id);
  if (!r) throw new Error(`fixture missing ${id}`);
  return r;
};

describe("formatInstant", () => {
  test("UTC 时间戳按业务时区显示，不截字符串", () => {
    expect(formatInstant("2026-11-26T01:22:00Z")).toEqual({ full: "2026-11-26 09:22", short: "11-26 09:22", time: "09:22" });
    expect(formatInstant("2026-11-26T08:30:00+08:00").full).toBe("2026-11-26 08:30");
    expect(formatInstant("not-a-date").full).toBe("not-a-date");
  });
});

describe("devices", () => {
  test("本机按 Sync.Status.device_id 判定，其余设备显示编号缩写", () => {
    const self = describeDevice(status.device_id, dir);
    expect(self.isSelf).toBe(true);
    expect(self.label).toBe("本机");
    expect(self.name).toBe("MacBook Pro");
    const other = describeDevice("dev_67c846ce865b09120904e46f8e2f7576", dir);
    expect(other.isSelf).toBe(false);
    expect(other.label).toBe("设备 67c8…7576");
    expect(describeDevice("dev_67c846ce865b09120904e46f8e2f7576", { ...dir, names: { dev_67c846ce865b09120904e46f8e2f7576: "iPhone 15" } }).label).toBe("iPhone 15");
    // 读不到本机标识时不冒充「本机」
    expect(describeDevice(status.device_id, { selfId: null, selfName: null }).isSelf).toBe(false);
    expect(shortDeviceId("dev_ab")).toBe("ab");
  });
});

describe("buildConflictView（真实 Go 冲突记录）", () => {
  test("账目：对方（解决方 local）胜出覆盖本机的金额与备注；本机列排在前", () => {
    const v = buildConflictView(byId("conf_req_4954753fccf3"), dir);
    expect(v.typeLabel).toBe("账目");
    expect(v.title).toBe("星巴克 国贸店");
    expect(v.subtitle).toBe("¥45.00 · 2026-11-26");
    expect(v.local.isSelf).toBe(false);
    expect(v.remote.isSelf).toBe(true);
    expect(v.order).toEqual(["remote", "local"]);
    expect(v.winner).toBe("local");
    expect(v.createdShort).toBe("11-26 08:42");
    const amount = v.fields.find((f) => f.field === "amount_minor");
    expect(amount?.label).toBe("金额");
    expect([amount?.base.text, amount?.local.text, amount?.remote.text]).toEqual(["¥38.00", "¥45.00", "¥42.00"]);
    expect(amount?.winner).toBe("local");
    expect(overwriteSentence(v)).toBe("按「后写入者胜」保留了设备 67c8…7576的修改，本机改的「金额」「备注」被覆盖");
  });

  test("账目分类：分类 ID 转分类名，本机（remote）胜出", () => {
    const v = buildConflictView(byId("conf_req_f2c01054b848"), dir);
    const cat = v.fields.find((f) => f.field === "category_id");
    expect([cat?.base.text, cat?.local.text, cat?.remote.text]).toEqual(["其他", "家庭", "交通"]);
    expect(cat?.winner).toBe("remote");
    expect(v.remote.isSelf).toBe(true);
    expect(overwriteSentence(v)).toBe("按「后写入者胜」保留了本机的修改，设备 67c8…7576改的「分类」「备注」被覆盖");
  });

  test("目标 / 订阅 / 账户：金额转元、日期原样、标题取合并后的现值", () => {
    const goal = buildConflictView(byId("conf_req_c77d37e4a303"), dir);
    expect(goal.title).toBe("应急金");
    expect(goal.order).toEqual(["local", "remote"]);
    expect(goal.winner).toBe("remote");
    const target = goal.fields.find((f) => f.field === "target_amount_minor");
    expect([target?.base.text, target?.local.text, target?.remote.text]).toEqual(["¥30,000.00", "¥36,000.00", "¥40,000.00"]);
    expect(goal.fields.find((f) => f.field === "target_date")?.remote.text).toBe("2027-09-30");

    const sub = buildConflictView(byId("conf_req_9fa196e062a8"), dir);
    expect(sub.title).toBe("Netflix · 高级");
    expect(sub.subtitle).toBe(`¥98.00 · ${BILLING_PERIOD_LABEL.monthly}`);
    expect(sub.fields.map((f) => f.label)).toEqual(["套餐", "价格"]);

    const acct = buildConflictView(byId("conf_req_5c2237bc8ea9"), dir);
    expect(acct.title).toBe("招商银行 工资卡");
    expect(acct.subtitle).toBe(`${ACCOUNT_TYPE_LABEL.bank} · 尾号 8821`);
    expect(acct.fields[0]?.winner).toBe("local");
  });
});

describe("formatConflictValue", () => {
  test("空值、布尔、枚举、未知 ID 与时间", () => {
    expect(formatConflictValue("ledger_entry", "note", null)).toEqual({ text: "空", empty: true, mono: false });
    expect(formatConflictValue("ledger_entry", "note", "").empty).toBe(true);
    expect(formatConflictValue("category", "is_system", true).text).toBe("是");
    expect(formatConflictValue("ledger_entry", "status", "voided").text).toBe("已作废");
    expect(formatConflictValue("ledger_entry", "status", "weird").mono).toBe(true);
    // 未知分类 ID 不能显示成「未归类」（会把冲突值标错），原样等宽显示
    expect(formatConflictValue("ledger_entry", "category_id", "cat_custom_x")).toEqual({ text: "cat_custom_x", empty: false, mono: true });
    expect(formatConflictValue("ledger_entry", "category_id", "uncategorized").text).toBe("未归类");
    expect(formatConflictValue("ledger_entry", "occurred_at", "2026-11-26T01:22:00Z").text).toBe("2026-11-26 09:22");
    expect(formatConflictValue("goal", "priority_rank", 2).text).toBe("第 2 顺位");
    expect(formatConflictValue("ledger_entry", "source_refs", ["a", "b"]).text).toBe('["a","b"]');
    expect(formatConflictValue("subscription", "price_minor", 9800, { currency: "USD" }).text).toBe("USD 98.00");
    expect(formatConflictValue("ledger_entry", "amount_minor", 12.5).text).toBe("金额数据异常");
    expect(formatConflictValue("ledger_entry", "amount_minor", Number.MAX_SAFE_INTEGER + 2).text).toBe("金额数据异常");
  });
});

function memoryStorage() {
  const m = new Map<string, string>();
  return {
    map: m,
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => {
      m.set(k, v);
    },
  };
}

describe("接受现状：本机持久化", () => {
  test("接受 → 写入存储；重新打开（新 store）仍在；标为未读可撤销", () => {
    const storage = memoryStorage();
    const a = createConflictAckStore(storage);
    expect(countUnread(records, a.getState().acks)).toBe(5);
    a.accept(["conf_req_4954753fccf3"], "2026-11-26T02:00:00Z");
    expect(countUnread(records, a.getState().acks)).toBe(4);
    expect(a.getState().persistent).toBe(true);
    expect(parseConflictAcks(storage.map.get(CONFLICT_ACK_STORAGE_KEY) ?? null)).toEqual({ conf_req_4954753fccf3: "2026-11-26T02:00:00Z" });

    const b = createConflictAckStore(storage); // 模拟刷新 / 重开应用
    expect(countUnread(records, b.getState().acks)).toBe(4);
    b.accept(records.map((r) => r.conflict_id), "2026-11-26T02:05:00Z");
    expect(countUnread(records, b.getState().acks)).toBe(0);
    // 已接受的保留最初的接受时间
    expect(b.getState().acks.conf_req_4954753fccf3).toBe("2026-11-26T02:00:00Z");
    b.unaccept("conf_req_4954753fccf3");
    expect(countUnread(records, createConflictAckStore(storage).getState().acks)).toBe(1);
  });

  test("通知订阅者；其他窗口写入后 reload 读到新值", () => {
    const storage = memoryStorage();
    const a = createConflictAckStore(storage);
    let calls = 0;
    const off = a.subscribe(() => calls++);
    a.accept(["x"], "2026-11-26T00:00:00Z");
    a.accept(["x"], "2026-11-26T00:01:00Z"); // 重复接受不写、不通知
    expect(calls).toBe(1);
    storage.setItem(CONFLICT_ACK_STORAGE_KEY, JSON.stringify({ v: 1, accepted: { x: "t1", y: "t2" } }));
    a.reload();
    expect(Object.keys(a.getState().acks).sort()).toEqual(["x", "y"]);
    off();
  });

  test("存储损坏 / 不可写 / 不存在都不抛错", () => {
    expect(parseConflictAcks("{not json")).toEqual({});
    expect(parseConflictAcks(JSON.stringify({ accepted: { a: 1, b: "ok" } }))).toEqual({ b: "ok" });
    const throwing = {
      getItem: () => null,
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    };
    const s = createConflictAckStore(throwing);
    s.accept(["a"], "t");
    expect(s.getState().persistent).toBe(false);
    expect(s.getState().acks.a).toBe("t");
    const none = createConflictAckStore(null);
    none.accept(["a"], "t");
    expect(none.getState()).toEqual({ acks: { a: "t" }, persistent: false });
  });

  test("超过上限按接受时间保留最新的", () => {
    const s = createConflictAckStore(memoryStorage());
    const old = Array.from({ length: CONFLICT_ACK_LIMIT }, (_, i) => `old${i}`);
    s.accept(old, "2026-11-01T00:00:00Z");
    const fresh = ["n1", "n2", "n3", "n4", "n5"];
    s.accept(fresh, "2026-11-26T00:00:00Z");
    const acks = s.getState().acks;
    expect(Object.keys(acks).length).toBe(CONFLICT_ACK_LIMIT);
    expect(fresh.every((id) => acks[id] === "2026-11-26T00:00:00Z")).toBe(true);
  });
});
