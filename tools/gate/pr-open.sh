#!/bin/sh
set -eu

command -v node >/dev/null 2>&1 || {
  echo 'pr-open: 拒绝。请将 Node.js 加入 PATH 后重试。' >&2
  exit 1
}

exec node --input-type=module - "$@" <<'JS'
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

const usage = '用法：./tools/gate/pr-open.sh <task-id> [--allowed a,b,c] [--local]';

function run(command, args, options = {}) {
  return spawnSync(command, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...options });
}

function git(args, next) {
  const result = run('git', args);
  if (result.status !== 0) throw new Error(`${next}\n${result.error?.message ?? result.stderr.trimEnd()}`);
  return result.stdout;
}

function checkedBranch() {
  const status = git(['status', '--porcelain=v1', '--untracked-files=all', '--ignore-submodules=none'],
    '无法检查工作区。请确认当前 Git worktree 可用。');
  if (status) throw new Error(`工作区有未提交改动。请先提交或 git stash push -u，再开 PR。\n${status.trimEnd()}`);
  const branch = git(['symbolic-ref', '--quiet', '--short', 'HEAD'], '请先切换到任务分支，再开 PR。').trimEnd();
  if (branch === 'main') throw new Error('当前分支是 main。请在 wt/<slug> 的任务 worktree 中开 PR。');
  return branch;
}

function fullGate() {
  console.log('pr-open: 正在运行完整门禁');
  const result = run('./tools/gate/run.sh', ['--json'], { stdio: ['ignore', 'pipe', 'inherit'] });
  let report;
  try { report = JSON.parse(result.stdout); } catch {
    throw new Error('未收到本次门禁的 JSON。请运行 ./tools/gate/run.sh 检查 Node.js 与门禁入口。');
  }
  const results = Array.isArray(report?.sections) ? report.sections : [];
  const failed = results.filter((section) => section.ok === false);
  if (result.status !== 0 || report?.ok !== true || failed.length > 0
      || !['go', 'fe', 'contracts', 'audits'].every((name) => results.some((section) => section.name === name && section.ok === true))) {
    for (const section of failed) console.error(`[FAIL] ${section.name} (${section.ms} ms) ${section.detail}`);
    const only = failed.find((section) => section.name !== 'audits')?.name ?? failed[0]?.name;
    throw new Error(`本次完整门禁未通过。请运行 ./tools/gate/run.sh${only ? ` --only ${only}` : ''} 查看详情，修复并提交后重试。`);
  }
  const sections = results.map(({ name, ok, ms, detail }) => ({ name, ok, ms, detail }));
  for (const section of sections) console.log(`[${section.ok ? 'OK' : 'SKIP'}] ${section.name} (${section.ms} ms) ${section.detail}`);
  console.log(`gate OK (${report.durationMs} ms)`);
  return { ok: true, durationMs: report.durationMs, sections };
}

function githubRepo(url) {
  const match = url.match(/^(?:https:\/\/github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)([\w.-]+\/[\w.-]+)$/);
  return match?.[1].replace(/\.git$/, '');
}

