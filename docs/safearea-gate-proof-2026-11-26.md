# iOS 安全区门禁反向证明（2026-11-26）

## 结论

`web/tools/mobile-audit.mjs` 的安全区门禁不是永远通过的假门禁。三种独立的真实坏法都在临时副本上完成构建并运行完整移动端审计，三次都以 `MOBILE_AUDIT_FAIL (安全区)` 退出。坏法没有进入提交，三个源文件已经还原，恢复后的移动端、无障碍和布局审计全部通过。

本次证明覆盖了安全区变量的三个关键依赖。`viewport-fit=cover` 让 iOS 暴露 `env(safe-area-inset-*)`，顶栏的顶部内边距避开状态栏，底部标签栏的 `padding-bottom` 避开 Home 指示条。

## 反向坏例

每个坏例都先复制原文件到 `/tmp`，再只改一个安全区相关点，执行 `bun run build:web` 和 `node tools/mobile-audit.mjs`，最后从备份还原。命令返回值为 1 是预期结果，证明门禁确实阻断了坏版本。

| 编号 | 临时坏法 | 审计实际结果 |
| --- | --- | --- |
| R1 | 在 `web/index.html` 移除 `viewport-fit=cover`，保留其他 viewport 参数 | `FAIL | 安全区 | 失败: viewport`；`MOBILE_AUDIT_FAIL (安全区)` |
| R2 | 在 `web/src/style.css` 的窄屏 `.mobile-tabbar` 中移除 `padding-bottom: env(safe-area-inset-bottom, 0px)` | `FAIL | 安全区 | 失败: 竖屏 today,竖屏 ledger`；`MOBILE_AUDIT_FAIL (安全区)` |
| R3 | 在 `web/src/App.tsx` 顶栏移除 `pt-[env(safe-area-inset-top)]` | `FAIL | 安全区 | 失败: 竖屏 today,竖屏 ledger`；`MOBILE_AUDIT_FAIL (安全区)` |

R1 直接命中 viewport 检查。R2 和 R3 在真实的 iPhone 15 安全区模拟值上检查可见控件位置，分别暴露 Home 条和状态栏碰撞。审计没有靠字符串计数判定样式存在，而是读取 `env()` 的 computed value，并检查控件在滚动到顶和滚动到底时的几何位置。

三次反向运行的退出码和最后两行原文如下。

```text
R1_EXIT=1
FAIL | 安全区        | 失败: viewport
MOBILE_AUDIT_FAIL (安全区)
R2_EXIT=1
FAIL | 安全区        | 失败: 竖屏 today,竖屏 ledger
MOBILE_AUDIT_FAIL (安全区)
R3_EXIT=1
FAIL | 安全区        | 失败: 竖屏 today,竖屏 ledger
MOBILE_AUDIT_FAIL (安全区)
```

## 盲区与判据决定

本次反向证明仍运行在 Chrome CDP 的 iPhone 15 安全区模拟上，没有覆盖真机 Safari 或 WKWebView 的动态工具栏、软键盘顶起视口和其他机型的异形刘海。它证明了门禁能阻断三类核心回归，不替代真机验收。

判据没有修订。三种坏法均已按预期失败，现有 viewport、`env()` computed value 和控件几何判定不需要放宽或收紧。本次提交只增加证明和定时监控要求，未提交故意改坏的源码。

## 还原证据

三个探针均使用备份文件还原，没有提交故意改坏的版本。还原后的检查输出如下。

```text
RESTORED_SOURCE_MATCH
```

该检查由 `git diff --exit-code -- web/index.html web/src/App.tsx web/src/style.css`、viewport 元标签、标签栏 `padding` 和顶栏安全区 class 的逐项核对组成。反向验证期间没有留下这些路径的差异。

## 恢复后验收

```text
$ node tools/mobile-audit.mjs 2>&1 | tail -1
MOBILE_AUDIT_PASS (13 views, overflow 0, out-of-bounds 0, squeezed 0)

$ bun run build:web >/tmp/v88.log 2>&1 && node tools/mobile-audit.mjs 2>&1 | tail -1 | grep -q MOBILE_AUDIT_PASS && echo RESTORED_PASS
RESTORED_PASS

$ node tools/a11y-audit.mjs 2>&1 | tail -1
ALL_8_ROUTES_PASS

$ node tools/layout-audit.mjs 2>&1 | tail -1
LAYOUT_AUDIT_PASS
```

移动端审计的安全区分项包含 viewport-fit、`env(safe-area-inset-*)` 探针、竖屏两页、五个竖屏浮层、横屏两页和桌面 inset=0 留白守卫。完整输出要求最后一行保留 `MOBILE_AUDIT_PASS`，不能只看构建成功。

## 定时监控要求

### 触发和频率

- 每次前端合并进入主干后运行一次完整监控。
- 每夜至少运行一次完整监控，即使当天没有前端提交。
- 修改 `web/tools/mobile-audit.mjs`、`web/index.html` 或任何安全区样式后，追加一次反向坏例回归。反向回归在临时副本中进行，禁止把坏法写入提交。

### 每次监控的硬门槛

```bash
export PATH=/opt/homebrew/bin:$HOME/.bun/bin:$PATH
cd web
bun run build:web >/tmp/yunshu-build.log 2>&1
node tools/mobile-audit.mjs 2>&1 | tee /tmp/yunshu-mobile-audit.log
node tools/a11y-audit.mjs 2>&1 | tee /tmp/yunshu-a11y-audit.log
node tools/layout-audit.mjs 2>&1 | tee /tmp/yunshu-layout-audit.log
```

监控必须同时满足以下条件，否则整次运行失败并告警。

- 构建返回 0。
- 移动端输出最后一行匹配 `MOBILE_AUDIT_PASS`。
- 无障碍输出最后一行匹配 `ALL_8_ROUTES_PASS`。
- 布局输出最后一行匹配 `LAYOUT_AUDIT_PASS`。
- 日志保存构建、移动端安全区明细、无障碍和布局四份原始输出，并记录提交 SHA 和运行时间。

### 反向回归的固定三项

安全区判据或相关样式改变时，监控任务在 disposable checkout 中重复 R1、R2、R3。每项都必须出现 `FAIL | 安全区` 和非零退出，随后还原工作树，再重新满足三个 PASS 标记。缺少任一 FAIL 证据，或还原后任一 PASS 缺失，都应阻断发布。

本次只提交了证明文档和监控要求，没有接入外部 cron 或提交故意改坏的源码。定时执行器接入时应直接复用上述命令和末行标记。
