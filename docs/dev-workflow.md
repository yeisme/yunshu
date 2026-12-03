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

`./tools/gate/pr-merge.sh` 是项目唯一允许的合并入口。调度侧在接收分支 worktree 执行。演练使用独立接收分支。手工 `git merge`、GitHub 网页合并按钮、`gh pr merge` 和将未经此入口合并的提交直接推到 `main` 都属于绕过此流程。合并入口通过以下四道校验后才执行 `git merge --no-ff` 并打印合并提交 SHA。

```sh
./tools/gate/pr-merge.sh wt/my-task
./tools/gate/pr-merge.sh wt/my-task --allowed docs/,tools/gate/pr-open.sh
# GitHub origin 也支持 PR 编号（如 42）或同仓库的 PR URL
```

1. **现跑完整门禁。** 以接收分支和目标提交生成预合并树，在隔离 worktree 安装锁定依赖后运行完整门禁。门禁红时输出失败段和复查命令。每次都获取本次运行的结果。
2. **有交付文档。** 预合并差异至少新增或更新一个 `docs/` 下的 `.md`，只删除文档无法满足交付要求。
3. **写域内。** 检查任务新增提交涉及的路径和实际预合并差异，包括重命名两端。先查目标 worktree、再查接收 worktree，读取与目标分支和提交 SHA 相符的 `.gate/pr.json` 中的 `allowed_paths`。缺少匹配的记录或字段时，必须显式传 `--allowed`。不带尾部 `/` 的条目匹配单个文件，带 `/` 的条目匹配目录及其后代。调度侧按任务授权核对写域。
4. **工作区干净。** 目标分支有登记的 worktree 时检查该工作区，同时检查接收 worktree。未提交或未跟踪文件、未结束的合并或变基都会拦截。让对应 worktree 的所有者先提交或运行 `git stash push -u`，确认状态后重试。通过检查后，入口在接收 worktree 的 `web/` 执行 `bun install --frozen-lockfile`，让最终提交 hook 使用与门禁相同的锁定依赖。

## `--no-verify`

它会跳过 Git 的本地 hooks。只在明确知道本次本地提交是中间态时才使用。交付前修复问题并重新验证。CI 和 `pr-merge.sh` 都必须针对待合并内容重跑完整门禁，跳过本地 hook 无法跳过这两处检查。

## 回滚与 hotfix

`main` 是唯一集成分支。已合入 `main` 的问题，从 `main` 建 `wt/revert-<slug>`，用 `git revert -m 1 <merge-sha>` 保留历史并撤回合并的内容，再按正常流程补记录、开 PR、通过 `pr-merge.sh` 合回。普通提交用 `git revert <sha>`。`git reset` 只适用于所有者自己的本地任务分支历史。`main` 保留可追溯历史，禁止 reset 和 force-push。

紧急修复从当前 `main` 建 `wt/hotfix-<slug>`，提交最小修正及验证文档，执行相同的完整门禁和合并流程。

## flake 处理

审计偶发失败仍算失败。保存首次红灯的 section、退出码、日志及复现环境，记录对应的任务和负责修复的人。用 `--only` 缩小问题范围，修复根因后跑完整门禁。禁止反复重跑到绿就关闭问题。

## Agent 协作红线

Agent 仅提交自己的本地任务分支，使用 `pr-open.sh --local`，不持有推送凭据。别人的未提交改动由其所有者处理，禁止代为暂存、还原、stash 或清理。禁止跳过门禁，禁止用 `--no-verify` 隐瞒已知问题。调度侧处理推送和合并。

## 验证记录

2026-11-27 本机实跑。正例从实现提交 `711af31` 加一行交付文档，在独立接收分支 `wt/prflow-proof-integration` 上合并。其余样本均在临时 worktree 中构造。故意含类型错误的中间提交使用 `--no-verify`。每次拒绝后核对接收分支 HEAD，确认仍指向演练基线。

### 本地开 PR

```text
$ ./tools/gate/pr-open.sh T-yunshu-v99-prflow-proof
pr-open: 正在运行完整门禁
[WARN] contracts: skipped: optional contracts.mjs is missing
[OK] fe (37514 ms) typecheck 通过，build:web 通过
[OK] go (60426 ms) 6/6 模块 build+vet+test 通过
[OK] audits (90632 ms) 4/4 CDP 审计通过
[SKIP] contracts (0 ms) skipped: optional contracts.mjs is missing
gate OK (151069 ms)
pr-open: 已生成 .gate/pr.json（8ee229d25d4717ee6363a72cb60d4610ccdcb074）
pr-open: 未推送，因为 remote 不是真实托管。请将 .gate/pr.json 交给调度侧。
exit=0
```

脚本生成的完整 `.gate/pr.json` 内容如下。该记录以 `main` 为基线，因此包括实现文件。

