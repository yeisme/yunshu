#!/bin/sh
set -eu

command -v node >/dev/null 2>&1 || {
  echo 'pr-merge: 拒绝合并。请将 Node.js 加入 PATH 后重试。' >&2
  exit 1
}

exec node --input-type=module - "$@" <<'JS'
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

const usage = '用法：./tools/gate/pr-merge.sh <branch-or-pr> [--allowed a,b,c]';

function run(command, args, options = {}) {
  return spawnSync(command, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...options });
}

function checked(command, args, next, options) {
  const result = run(command, args, options);
  if (result.status !== 0) {
    const details = result.error?.message ?? [result.stderr, result.stdout].filter(Boolean).join('\n').trimEnd();
    throw new Error(details ? `${next}\n${details}` : next);
  }
  return result.stdout;
}

function git(args, next, options) {
  return checked('git', args, next, options);
}

function localHead(ref) {
  const result = run('git', ['show-ref', '--verify', '--hash', ref]);
  return result.status === 0 ? result.stdout.trimEnd() : undefined;
}

function resolveTarget(input, receivingBranch) {
  const ref = input.startsWith('refs/heads/') ? input : `refs/heads/${input}`;
  const head = localHead(ref);
  if (head) return { ref, head, local: true };

  const pr = input.match(/^#?(\d+)$/) ?? input.match(/^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)\/?$/);
  if (!pr) throw new Error(`找不到本地任务分支 ${JSON.stringify(input)}。请检查 git branch，或传入 GitHub PR 编号或链接。`);
  const remote = git(['remote', 'get-url', 'origin'], '请配置 GitHub origin，或传入已有的本地任务分支。').trimEnd();
  const repo = remote.match(/^(?:https:\/\/github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)([\w.-]+\/[\w.-]+)$/)?.[1].replace(/\.git$/, '');
  if (!repo || (pr.length === 3 && pr[1].toLowerCase() !== repo.toLowerCase())) {
    throw new Error('PR 与 origin 的 GitHub 仓库不匹配。请核对 PR 链接，或传入本地任务分支。');
  }
  const number = pr.at(-1);
  const result = checked('gh', ['pr', 'view', number, '--repo', `github.com/${repo}`, '--json', 'baseRefName,headRefName,headRefOid,state'],
    '无法读取 GitHub PR。请确认 gh 已登录且有读权限，或传入本地任务分支。');
  const info = JSON.parse(result);
  if (info.state !== 'OPEN' || info.baseRefName !== receivingBranch) {
    throw new Error(`PR #${number} 必须处于 OPEN 且基线为当前接收分支 ${receivingBranch}。请核对 PR 状态与目标分支。`);
  }
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(info.headRefOid)) throw new Error('无法确认 PR 的提交 SHA。请用 gh pr view 核对 PR 后重试。');
  git(['fetch', '--no-tags', '--no-write-fetch-head', 'origin', `refs/pull/${number}/head`],
    `无法获取 PR #${number}。请检查 origin 的读取权限或传入本地任务分支。`);
  git(['cat-file', '-e', `${info.headRefOid}^{commit}`], 'PR 的提交已变化或不可用。请重新读取 PR 后重试。');
  return { ref: `refs/heads/${info.headRefName}`, head: info.headRefOid, local: false };
}

function targetWorktree(target) {
  const entries = git(['worktree', 'list', '--porcelain', '-z'], '无法查找目标 worktree。请运行 git worktree list 检查。');
  for (const entry of entries.split('\0\0')) {
    const fields = entry.split('\0');
    if (fields.includes(`branch ${target.ref}`) && (target.local || fields.includes(`HEAD ${target.head}`))) {
      return fields[0].slice('worktree '.length);
    }
  }
  return undefined;
}

function fullGate(cwd) {
  const result = run('./tools/gate/run.sh', ['--json'], { cwd, stdio: ['ignore', 'pipe', 'inherit'] });
  let report;
  try { report = JSON.parse(result.stdout); } catch {
    throw new Error('未收到本次门禁的 JSON。请在任务 worktree 运行 ./tools/gate/run.sh 检查 Node.js 与门禁入口。');
  }
  const sections = Array.isArray(report?.sections) ? report.sections : [];
  const failed = sections.filter((section) => section.ok === false);
  for (const section of sections) {
    const status = section.ok === true ? 'OK' : section.ok === false ? 'FAIL' : 'SKIP';
    console.log(`[${status}] ${section.name} (${section.ms} ms) ${section.detail}`);
    for (const item of section.items ?? []) {
      if (item.ok === false && item.output) console.log(item.output.trimEnd());
    }
  }
  if (result.status !== 0 || report?.ok !== true || failed.length > 0
      || !['go', 'fe', 'contracts', 'audits'].every((name) => sections.some((section) => section.name === name && section.ok === true))) {
    const only = failed.find((section) => section.name !== 'audits')?.name ?? failed[0]?.name;
    const command = only === 'audits' ? './tools/gate/run.sh --only fe,audits' : `./tools/gate/run.sh${only ? ` --only ${only}` : ''}`;
    throw new Error(`本次完整门禁未通过${failed.length ? `（${failed.map((section) => section.name).join(', ')}）` : ''}。请运行 ${command} 查看详情，修复并提交后重试。`);
  }
  console.log(`gate OK (${report.durationMs} ms)`);
}

