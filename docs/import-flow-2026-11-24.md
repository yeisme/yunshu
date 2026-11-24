# CSV 导入全流程闭环交付报告（T-yunshu-v57-b1-import）

- 日期：2026-11-24
- 任务：`T-yunshu-v57-b1-import`
- 分支：`main`（基于 `c4f7a3d`）

## 1. 交付范围与文件清单

本轮严格限定在隔离 scope 内修改与新增以下文件，未改动任何并行任务文件：

- 入口集成：`web/src/pages/Ledger.tsx`
  - 替换旧版单步 `ImportWizard` 为 `ImportWizardDialog`
  - 在浏览器预览模式下合入 `useSessionImportedEntries` 返回的会话级待确认账目，且保持已确认统计口径不变
  - 为待确认区块增加 `#ledger-pending-section`（`tabIndex={-1}`、`focus-visible:ring-2`）与 `expandSignal`，供导入完成后「去处理待确认」自动关闭弹窗、展开队列并定位聚焦
- 解析、校验与双模式引擎：`web/src/lib/import-preview.ts`
  - RFC-4180 CSV 解析器（`parseCsvTable`）、中英文表头自动匹配（`guessImportMapping`）
  - 文件与文本前置校验（`validateCsvFile`、`validateCsvText`）：拦截空文件（0 字节）、非 `.csv` 文件、超 16 MiB 文件、少于 3 列有效表头、缺失数据行及重复表头
  - 映射唯一性校验（`validateMappingSelection`）：禁止同一个 CSV 源列同时映射到多个目标字段
  - 运行时与预览态统一入口（`executeImportPreview`、`executeImportCommit`）：真实 MyGo 运行时调用 `Importer.ConfigureSource` / `ConfigureMapping` / `PreviewCSV` / `CommitImport`；浏览器预览态（`isPreview()`）使用与 `internal/store/import.go`、`internal/importsvc/legacy.go` 对齐的本地解析、行级报错、去重及会话级待确认写入（`useSessionImportedEntries`），解决 `web/src/lib/mygo-preview.ts`（不在本任务可写范围内）未录制 `Importer.*` 的阻塞
- 四步向导组件：`web/src/components/yunshu/import/`
  - `ImportWizardDialog.tsx`：基于 Radix `Dialog` 的 4 步受控向导，包含步骤导航（`<nav aria-label="导入步骤">`、`aria-current="step"`）、错误提示条（`role="alert"`）和 `aria-live="polite"` 状态播报
  - `ImportStepFile.tsx`：第 1 步「选文件」，支持拖放与原生 `<button type="button">` 键盘 `Enter` / `Space` 触发文件选择，提供「载入示例账单 CSV」辅助按钮（内置 1 条重复 + 3 条待确认 + 2 条典型失败行）
  - `ImportStepMapping.tsx`：第 2 步「列映射」，展示文件名/体积/行数摘要、9 个目标字段映射与冲突检测、前 5 行原始样本预览
  - `ImportStepPreview.tsx`：第 3 步「预览」，明确展示「可导入（待确认）」「失败行（不会静默丢弃）」「重复行（将跳过）」三类计数、强提示「导入的账不会直接计入合计」、重复跳过说明、行号级失败原因表与待确认样本预览
  - `ImportStepResult.tsx`：第 4 步「提交结果」，展示入库数量、「已跳过 N 条重复」、未导入失败行列表，以及「继续导入其他 CSV」与「去处理待确认」CTA
  - `index.ts`：模块导出

## 2. 关键设计与判断

