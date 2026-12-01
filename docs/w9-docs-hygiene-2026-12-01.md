# Wave 9 历史文档本地路径清理（`W9-docs-hygiene`）

- 分支：`wt/w9-docs-hygiene`
- 作用域：`docs/*.md` 中含个人本机绝对路径的历史文档（32 个）及本摘要文档 `docs/w9-docs-hygiene-2026-12-01.md`

## 1. 清理统计与规则

共清理 **32 个文档文件、109 处个人本机路径出现**（分布于 103 行），保留全部原有技术事实、日期、测试指标与 Markdown 格式：

1. **文档内相对链接**：将指向 `docs/<path>` 的 `file://` 绝对链接改写为相对路径 `<path>`（如 `shots-v52b/search-open.png`）。
2. **跨目录相对链接**：将指向仓库内非 `docs/` 路径的 `file://` 绝对链接改写为 `../<path>`（共 68 处相对链接目标校验全部有效，0 个失效）。
3. **命令行与说明占位符**：将历史命令片段与 Worktree 笔记中的主仓绝对路径替换为 `<repo-root>`，将各历史 Worktree 绝对路径替换为 `<worktree-root>/<name>`。

### 已清理文件明细（32 个文件，109 处）

| 文件 | 清理处数 |
| --- | ---: |
| [`a11y-tokens-2026-11-24.md`](a11y-tokens-2026-11-24.md) | 4 |
| [`auth-ui-2026-11-25.md`](auth-ui-2026-11-25.md) | 3 |
| [`category-analysis-2026-11-25.md`](category-analysis-2026-11-25.md) | 3 |
| [`charts-unify-2026-11-24.md`](charts-unify-2026-11-24.md) | 1 |
| [`ci-dark-herdr-2026-11-28.md`](ci-dark-herdr-2026-11-28.md) | 1 |
| [`ci-hardening-2026-11-28.md`](ci-hardening-2026-11-28.md) | 1 |
| [`cli-2026-11-24.md`](cli-2026-11-24.md) | 2 |
| [`entry-modal-sidebar-2026-11-24.md`](entry-modal-sidebar-2026-11-24.md) | 1 |
| [`export-backup-2026-11-24.md`](export-backup-2026-11-24.md) | 7 |
| [`fe-rules-workbench-2026-11-28.md`](fe-rules-workbench-2026-11-28.md) | 1 |
| [`herdr-worktree-migration-2026-11-29.md`](herdr-worktree-migration-2026-11-29.md) | 1 |
| [`import-flow-2026-11-24.md`](import-flow-2026-11-24.md) | 1 |
| [`layout-unify-2026-11-24.md`](layout-unify-2026-11-24.md) | 1 |
| [`mcp-server-2026-11-25.md`](mcp-server-2026-11-25.md) | 4 |
| [`native-shell-2026-11-26.md`](native-shell-2026-11-26.md) | 3 |
| [`native-verify-2026-11-24.md`](native-verify-2026-11-24.md) | 1 |
| [`onboarding-2026-11-24.md`](onboarding-2026-11-24.md) | 4 |
| [`pages-density-2026-11-24.md`](pages-density-2026-11-24.md) | 10 |
| [`qa-backup-e2e-2026-11-29.md`](qa-backup-e2e-2026-11-29.md) | 5 |
| [`qa-categories-rules-cdp-2026-11-28.md`](qa-categories-rules-cdp-2026-11-28.md) | 5 |
| [`qa-m4-cdp-dark-2026-11-28.md`](qa-m4-cdp-dark-2026-11-28.md) | 3 |
| [`search-2026-11-24.md`](search-2026-11-24.md) | 10 |
| [`settings-polish-2026-11-24.md`](settings-polish-2026-11-24.md) | 8 |
| [`sync-client-2026-11-25.md`](sync-client-2026-11-25.md) | 1 |
| [`sync-server-2026-11-24.md`](sync-server-2026-11-24.md) | 2 |
| [`venture-deep-2026-11-24.md`](venture-deep-2026-11-24.md) | 3 |
| [`w4-arch-cleanup-2026-11-29.md`](w4-arch-cleanup-2026-11-29.md) | 4 |
| [`w4-cicd-hardening-2026-11-29.md`](w4-cicd-hardening-2026-11-29.md) | 3 |
| [`w4-restore-unify-2026-11-29.md`](w4-restore-unify-2026-11-29.md) | 4 |
| [`w5-fx-snapshot-2026-11-29.md`](w5-fx-snapshot-2026-11-29.md) | 5 |
| [`w5-quick-capture-2026-11-29.md`](w5-quick-capture-2026-11-29.md) | 3 |
| [`w5-spec-sync-2026-11-29.md`](w5-spec-sync-2026-11-29.md) | 4 |

## 2. 验证结果

- `grep -rn "/Users/<user>" docs/ README.md CONTRIBUTING.md SECURITY.md`：返回 **0 处匹配**（`exit code 1`，空输出）。
- 相对链接校验：全部 68 个重写后的相对链接目标均存在。