function publish(record, local, temporary) {
  const fetch = run('git', ['remote', 'get-url', 'origin']);
  const push = run('git', ['remote', 'get-url', '--push', '--all', 'origin']);
  const repo = fetch.status === 0 ? githubRepo(fetch.stdout.trimEnd()) : undefined;
  const pushUrls = push.status === 0 ? push.stdout.trimEnd().split('\n') : [];
  if (!repo || pushUrls.length !== 1 || githubRepo(pushUrls[0]) !== repo) {
    console.log('pr-open: 未推送，因为 remote 不是真实托管。请将 .gate/pr.json 交给调度侧。');
    return;
  }
  if (local) {
    console.log('pr-open: --local 已启用，未推送。请将 .gate/pr.json 交给调度侧。');
    return;
  }
  if (run('gh', ['auth', 'status', '--hostname', 'github.com']).status !== 0) {
    console.log('pr-open: 未推送，因为 gh 未安装或未登录 github.com。请将 .gate/pr.json 交给调度侧。');
    return;
  }
  if (run('git', ['ls-remote', '--exit-code', 'origin', 'refs/heads/main'],
    { timeout: 30_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }).status !== 0) {
    console.log('pr-open: 未推送，因为无法读取 GitHub origin 的 main。请将 .gate/pr.json 交给调度侧检查远程。');
    return;
  }

  const lines = [`任务 ${record.task_id}`, '', `完整门禁通过（${record.gate.durationMs} ms）`,
    ...record.gate.sections.map((section) => `- ${section.name} · ${section.ok ? 'OK' : 'SKIP'} · ${section.ms} ms · ${section.detail}`),
    '', '交付文档'];
  for (const path of record.docs) {
    const present = run('git', ['cat-file', '-e', `${record.head_sha}:${path}`]).status === 0;
    const sha = present ? record.head_sha : record.base_sha;
    const urlPath = path.split('/').map(encodeURIComponent).join('/');
    lines.push(`- [${path.replace(/[\\[\]]/g, '\\$&')}](https://github.com/${repo}/blob/${sha}/${urlPath})${present ? '' : '（删除前版本）'}`);
  }
  if (record.docs.length === 0) lines.push('- 请补齐交付 Markdown 文档。');
  writeFileSync(temporary, `${lines.join('\n')}\n`, { flag: 'wx', mode: 0o600 });

  const ref = `refs/heads/${record.branch}`;
  if (run('git', ['push', 'origin', `${record.head_sha}:${ref}`], { stdio: 'inherit' }).status !== 0) {
    throw new Error('分支推送失败，本地 PR 记录已保留。请由调度侧检查远端权限或分支更新后重试。');
  }
  if (run('gh', ['pr', 'create', '--repo', `github.com/${repo}`, '--base', 'main', '--head', record.branch,
    '--title', record.title, '--body-file', temporary], { stdio: 'inherit' }).status !== 0) {
    throw new Error('分支已推送，但创建 PR 失败。请由调度侧先运行 gh pr view 检查是否已有 PR，再补建。');
  }
}

function main() {
  const { positionals, values } = parseArgs({ allowPositionals: true,
    options: { allowed: { type: 'string' }, local: { type: 'boolean' } } });
  if (positionals.length !== 1 || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(positionals[0])) throw new Error(usage);
  const allowed = values.allowed?.split(',').map((path) => path.trim());
  if (allowed?.some((path) => path.replace(/\/$/, '').split('/').some((part) => !part || part === '.' || part === '..'))) {
    throw new Error('写域必须是仓库相对路径，例如 --allowed docs/,tools/gate/pr-open.sh。');
  }

  process.chdir(git(['rev-parse', '--show-toplevel'], '请从云枢 Git worktree 中运行。').trimEnd());
  const branch = checkedBranch();
  const head = git(['rev-parse', 'HEAD'], '请先把任务改动提交到分支。').trimEnd();
  const base = git(['merge-base', 'refs/heads/main', head], '找不到共同基线。请确认本地 main 与任务分支来自同一仓库。').trimEnd();
  if (head === base) throw new Error('任务分支没有待交付的提交。请提交任务改动后重试。');
  const gate = fullGate();
  if (checkedBranch() !== branch || git(['rev-parse', 'HEAD'], '请检查任务分支 HEAD。').trimEnd() !== head) {
    throw new Error('门禁运行期间任务分支发生变化。请稳定当前分支后重跑 pr-open.sh。');
  }

  const changes = git(['diff', '--no-renames', '--name-only', '-z', base, head, '--'],
    '无法读取改动清单。请检查 main 与任务分支历史。').split('\0').filter(Boolean);
  const docs = changes.filter((path) => /^docs\/.+\.md$/.test(path));
  const title = git(['log', '-1', '--format=%s', head], '无法读取提交标题。请检查最近一次提交。').trimEnd();
  const record = { task_id: positionals[0], branch, base_sha: base, head_sha: head, title, changes, docs, gate,
    opened_at: new Date().toISOString() };
  const file = '.gate/pr.json';
  if (allowed) record.allowed_paths = allowed;
  else if (existsSync(file)) {
    let previous;
    try { previous = JSON.parse(readFileSync(file, 'utf8')); } catch {
      throw new Error('旧 .gate/pr.json 无法读取。请使用任务的 --allowed 参数重建记录。');
    }
    if (previous?.task_id === record.task_id && previous.branch === branch && previous.head_sha === head
        && Array.isArray(previous.allowed_paths)) record.allowed_paths = previous.allowed_paths;
  }

  mkdirSync('.gate', { recursive: true });
  const temporary = `.gate/pr.${process.pid}.tmp`;
  try {
    writeFileSync(temporary, `${JSON.stringify(record, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
    renameSync(temporary, file);
    console.log(`pr-open: 已生成 ${file}（${head}）`);
    publish(record, values.local, temporary);
  } finally {
    rmSync(temporary, { force: true });
  }
}

try { main(); } catch (error) {
  console.error(`pr-open: 拒绝。${error.message}`);
  process.exitCode = 1;
}
JS
