# 分类页设计与打磨验收记录

日期：2026-11-25  
分支：`wt/polish`  
范围：仅 `web/src` 与本目录截图、验收记录，未改 `internal/app`。

## 本轮完成

- 图表分析页延续三层信息架构，补齐分类构成的增减归因视图、排行排序维度、月度趋势的堆叠金额 / 占比漂移 / 多类折线 / 月度矩阵四种视角，以及星期热力、频次×均价、稳定性与商户集中度分析。
- 多月趋势的覆盖月均标注与图表区分层展示，均值虚线使用统一参考色，缺口月份使用斜线纹理并明确“不补 0”。
- 分类管理页完成顶部体系健康摘要、快捷模板、方向与分组筛选、排序与预算列、审计轨迹筛选。
- 行尾操作统一为带中文文案的“分析 / 编辑 / 更多”，归档动作在菜单中使用“停用并归档…”并说明“新记账不再显示，历史账目完整保留”，系统分类显示不可归档原因。
- 管理页、图表页和归类规则页保留键盘可达、`aria-label`、`aria-live`、焦点环和审计写入语义。

## 真实浏览器核验

使用本地 Vite 服务 `http://127.0.0.1:4176/` 通过 CDP 生成截图。

1100×800 管理页核验结果：

```json
{"viewport":[1100,800],"scrollWidth":1100,"clientWidth":1100}
```

截图目录：`docs/shots-v60/`，共 14 张 PNG，包含 1280 浅色 / 深色、1100 窄屏、趋势四视图、管理页审计展开和归类规则页。

## 命令验收

```text
$ bun run typecheck && bun run build:web >/tmp/v76-final-build.log 2>&1 && echo BUILD_OK
$ tsc --noEmit
BUILD_OK

$ node tools/a11y-audit.mjs 2>&1 | tail -2
GUARDS: skipLink=PASS focusRing=PASS reducedMotion=PASS staticColors=0
ALL_8_ROUTES_PASS

$ node tools/layout-audit.mjs 2>&1 | tail -2
PASS | 转圈加载器数量          |  0 (= 0) | static=0
LAYOUT_AUDIT_PASS

$ test $(find docs/shots-v60 -maxdepth 1 -name '*.png' | wc -l) -ge 8 && echo SHOTS_8
SHOTS_8
```

## 截图索引

- `category-analytics-1280-light.png`
- `category-analytics-1280-dark.png`
- `category-trend-compare-1280-light.png`
- `category-trend-matrix-1280-light.png`
- `category-trend-compare-1100-light.png`
- `category-management-1280-light.png`
- `category-management-1100-light.png`
- `category-management-audit-1280-light.png`
- `category-management-audit-1100-light.png`
- `category-rules-1280-light.png`

本轮未发现未完成项。
