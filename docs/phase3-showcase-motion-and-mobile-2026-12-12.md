# Phase 3 迭代记录：Showcase 动效可访问性与移动端回归（2026-12-12）

## 本轮改动

- 在 `web/showcase/showcase.css` 增加 `prefers-reduced-motion: reduce` 覆盖，关闭平滑滚动并将动画、过渡压缩到最短时长。
- 保留并回归检查了移动端导航和工具栏的横向滚动布局，避免窄屏内容被压缩或截断。
- Showcase 六个页面视图改为按路由懒加载，首屏入口从约 411 KB 降至约 30 KB，图表与卡包资源独立拆包。
- 下载页命令复制增加 Clipboard API、`execCommand` 和保持选中态的三级恢复路径，并为成功与降级提示提供不同的状态图标和颜色。
- Vite Showcase 增加 `showcase-fixtures` 共享分块，避免多个懒加载页面重复携带 fixture 代码。

## 验证证据

- `./tools/gate/run.sh --both-themes` 通过。
  - 前端类型检查、测试与构建通过。
  - 5/5 Go 模块通过 gofmt、build、vet、test。
  - 9/9 静态契约通过。
  - 8/8 亮暗双主题 CDP 审计通过。
- `node tools/mobile-audit.mjs --dark` 通过。
  - 16 个视图，390px 与 360px 宽度横向溢出均为 0。
  - 触控热区、字号、安全区、浮层导航、横屏和桌面守卫全部通过。
- `bun test showcase/__tests__/showcase-smoke.test.tsx` 通过，14 个测试、141 个断言。
- `bun run typecheck` 通过。
- 懒加载后的 `bun run build:pages` 通过，产物包含独立的 `HomeView`、`ChartsView`、`PassesView`、`PlanningView`、`AgentView` 和 `DownloadView` 分块。
- `copyCommandText` 三条路径测试通过，测试文件共 17 pass、149 expect calls。
- 最新 `build:pages` 主要分块：`showcase-qoT2peyS.js` 30.13 KB、`showcase-fixtures-BAfECeyH.js` 23.91 KB、`ChartsView-BiTjYNvk.js` 153.95 KB，gzip 分别为 10.91 KB、9.78 KB、46.01 KB。

## 未验证事项

当前计算机使用工具的浏览器访问宿主不可用，因此本轮没有产生新的截图级视觉证据。CDP 审计仍使用仓库内置 Chrome 流程完成了实际渲染和交互验证。

## 下一轮优先级

1. 在浏览器访问恢复后补充 Showcase 桌面、窄屏和 reduced-motion 截图记录。
2. 继续检查 Showcase 的下载流程与命令复制反馈，覆盖剪贴板不可用时的恢复路径。
3. 继续评估 Showcase 非首屏分块的缓存策略，避免页面切换时重复下载共享依赖。
