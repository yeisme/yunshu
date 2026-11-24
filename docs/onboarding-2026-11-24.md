# 云枢真实数据冷启动引导交付报告（2026-11-24）

- **任务**：`T-yunshu-v60-b4-realdata`
- **基准提交**：`c4f7a3d`
- **依据规范**：`spec/UI-BEAUTY-V1.md`
- **隔离范围**：仅新增/修改 `web/src/lib/onboarding.ts`、`web/src/components/yunshu/onboarding/TodayOnboarding.tsx`、`web/src/components/yunshu/onboarding/index.ts`、`web/src/pages/Today.tsx`（仅空态/引导接入，未改其他布局）、`docs/shots-v52d/*.png` 与本报告。

---

## 一、实现与关键设计判断

| 需求点 | 实现方式 | 关键设计判断 | 对应文件 |
|---|---|---|---|
| **1. 三步空库引导卡** | 构建纯函数状态机 `deriveTodayOnboarding()` 与组件 `TodayOnboarding`，按 `导入第一份 CSV → 确认待处理 → 看到本月数字` 呈现三步卡片，每步提供独立 `<Button type="button">` 动作（打开 `ImportWizard` / 跳转 `#/ledger` / 跳转 `#/settings`）。 | **去除卡片顶部重复 CTA**：初版在引导卡右上角同时放置「导入第一份 CSV」按钮，导致与第 1 步主按钮重复，且在导入完成进入第 2 步后与「继续导入 CSV」冲突。最终右上角仅保留单一切换入口「先用演示数据看看」，每步各司唯一主动作。 | `web/src/lib/onboarding.ts`、`TodayOnboarding.tsx` |
| **2. 示例数据开关** | 卡片右上角提供「先用演示数据看看」按钮，直接调用 `useWorkspace().setDataset("demo")`；切换期间标注 `aria-busy` 并保留失败 `role="alert"` 反馈。 | 复用系统顶栏同一套 `Workspace.setDataset("demo")` 状态流，避免自建旁路状态造成工作区与图表数据不一致。 | `TodayOnboarding.tsx`、`Today.tsx` |
| **3. 真实 vs 演示对比** | 标题与底部双栏对照区明确说明「真实账本为空，演示数据仅供预览」「演示数据非真实」，分别展示本地 SQLite 真实笔数（空库显示 `0 笔`，未知显示 `—`）与固定种子演示样例笔数（`tabular-nums`）。 | 保留 `Today` 下方既有 KPI 四格 `—` 诚实占位、日支出与来源覆盖空态，不以引导卡遮盖全屏，也不画空坐标轴或假 `0`。 | `TodayOnboarding.tsx`、`web/src/lib/onboarding.ts` |
| **4. 真实有内容后自动消失** | 当 `confirmedCount > 0` 或切至 `demo` / 发生读取 `error` 时，`deriveTodayOnboarding()` 返回 `visible: false`，`TodayOnboarding` 返回 `null` 自动退场。 | **用服务端事实驱动而非 `localStorage` 永久关闭**：基于 `confirmedCount` 判定冷启动完成——只要尚未确认任何真实账目，引导保持可见；一旦确认首笔真实支出并产生本月数字，立即自动消失且不再打扰。 | `web/src/lib/onboarding.ts`、`Today.tsx` |
| **5. 导入后阶段进度** | 导入 CSV 后新记录进入 `pending` 且 `confirmedCount === 0` 时，自动切换为 `phase = "imported_pending"`：徽章更新为「第 1 步完成 · 还剩 2 步」（`进度 1/3`），第 1 步标记「已完成」，第 2 步高亮为「当前」并更新按钮文案为「去确认待处理（N 笔）」。 | 严守云枢「导入先入待确认，确认后才进合计」的记账规则，直接依据 `pendingCount` / `totalEntries` / `sourceCount` 与 `confirmedCount` 的差集推导第 1 步完成态。 | `web/src/lib/onboarding.ts`、`TodayOnboarding.tsx` |

---

## 二、视觉与无障碍核对