function validateMergedTree(base, head) {
  const tree = git(['merge-tree', '--write-tree', '--no-messages', base, head],
    '无法生成预合并树。请确认 Git 支持 merge-tree --write-tree，并在任务分支解决与接收分支的冲突。').trimEnd();
  const candidate = git(['commit-tree', tree, '-p', base, '-p', head, '-m', 'Temporary merge gate candidate'],
    '无法创建预合并提交。请检查 Git 用户名、邮箱与对象库权限。').trimEnd();
  const parent = mkdtempSync(join(tmpdir(), 'yunshu-pr-merge-'));
  const cwd = join(parent, 'worktree');
  let added = false;
  try {
    git(['worktree', 'add', '--detach', cwd, candidate], '无法创建隔离验证 worktree。请检查磁盘空间与 Git 权限。');
    added = true;
    console.log(`pr-merge: 正在对预合并树 ${tree} 运行完整门禁`);
    checked('bun', ['install', '--frozen-lockfile'],
      '隔离 worktree 安装依赖失败。请确认 Bun 在 PATH、依赖可访问，并在任务 worktree 的 web/ 验证 bun install --frozen-lockfile。',
      { cwd: join(cwd, 'web') });
    fullGate(cwd);
  } finally {
    if (added) git(['worktree', 'remove', '--force', cwd], `无法清理脚本创建的隔离 worktree ${cwd}。请用 git worktree list 检查该路径。`);
    rmSync(parent, { recursive: true, force: true });
  }
  return tree;
}

function nulPaths(raw) {
  return raw.split('\0').filter(Boolean);
}

function verifyDelivery(base, tree) {
  const paths = nulPaths(git(['diff', '--no-renames', '--name-only', '-z', base, tree, '--'], '无法读取预合并差异。请检查 Git 对象库。'));
  const deliverables = nulPaths(git(['diff', '--diff-filter=AMT', '--no-renames', '--name-only', '-z', base, tree, '--', 'docs/'],
    '无法读取交付文档差异。请检查 Git 对象库。'));
  if (!deliverables.some((path) => /^docs\/.+\.md$/.test(path))) {
    throw new Error('目标提交没有 docs/*.md 交付文档变化。请在目标分支新增或更新交付 Markdown，并提交后重试。');
  }
  return paths;
}

function declaredPaths(target, worktree, explicit) {
  const candidates = new Set([worktree, process.cwd()].filter(Boolean));
  let allowed;
  for (const dir of candidates) {
    const file = join(dir, '.gate', 'pr.json');
    if (!existsSync(file)) continue;
    let record;
    try { record = JSON.parse(readFileSync(file, 'utf8')); } catch {
      throw new Error(`无法读取 ${file}。请修复 JSON 或在任务分支重跑 pr-open.sh。`);
    }
    if (record?.branch === target.ref.slice('refs/heads/'.length) && record.head_sha === target.head
        && Object.hasOwn(record, 'allowed_paths')) {
      allowed = record.allowed_paths;
      break;
    }
  }
  if (allowed === undefined) allowed = explicit?.split(',').map((path) => path.trim());
  if (!Array.isArray(allowed) || !allowed.length || allowed.some((path) => typeof path !== 'string'
      || path.replace(/\/$/, '').split('/').some((part) => !part || part === '.' || part === '..'))) {
    throw new Error('缺少有效的任务写域。请在对应提交的 .gate/pr.json 设置 allowed_paths 数组，或传入 --allowed docs/,tools/gate/pr-merge.sh。');
  }
  return allowed;
}

