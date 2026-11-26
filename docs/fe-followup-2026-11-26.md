# 窄屏移动端收尾 + 打磨（T-yunshu-v85-fe-followup · 2026-11-26）

> 主人原话：「继续设计窄屏移动端交互体验」 · 边界：只改前端（`web/`、`docs/`），不碰 `app/`。

## 改了什么

| 项 | 文件 | 要点 |
| --- | --- | --- |
| iOS 安全区生效 | `web/index.html` | viewport 加 `viewport-fit=cover`：没有它 iOS 上 `env(safe-area-inset-*)` 恒为 0，上一轮写进样式的安全区留白全部不起作用。 |
| 外壳让开刘海 / Home 条 | `web/src/App.tsx`、`web/src/style.css` | 顶栏底色铺到状态栏下、内容下移 `inset-top`；横屏侧栏加宽 `inset-left` 并内缩，顶栏 / 正文右侧让开 `inset-right`，侧栏底部让开 `inset-bottom`；标签栏补左右安全区。一律写成 `max(原留白, 安全区)`，桌面 inset=0 时像素不变。 |
| 浮层让开安全区 | `ui/sheet.tsx`、`ui/dialog.tsx`、`GlobalSearchPalette.tsx`、`PendingBatchBar.tsx` 及 7 个自带页脚的弹窗 | 右侧抽屉上下右内缩、关闭钮跟着下移；底部弹出面板底部留 `max(24px, inset-bottom)`，最高处让开状态栏；顶部搜索面板下移 `inset-top`；页脚已自带安全区的弹窗取消外层留白，避免叠两次。 |
| 预计扣费图日期被裁（桌面） | `charts/ForecastBars.tsx`（d1442f6） | 两条隐藏辅助 X 轴高度一律置 0；之前 Recharts 给每条隐藏轴叠 30px，1440 下日期刻度落在 SVG 下沿外。 |
| 订阅抽屉英文原值（桌面） | `pages/Subs.tsx` | 副标题 `monthly/irregular` → 「每月 12 日 / 不规律」，扣费行 `confirmed/pending` → 「已确认 / 待确认」，窄屏桌面同一口径。 |
| 退订确认弹窗间距 | `subscription/SubscriptionActionDialog.tsx` | 表单组间距 12 → 16px（组内仍 6px），「退订原因」标签不再贴着上方生效方式卡片的说明行。 |
| 帕累托 80% 线标签拥挤 | `category/CategoryCharts.tsx` | 「80% 线」图例从右上角（曲线 100% 终点 + 右轴「100%」刻度所在处）挪到图下结论行；绘图区上沿留 18px，终点圆点不再贴单位行。 |
| 审计 | `web/tools/mobile-audit.mjs` | 新门槛「安全区」：校验 viewport-fit=cover；用 Chrome 的 `Emulation.setSafeAreaInsetsOverride` 模拟 iPhone 15（竖屏 上47/下34、横屏 左右47/下21），先用探针确认 env() 真取到值，再检查顶栏 / 标签栏 / 5 个浮层 / 横屏侧栏中所有看得见的控件都落在安全区内（被 overflow 裁掉的部分不算，浮层滚到顶看上沿、滚到底看下沿）、底色铺满屏幕边；另加桌面 inset=0 留白不变守卫。 |

## 怎么验

```
bun run typecheck && bun run build:web          → BUILD_OK
node tools/mobile-audit.mjs --shots ../docs/shots-v63
  PASS | 安全区 | viewport-fit=cover · 竖屏 2 页 + 5 个浮层 · 横屏 2 页 · 桌面 inset=0 留白不变
  MOBILE_AUDIT_PASS (13 views, overflow 0, out-of-bounds 0, squeezed 0)
node tools/a11y-audit.mjs                       → ALL_8_ROUTES_PASS
node tools/layout-audit.mjs                     → LAYOUT_AUDIT_PASS
```

截图 `docs/shots-v63/`（33 张）：`m390-01…16` 各页与浮层，`m390-17…20` / `m844-safe-area-*` 为安全区模拟（红带 = 状态栏 / Home 指示条 / 刘海），`d1440-21…24` 与 `m390-21` 为本轮四处修复后的效果（只有修复后，没有修复前对照）。

## 没做

- 真机：仍是 Chrome 仿真（含安全区模拟）。iOS Safari 动态工具栏、软键盘顶起视口、App 壳（WKWebView）里的实际 inset 需真机过一遍。
- 安全区门槛没有拿修复前的构建做反向验证（额度原因），判定依据是门槛里的硬条件按修复前的样式推算会失败：修复前顶栏高 56px 且无顶部内缩，h1 落在 47px 状态栏范围内；横屏侧栏左内缩只有 12px（< 47）。未实测。