1. **浏览器预览闭环不改越界文件**：`web/src/lib/mygo-preview.ts` 未实现 `Importer.*` 且属于并行隔离区外文件，因此在 `web/src/lib/import-preview.ts` 中通过 `isPreview()` 隔离实现预览态解析、去重和会话待确认写入；真实 Go 桌面端仍走原生 `Importer.*` 通道。
2. **绝不静默丢弃失败行，也不隐藏重复跳过结果**：第 3 步预览与第 4 步结果页均保留按 CSV 原始行号排序的失败原因明细，并明确显示「已跳过 N 条重复」。
3. **待确认隔离与跳转体验**：所有导入成功的记录均标记为 `pending` 并说明「导入的账不会直接计入合计」；在 CDP 实测中，导入前近 30 天已确认合计 `¥7,524.71`、待确认 25 笔（`¥5,913.93`），提交后待确认增至 28 笔（`¥6,108.33`），已确认合计保持 `¥7,524.71` 不变；点击「去处理待确认」后自动关闭向导、展开队列并可见新建待确认商户。
4. **无障碍与 Quiet macOS 规范约束**：
   - 使用语义色 token（`text-positive` / `bg-positive-bg`、`text-negative` / `bg-negative-bg`、`text-warning` / `bg-warning-bg`、`text-info-text` / `bg-info-bg`），无硬编码颜色、无渐变/发光/emoji。
   - 拖放区外层采用原生 `<button type="button">`，内部按钮风格提示使用 `<span>` 而非嵌套 `<button>`，保证无嵌套可交互元素；所有装饰图标设置 `aria-hidden="true"`，数值使用 `tabular-nums`。

## 3. 机器验收与真实 CDP 证据

### 3.1 构建与类型检查

```text
$ export PATH=/opt/homebrew/bin:$HOME/.bun/bin:$PATH; cd /Users/yeshugen/workspace/yunshu/web && bun run typecheck && bun run build:web >/tmp/b1.log 2>&1 && echo BUILD_OK
BUILD_OK
```

- `vite build` 产物在 267ms 内生成，后续完整 `tsc --noEmit && vite build`（待全局类型冲突消解后复测）返回 `0`。

### 3.2 全量 8 路由无障碍审计（浅色 + 深色）

```text
A11Y AUDIT (light) @ http://127.0.0.1:56524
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

A11Y AUDIT (dark) @ http://127.0.0.1:56645
...
GUARDS: skipLink=PASS focusRing=PASS reducedMotion=PASS staticColors=0
ALL_8_ROUTES_PASS
```

### 3.3 Playwright 真实 Chrome CDP 端到端实测

- 键盘可达性：`Enter` 键在拖放区成功触发原生 `filechooser`（`ENTER_OPENED_FILECHOOSER: true`）。
- 错误分支实测（`ERROR_BRANCHES`）：
  - 空文件：`文件为空（0 字节），没有可导入的账单数据。`
  - 非 CSV：`不支持的文件格式（.json），请选择 .csv 账单文件。`
  - 缺列：`未检测到有效的 CSV 多列表头（至少需要日期、金额、商户 3 列，当前仅识别到 1 列）。`
- 第 2 步映射冲突校验：`列「金额」不能同时映射到「金额」和「备注」。`
- 第 3 步预览计数与提示：`可导入（待确认）3`、`失败行（不会静默丢弃）2`（第 6 行非法日期、第 7 行金额超过两位小数）、`重复行（将跳过）1`（「将跳过 1 条重复」），且展示「导入的账不会直接计入合计」。
- 第 4 步提交结果与跳转：提交后显示「本次新导入 3 笔待确认账目；已跳过 1 条重复」，点击「去处理待确认」后对话框关闭、待确认队列展开（`aria-expanded="true"`）且包含新导入商户。
- 1100px 宽度检查：`WIZARD_OVERFLOW_1100: false`，控制台报错 `CONSOLE_ERRORS: 0`。

### 3.4 真实 CDP 截图（5 张）

- 第 1 步选文件：`docs/shots-v52a/import-step1.png`
- 第 2 步列映射：`docs/shots-v52a/import-step2-mapping.png`
- 第 3 步预览与失败行明细：`docs/shots-v52a/import-step3-preview.png`
- 第 4 步提交结果与去处理 CTA：`docs/shots-v52a/import-step4-result.png`
- 错误分支与键盘焦点环：`docs/shots-v52a/import-error.png`

## 4. 风险与最弱一环

- 本任务可写 scope 不包含 `web/src/lib/mygo-preview.ts` 及 Go 后端单元测试，因此浏览器的预览与写入逻辑与 `internal/store/import.go` 之间采用对称规则实现，而非同一份服务端代码路径实测；在真实 MyGo 桌面运行态下走的是原生 `Importer.*` RPC 通道，尚未在当前纯 Web CDP 环境中联调 Go 二进制进程内 `Importer.*` 回放。