function verifyScope(base, target, paths, allowed) {
  const touched = nulPaths(git(['log', '--format=', '--name-only', '--no-renames', '--diff-merges=combined', '-z',
    `${base}..${target.head}`, '--'], '无法读取任务提交的改动路径。请检查 Git 历史。'));
  const outside = [...new Set([...paths, ...touched])].filter((path) => !allowed.some((entry) =>
    entry.endsWith('/') ? path.startsWith(entry) : path === entry));
  if (outside.length) {
    throw new Error(`改动越界。请从任务提交中移出越界文件，再重新提交并重试。声明写域 ${allowed.map(JSON.stringify).join(', ')}。\n${outside.map((path) => `  ${JSON.stringify(path)}`).join('\n')}`);
  }
}

function verifyClean(dir, label) {
  const options = { cwd: dir };
  const status = git(['status', '--porcelain=v1', '--untracked-files=all', '--ignore-submodules=none'],
    `无法检查${label}工作区 ${dir}。请运行 git worktree list 核对登记路径。`, options);
  if (status) throw new Error(`${label}工作区有未提交改动 ${dir}。请在该 worktree 先 git stash push -u 或提交改动，再重试。\n${status.trimEnd()}`);
  const pending = ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply', 'sequencer'];
  const markers = git(['rev-parse', '--path-format=absolute', ...pending.flatMap((path) => ['--git-path', path])],
    `无法检查${label}工作区的 Git 操作状态。请先运行 git status。`, options).trimEnd().split('\n');
  if (markers.some(existsSync)) throw new Error(`${label}工作区有未结束的 Git 操作 ${dir}。请先用 git status 查看并完成或中止该操作。`);
}

function installReceivingDependencies(dir) {
  const result = run('bun', ['install', '--frozen-lockfile'], { cwd: join(dir, 'web'), stdio: 'inherit' });
  if (result.status !== 0) {
    throw new Error('接收分支的前端依赖安装失败。请在接收 worktree 的 web/ 运行 bun install --frozen-lockfile，再重试 pr-merge.sh。');
  }
}

function main() {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: { allowed: { type: 'string' } } });
  if (positionals.length !== 1) throw new Error(usage);
  process.chdir(git(['rev-parse', '--show-toplevel'], '请从接收分支的 Git worktree 中运行。').trimEnd());
  const branch = git(['symbolic-ref', '--quiet', 'HEAD'], '请先切换到接收分支；演练请使用隔离分支。').trimEnd();
  const base = git(['rev-parse', 'HEAD'], '请确认接收分支已有有效提交。').trimEnd();
  const target = resolveTarget(positionals[0], branch.slice('refs/heads/'.length));
  const ancestor = run('git', ['merge-base', '--is-ancestor', target.head, base]);
  if (ancestor.status === 0) throw new Error('目标提交已在接收分支历史中。请用 git log 核对合并记录。');
  if (ancestor.status !== 1) throw new Error('无法确认提交关系。请用 git log 检查接收分支和目标分支。');

  const tree = validateMergedTree(base, target.head);
  const paths = verifyDelivery(base, tree);
  const worktree = targetWorktree(target);
  verifyScope(base, target, paths, declaredPaths(target, worktree, values.allowed));
  if (worktree) verifyClean(worktree, '目标分支');
  verifyClean(process.cwd(), '接收分支');
  const current = git(['symbolic-ref', '--quiet', 'HEAD'], '接收分支已切换。请回到原接收分支重跑。').trimEnd();
  if (current !== branch || localHead(branch) !== base || (target.local && localHead(target.ref) !== target.head)) {
    throw new Error('门禁运行期间分支提交发生变化。请核对 git log 后重跑，以验证新的预合并树。');
  }

  installReceivingDependencies(process.cwd());
  git(['-c', 'rerere.enabled=false', 'merge', '--no-ff', '--no-commit', '-s', 'ort', '-m',
    `Merge ${target.ref.slice('refs/heads/'.length)}`, target.head],
    '接收分支合并准备失败。请运行 git status，若已进入合并状态请先 git merge --abort，再处理冲突并重跑。');
  const stagedTree = git(['write-tree'], '无法读取合并索引。请先 git merge --abort，再检查 worktree 并重跑。').trimEnd();
  if (stagedTree !== tree) throw new Error('实际合并树与门禁验证的树不同。请先 git merge --abort，再检查接收分支与 Git 合并配置后重跑。');
  git(['commit', '--no-edit'], '合并提交失败。请查看 hook 输出和 git status，先 git merge --abort，修复后重跑 pr-merge.sh。');
  const merged = git(['rev-parse', 'HEAD'], '合并提交已创建。请用 git log -1 查看 SHA。').trimEnd();
  console.log(`pr-merge: 合并完成 ${merged}`);
}

try { main(); } catch (error) {
  console.error(`pr-merge: 拒绝合并。${error.message}`);
  if (error.code) console.error(usage);
  process.exitCode = 1;
}
JS
