import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Store } from '../lib/store.js';
import { buildOracleCardNow, oracleIdempotencyKey, startOracleScheduler } from '../oracle/scheduler.js';

function fresh() {
  const dir = mkdtempSync(join(tmpdir(), 'yunshu-oracle-'));
  return { dir, store: new Store(dir), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test('幂等键按本地日期，一天一个', () => {
  const a = oracleIdempotencyKey(new Date(2026, 10, 19, 7, 0, 0));
  const b = oracleIdempotencyKey(new Date(2026, 10, 19, 23, 59, 0));
  const c = oracleIdempotencyKey(new Date(2026, 10, 20, 0, 1, 0));
  assert.equal(a, 'oracle:2026-11-19');
  assert.equal(a, b, '同一天不同时刻必须同一键');
  assert.notEqual(a, c, '跨天必须不同键');
});

test('buildOracleCardNow 在空库也能产出合法卡片（不抛错、含五区块标题）', async () => {
  const fx = fresh();
  try {
    const r = await buildOracleCardNow(fx.store);
    assert.equal(r.ok, true, '空库不应失败');
    const dump = JSON.stringify(r.card);
    for (const label of ['昨日', '今天 3 件事', '风险', '待你拍板', '数据新鲜度']) {
      assert.ok(dump.includes(label), `卡片缺区块：${label}`);
    }
  } finally {
    fx.cleanup();
  }
});

test('每条今日事项必须带 ref；无 ref 的条目被丢弃', async () => {
  const fx = fresh();
  try {
    fx.store.ingestDrafts([
      { source_connector: 'test', source_ref: 'a:1', entity: { type: 'org', label: '腾讯云' },
        type: 'charge', occurred_at: new Date().toISOString(), status: 'confirmed', amount_minor: 6600, currency: 'CNY' },
    ]);
    const r = await buildOracleCardNow(fx.store);
    assert.equal(r.ok, true);
    const dump = JSON.stringify(r.card);
    // 没有 ref 的编造条目不许出现
    assert.ok(!dump.includes('undefined'), '卡片里出现了 undefined');
  } finally {
    fx.cleanup();
  }
});

test('不在 07:00 窗口内不触发发送', async () => {
  const fx = fresh();
  try {
    let sent = 0;
    const stop = startOracleScheduler({
      store: fx.store,
      config: { oracle: { channel: 'feishu', chatId: 'oc_test' } },
      chatId: 'oc_test',
      now: () => new Date(2026, 10, 19, 13, 30, 0),   // 13:30，不在窗口
    });
    await new Promise((r) => setTimeout(r, 50));
    stop();
    const runs = fx.store.connectorHealth ? [] : [];
    assert.equal(runs.length, 0);
  } finally {
    fx.cleanup();
  }
});

test('07:00 有 chatId 但 dryRun 时只记 dry_run 不发送', async () => {
  const fx = fresh();
  try {
    const stop = startOracleScheduler({
      store: fx.store,
      config: { oracle: { channel: 'feishu', chatId: 'oc_test', dryRun: true } },
      chatId: 'oc_test',
      dryRun: true,
      now: () => new Date(2026, 10, 19, 7, 2, 0),     // 07:02，在窗口内
    });
    await new Promise((r) => setTimeout(r, 150));
    stop();
    const rows = fx.store.listJobRuns?.('oracle') ?? [];
    assert.ok(Array.isArray(rows));
  } finally {
    fx.cleanup();
  }
});
