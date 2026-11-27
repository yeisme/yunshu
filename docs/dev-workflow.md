# 云枢开发与合并流程

## 分支与 worktree

从本地 `main` 为每个任务建立独立 worktree，分支名用 `wt/<slug>`。

```sh
herdr worktree create --branch wt/my-task --base main
export PATH=/opt/homebrew/bin:$HOME/.bun/bin:$PATH
# 首次检出，在仓库根目录安装前端锁定依赖并启用 Git hooks
(cd web && bun install --frozen-lockfile)
bash tools/gate/setup-hooks.sh
```

起步时核对分支、任务 ID 和允许修改的路径。始终在自己的 worktree 编辑、暂存和提交。

## 门禁分段

| 命令 | 何时用 |
| --- | --- |
| `./tools/gate/run.sh` | 完整检查 Go、前端类型与构建、CDP 审计及已有的契约段。开 PR、CI、pre-push 和合并前使用。当前 pre-push hook 对目标为 `main` 的推送自动触发，任务分支由 `pr-open.sh` 跑完整版。 |
| `./tools/gate/run.sh --fast` | pre-commit 使用。适合编辑中快速检查 Go vet、前端类型和已有的契约段。 |
| `./tools/gate/run.sh --only go,fe` | 定位失败时按段运行。已有 `web/dist` 时可单跑 `--only audits`，需要先构建时运行 `--only fe,audits`。 |

完整门禁的环境要求和 section 输出见 [门禁说明](../tools/gate/README.md)。

## Agent 开 PR 与交付

1. 完成代码和验证后逐个路径 `git add -- <path>` 并提交。在 `docs/` 新增或更新交付 Markdown，写明变更、验证命令与真实结果，包含关键反例的拒绝证据，再提交文档。
2. 确认任务 worktree 干净，运行 `./tools/gate/pr-open.sh <task-id> --allowed <path>,<dir>/ --local`。脚本对当前提交跑完整门禁，在 `.gate/pr.json` 记录任务、分支、共同基线、提交 SHA、标题、改动、文档和门禁摘要。`.gate/` 由 Git 忽略。
3. 交调度侧任务 ID、分支、提交 SHA、声明的写域、文档和 `.gate/pr.json`。调度侧有推送授权时，可在任务 worktree 运行 `pr-open.sh` 并省去 `--local`。真实 GitHub `origin` 和已登录的 `gh` 可用时，脚本推送已验证的提交并开 PR，正文带门禁摘要和文档链接。远端缺失、本地 bundle 或 `gh` 未登录时，脚本明确说明原因并以本地记录完成交付。

## 合并条件

`./tools/gate/pr-merge.sh` 是项目唯一允许的合并入口。调度侧在接收分支 worktree 执行；演练使用独立接收分支。手工 `git merge`、GitHub 网页合并按钮、`gh pr merge` 和直接推送提交到 `main` 都属于绕过此流程。合并入口通过以下四道校验后才执行 `git merge --no-ff` 并打印合并提交 SHA。

```sh
./tools/gate/pr-merge.sh wt/my-task
./tools/gate/pr-merge.sh wt/my-task --allowed docs/,tools/gate/pr-open.sh
# GitHub origin 也支持 PR 编号（如 42）或同仓库的 PR URL
```

1. **现跑完整门禁。** 以接收分支和目标提交生成预合并树，在隔离 worktree 安装锁定依赖后运行完整门禁。门禁红时输出失败段和复查命令。每次都获取本次运行的结果。
2. **有交付文档。** 预合并差异至少新增或更新一个 `docs/` 下的 `.md`，只删除文档无法满足交付要求。
3. **写域内。** 检查任务新增提交涉及的路径和实际预合并差异，包括重命名两端。优先读取与目标分支和提交 SHA 相符的 `.gate/pr.json` 中的 `allowed_paths`，缺字段时必须显式传 `--allowed`。不带尾部 `/` 的条目匹配单个文件，带 `/` 的条目匹配目录及其后代。调度侧按任务授权核对写域。
4. **工作区干净。** 目标分支有登记的 worktree 时检查该工作区，同时检查接收 worktree。未提交或未跟踪文件、未结束的合并或变基都会拦截。让对应 worktree 的所有者先提交或运行 `git stash push -u`，确认状态后重试。

## `--no-verify`

它会跳过 Git 的本地 hooks。只在明确知道本次本地提交是中间态时才使用。交付前修复问题并重新验证。CI 和 `pr-merge.sh` 都必须针对待合并内容重跑完整门禁，跳过本地 hook 无法跳过这两处检查。

## 回滚与 hotfix

`main` 是唯一集成分支。已合入 `main` 的问题，从 `main` 建 `wt/revert-<slug>`，用 `git revert -m 1 <merge-sha>` 保留历史并撤回合并的内容，再按正常流程补记录、开 PR、通过 `pr-merge.sh` 合回。普通提交用 `git revert <sha>`。`git reset` 只适用于所有者自己的本地任务分支历史。`main` 保留可追溯历史，禁止 reset 和 force-push。

紧急修复从当前 `main` 建 `wt/hotfix-<slug>`，提交最小修正及验证文档，执行相同的完整门禁和合并流程。

## flake 处理

审计偶发失败仍算失败。保存首次红灯的 section、退出码、日志及复现环境，记录对应的任务和负责修复的人。用 `--only` 缩小问题范围，修复根因后跑完整门禁。禁止反复重跑到绿就关闭问题。

## Agent 协作红线

Agent 仅提交自己的本地任务分支，使用 `pr-open.sh --local`，不持有推送凭据。别人的未提交改动由其所有者处理，禁止代为暂存、还原、stash 或清理。禁止跳过门禁，禁止用 `--no-verify` 隐瞒已知问题。调度侧处理推送和合并。
