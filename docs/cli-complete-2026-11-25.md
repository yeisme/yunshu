# Yunshu CLI 补全记录

日期：2026-11-25

本轮在 `cmd/yunshu` 增加了订阅、异常、摊销、投资、报告和审计六组命令。入口保留既有账目命令，新增读写均通过 `internal/app`。人类输出默认使用表格或摘要，`--json` 返回 Envelope，金额由元字符串精确转换为 int64 分。

## 真实终端输出

### subscription

```text
$ yunshu --db /tmp/cli.db subscription list
共 0 条
```

### anomaly

```text
$ yunshu --db /tmp/cli.db anomaly list
共 0 条
```

### amortization

```text
$ yunshu --db /tmp/cli.db amortization preview led_req_d137e68cdf4f --from 2026-01-01 --to 2026-03-31
预览 sha256:1458f6116bce056633cbe39db09eef089678756655674adb5358cf4e27d79f8c：3 个切片，总额 8850 分，rounding_remainder=0
  2026-01-01..2026-01-31 2950 分 remainder=0
  2026-02-01..2026-02-28 2950 分 remainder=0
  2026-03-01..2026-03-31 2950 分 remainder=0
```

### investment

```text
$ yunshu --db /tmp/cli.db investment positions
共 0 个持仓，stale=0
```

### report

```text
$ yunshu --db /tmp/cli.db report daily-check
# 云枢报告

- report_id: rpt_daily_check_20261125_req_4372dabc4c8b
- report: daily_check
- period: 2026-11-25
- status: empty
- currency: CNY
- confirmed_expense_minor: —
```

### audit

```text
$ yunshu --db /tmp/cli.db audit verify
AUDIT CHAIN OK (0 events)
```

## 验证

```text
$ cd cmd/yunshu && go build ./... && go test ./...
ok   yunshu/cmd/yunshu  2.635s

$ go test ./... -v 2>&1 | grep -cE '^--- PASS'
16
```

`report export` 支持 `markdown`、`csv` 和 `json`。报告 ID 携带报告类型和期间，新的 CLI 进程可以重新读取同一只读报告快照后导出。摊销预览在当前 CLI 进程内缓存预览哈希，应用草稿仍由 `internal/app.DraftApplyAmortization` 创建。