```json
{
  "task_id": "T-yunshu-v99-prflow-proof",
  "branch": "wt/prflow-proof-positive",
  "base_sha": "8f5fd770e2cf0e7f0596d19683f5ee61987e9bab",
  "head_sha": "8ee229d25d4717ee6363a72cb60d4610ccdcb074",
  "title": "docs: exercise the local PR workflow",
  "changes": [
    "docs/dev-workflow.md",
    "skills/yunshu/SKILL.md",
    "tools/gate/pr-merge.sh",
    "tools/gate/pr-open.sh"
  ],
  "docs": [
    "docs/dev-workflow.md"
  ],
  "gate": {
    "ok": true,
    "durationMs": 151069,
    "sections": [
      {
        "name": "fe",
        "ok": true,
        "ms": 37514,
        "detail": "typecheck 通过，build:web 通过"
      },
      {
        "name": "go",
        "ok": true,
        "ms": 60426,
        "detail": "6/6 模块 build+vet+test 通过"
      },
      {
        "name": "audits",
        "ok": true,
        "ms": 90632,
        "detail": "4/4 CDP 审计通过"
      },
      {
        "name": "contracts",
        "ok": null,
        "ms": 0,
        "detail": "skipped: optional contracts.mjs is missing"
      }
    ]
  },
  "opened_at": "2026-11-27T04:06:27.019Z"
}
```

### 隔离分支合并

```text
$ ./tools/gate/pr-merge.sh wt/prflow-proof-positive --allowed docs/
pr-merge: 正在对预合并树 f0ec1886e117634d384392b84c967966dee06664 运行完整门禁
[WARN] contracts: skipped: optional contracts.mjs is missing
[OK] fe (41179 ms) typecheck 通过，build:web 通过
[OK] go (48953 ms) 6/6 模块 build+vet+test 通过
[OK] audits (77836 ms) 4/4 CDP 审计通过
[SKIP] contracts (0 ms) skipped: optional contracts.mjs is missing
gate OK (127181 ms)
pr-merge: 合并完成 841e90df790d53f08c887da0b95374b1cf0ce7c6
exit=0
$ git rev-list --parents -1 HEAD
841e90df790d53f08c887da0b95374b1cf0ce7c6 711af3105fdc9ace5d066ffaea11b9212fbe8dcd 8ee229d25d4717ee6363a72cb60d4610ccdcb074
$ git diff --name-only HEAD^1 HEAD
docs/dev-workflow.md
```

### 反例 1 · 门禁红灯

```text
$ ./tools/gate/pr-merge.sh wt/prflow-proof-red --allowed docs/,web/src/prflow-type-probe.ts
[FAIL] fe (13436 ms) typecheck 失败，build:web 失败
src/prflow-type-probe.ts(1,14): error TS2322: Type 'string' is not assignable to type 'number'.
src/prflow-type-probe.ts(1,14): error TS2322: Type 'string' is not assignable to type 'number'.
[OK] go (80084 ms) 6/6 模块 build+vet+test 通过
[FAIL] audits (0 ms) web/dist/index.html unavailable; a successful fe build is required
pr-merge: 拒绝合并。本次完整门禁未通过（fe, audits）。请运行 ./tools/gate/run.sh --only fe 查看详情，修复并提交后重试。
exit=1
```

### 反例 2 · 没有交付文档

```text
$ ./tools/gate/pr-merge.sh wt/prflow-proof-no-doc --allowed tools/gate/README.md
gate OK (132451 ms)
pr-merge: 拒绝合并。目标提交没有 docs/*.md 交付文档变化。请在目标分支新增或更新交付 Markdown，并提交后重试。
exit=1
```

### 反例 3 · 写域越界

```text
$ ./tools/gate/pr-merge.sh wt/prflow-proof-outside --allowed docs/
gate OK (134591 ms)
pr-merge: 拒绝合并。改动越界。请从任务提交中移出越界文件，再重新提交并重试。声明写域 "docs/"。
  "web/src/prflow-scope-probe.ts"
exit=1
```

### 补充反例 · 目标 worktree 有未提交改动

```text
$ ./tools/gate/pr-merge.sh wt/prflow-proof-dirty
gate OK (100242 ms)
pr-merge: 拒绝合并。目标分支工作区有未提交改动 /private/var/folders/n3/8phlrwsx4zb6cr5jwh823nj00000gn/T/yunshu-prflow-proof.OQGuTJMn/dirty。请在该 worktree 先 git stash push -u 或提交改动，再重试。
?? docs/prflow-uncommitted.md
exit=1
```

本次交付分支在调度侧同步合入后重新建立，后续验证仍以 `pr-open.sh` 和 `pr-merge.sh` 为唯一入口。

同步后的最终合并正例在带有依赖安装修复的接收入口上重跑。预合并门禁四段通过，接收 worktree 安装锁定依赖后，pre-commit 快速门禁通过，生成合并提交 `3c85f7177497ca3ab6bc754fdb9783fca0671c4b`。

```text
$ ./tools/gate/pr-merge.sh wt/prflow --allowed docs/,tools/gate/pr-merge.sh
gate OK (172187 ms)
bun install v1.4.5 (a7733435c)
382 packages installed [382.00ms]
pr-merge: 合并完成 3c85f7177497ca3ab6bc754fdb9783fca0671c4b
```