- **无障碍规范**：唯一 `<h1>`（`App.tsx` 顶栏），`TodayOnboarding` 使用 `<h2>` 与步骤 `<h3>`，`h1 → h2 → h3` 零跳级；所有装饰 Lucide 图标均标 `aria-hidden="true"`；进度区与对比区使用 `aria-live="polite"`；深浅色步骤圆徽均走 `--state-positive`/`--positive-bg` 与 `--state-info-text`/`--info-bg` 语义变量（避免深色亮绿底配白字低对比度）；零渐变、零发光、零 emoji、零裸 `outline-none`。
- **真机截图清单（`docs/shots-v52d/`）**：
  1. [`onboarding-empty-real.png`](file:///Users/yeshugen/workspace/yunshu/docs/shots-v52d/onboarding-empty-real.png)：`?dataset=real#/today`（1440×900 浅色），真实空库引导卡 + 诚实 `—` KPI 占位。
  2. [`onboarding-steps.png`](file:///Users/yeshugen/workspace/yunshu/docs/shots-v52d/onboarding-steps.png)：1100×820 窄屏下的三步引导卡片特写，三步按钮排版清晰无折叠碰撞。
  3. [`onboarding-demo-hint.png`](file:///Users/yeshugen/workspace/yunshu/docs/shots-v52d/onboarding-demo-hint.png)：`?dataset=real#/today` 深色模式（聚焦「先用演示数据看看」焦点环与「演示数据非真实」对照说明）。
  4. [`onboarding-progress.png`](file:///Users/yeshugen/workspace/yunshu/docs/shots-v52d/onboarding-progress.png)：CSV 导入待确认阶段（`confirmed_count=0`, `pending=18`），显示「第 1 步完成 · 还剩 2 步」与「去确认待处理（18 笔）」。

---

## 三、实跑验收输出

```text
$ bun run typecheck && bun run build:web >/tmp/b4.log 2>&1 && echo BUILD_OK
$ tsc --noEmit
BUILD_OK

$ node tools/a11y-audit.mjs
A11Y AUDIT (light) @ http://127.0.0.1:56826
route      h1Count nestedButtons svgsWithoutHidden hardcodedColors outlineNone horizontalOverflow status
today            1             0                 0               0           0                  0 PASS
ledger           1             0                 0               0           0                  0 PASS
goals            1             0                 0               0           0                  0 PASS
ventures         1             0                 0               0           0                  0 PASS
balance          1             0                 0               0           0                  0 PASS
shock            1             0                 0               0           0                  0 PASS
subs             1             0                 0               0           0                  0 PASS
settings         1             0                 0               0           0                  0 PASS
GUARDS: skipLink=PASS focusRing=PASS reducedMotion=PASS staticColors=0
ALL_8_ROUTES_PASS

$ node tools/a11y-audit.mjs --dark
A11Y AUDIT (dark) @ http://127.0.0.1:56969
route      h1Count nestedButtons svgsWithoutHidden hardcodedColors outlineNone horizontalOverflow status
today            1             0                 0               0           0                  0 PASS
ledger           1             0                 0               0           0                  0 PASS
goals            1             0                 0               0           0                  0 PASS
ventures         1             0                 0               0           0                  0 PASS
balance          1             0                 0               0               0                  0 PASS
shock            1             0                 0               0           0                  0 PASS
subs             1             0                 0               0           0                  0 PASS
settings         1             0                 0               0           0                  0 PASS
GUARDS: skipLink=PASS focusRing=PASS reducedMotion=PASS staticColors=0
ALL_8_ROUTES_PASS
```
*(注：提交前将再次运行全部机器断言确认最终提交态。)*

---

## 四、自查最弱一环

- `TodayOnboarding` 的第 1 步直接在 `Today` 内挂载 `ImportWizard` 执行 `Importer.*` 绑定：在真实 MyGo 桌面运行环境可直连 SQLite 导入并触发 `today.reload()` 推进到「第 1 步完成 · 还剩 2 步」，但在纯浏览器预览垫片（`web/src/lib/mygo-preview.ts`，不在本任务修改范围内）下未录制 `Importer.*` 方法，点击提交预览 CSV 会抛出 `preview: Importer.previewCSV was not recorded` 错误。
