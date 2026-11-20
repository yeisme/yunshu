// 云枢存储三条不变式的回归用例（M0）
// 用临时目录建库，绝不触碰 ~/.dsh。
//
// 覆盖：
//   1) 事件表 UPDATE / DELETE 被拒（append-only）
//   2) 同 idempotency_key 二次插入报唯一约束
//   3) amount_minor 缺 currency 被拒

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';

import { Store } from '../lib/store.js';

/** 每个用例独立建库，结束时删干净。 */
function withStore(run) {
  const home = mkdtempSync(join(tmpdir(), 'yunshu-test-'));
  const store = new Store(home);
  const cleanup = () => {
    try {
      store.close();
    } catch {
      // 已关闭
    }
    rmSync(home, { recursive: true, force: true });
  };
  return { store, cleanup, run };
}

/** 建一个最小 subject 实体（events.subject 有外键）。 */
function seedEntity(store, id = 'ent_self') {
  const now = new Date().toISOString();
  store.exec(
    `INSERT INTO entities (id, type, label, created_at, updated_at)
     VALUES ('${id}', 'person', 'self', '${now}', '${now}')`,
  );
  return id;
}

describe('云枢存储不变式', () => {
  let store;
  let cleanup;
  let subject;

  before(() => {
    const ctx = withStore();
    store = ctx.store;
    cleanup = ctx.cleanup;
    subject = seedEntity(store);
  });

  after(() => cleanup());

  it('事件 append-only：UPDATE 与 DELETE 都被 DDL 触发器拒绝', () => {
    const { id } = store.record({
      type: 'note',
      subject,
      sourceConnector: 'test',
      idempotencyKey: 'append-only-1',
    });

    // UPDATE 非元数据列 → ABORT
    assert.throws(
      () =>
        store.exec(`UPDATE events SET amount_minor = 100 WHERE id = '${id}'`),
      /append-only/i,
      'UPDATE 必须被拒绝',
    );

    // DELETE → ABORT
    assert.throws(
      () => store.exec(`DELETE FROM events WHERE id = '${id}'`),
      /append-only/i,
      'DELETE 必须被拒绝',
    );

    // 记录仍在
    assert.equal(store.countEvents(), 1);
  });

  it('同 idempotency_key 去重：第二次不新增行，返回既有 id', () => {
    const first = store.record({
      type: 'charge',
      subject,
      amountMinor: 1000,
      currency: 'CNY',
      sourceConnector: 'test',
      idempotencyKey: 'idem-1',
    });
    const before = store.countEvents();

    const second = store.record({
      type: 'charge',
      subject,
      amountMinor: 1000,
      currency: 'CNY',
      sourceConnector: 'test',
      idempotencyKey: 'idem-1',
    });

    assert.equal(second.deduped, true);
    assert.equal(second.id, first.id);
    assert.equal(store.countEvents(), before, '不得新增行');

    // 直接绕过应用层插入同一幂等键 → 唯一索引报错
    assert.throws(
      () =>
        store.exec(
          `INSERT INTO events (id, type, subject, occurred_at, ts_ms,
             recorded_at, status, amount_minor, currency, source_connector,
             confidence, idempotency_key)
           VALUES ('evt_dup', 'charge', '${subject}', '2026-11-03T09:00:00+08:00',
             1794000000000, '2026-11-03T09:00:00+08:00', 'confirmed',
             1000, 'CNY', 'test', 'asserted', 'idem-1')`,
        ),
      /UNIQUE|unique/i,
      '同 idempotency_key 必须触发唯一约束',
    );
  });

  it('amount_minor 缺 currency 被拒（应用层与 DDL 触发器各拦一次）', () => {
    // 应用层先拦
    assert.throws(
      () =>
        store.record({
          type: 'charge',
          subject,
          amountMinor: 500,
          currency: null,
          sourceConnector: 'test',
          idempotencyKey: 'no-currency-1',
        }),
      /amount_minor requires currency/i,
    );

    // 绕过应用层直接 INSERT → trg_amount_currency 拦
    assert.throws(
      () =>
        store.exec(
          `INSERT INTO events (id, type, subject, occurred_at, ts_ms,
             recorded_at, status, amount_minor, currency, source_connector,
             confidence, idempotency_key)
           VALUES ('evt_nocur', 'charge', '${subject}',
             '2026-11-03T09:00:00+08:00', 1794000000000,
             '2026-11-03T09:00:00+08:00', 'confirmed', 500, NULL, 'test',
             'asserted', 'no-currency-2')`,
        ),
      /amount_minor requires currency/i,
    );
  });
});
