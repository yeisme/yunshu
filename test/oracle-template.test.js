import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderOracle } from '../oracle/template.js';

function markdown(card) {
  return card.body.elements.filter((item) => item.tag === 'markdown').map((item) => item.content);
}
function brief(overrides = {}) {
  return {
    version: 'brief/0.1', generatedAt: '2026-11-19T07:00:00+08:00', dataAsOf: '2026-11-19T06:50:00+08:00', degraded: [],
    coverage: { from: '2026-11-19T00:00:00+08:00', to: '2026-11-19T07:00:00+08:00', complete: true },
    numbers: { spendMonthlyConfirmed: 98640, spendMonthlyPrev: 100000, spendMonthlyDeltaPct: -1.36 },
    sections: {
      today: [
        { ref: 'evt_today', title: '确认订阅调价', why: '需要主人拍板', confidence: 'asserted' },
        { title: '无效引用', why: '不应渲染', confidence: 'asserted' },
      ],
      risk: [{ ref: 'ent_node', detail: '磁盘使用率 87%', threshold: 'disk_used_pct>=85', level: 'warn' }],
      pending: [],
      proposals: [{ ref: 'act_proposal', preview: '确认订阅方案', verb: 'update_entity' }],
      freshness: [{ ref: 'connector:imap', dataAsOf: '2026-11-19T06:50:00+08:00', connector: 'imap' }],
    },
    ...overrides,
  };
}

test('renderOracle returns the existing Card 2.0 shape', () => {
  const card = renderOracle(brief());
  assert.equal(card.schema, '2.0');
  assert.equal(card.config.update_multi, true);
  assert.equal(card.header.title.content, '神谕 · 2026-11-19');
  assert.ok(card.body.elements.some((item) => item.tag === 'hr'));
});

test('renderOracle filters today items whose refs are not real brief refs', () => {
  const card = renderOracle(brief());
  const texts = markdown(card);
  assert.equal(texts.some((text) => text.includes('确认订阅调价')), true);
  assert.equal(texts.some((text) => text.includes('无效引用')), false);
});

test('renderOracle bounds all five prose sections', () => {
  const source = brief({
    numbers: { spendMonthlyConfirmed: 123, spendMonthlyPrev: 100, spendMonthlyDeltaPct: 23 },
    sections: {
      today: [{ ref: 'evt_long', title: '今'.repeat(100), why: '因'.repeat(100) }],
      risk: [{ ref: 'ent_long', detail: '险'.repeat(100), threshold: 'threshold'.repeat(20) }],
      pending: [], proposals: [], freshness: [{ ref: 'connector:x', dataAsOf: '2026-11-19T00:00:00+08:00' }],
    },
  });
  const texts = markdown(renderOracle(source));
  assert.ok(texts.some((text) => text === '昨' || text.includes('本月支出')));
  assert.ok(texts.every((text) => text.length <= 50 || text.startsWith('回复')));
});

test('renderOracle explicitly discloses degraded freshness', () => {
  const card = renderOracle(brief({ degraded: [{ connector: 'imap', reason: 'error', lastSuccessAt: '2026-11-18T00:00:00+08:00' }] }));
  assert.match(card.header.subtitle.content, /数据停在|来源/);
  assert.ok(markdown(card).some((text) => text.includes('截至') || text.includes('数据停在')));
});

test('renderOracle does not mutate brief input', () => {
  const input = brief();
  const before = JSON.stringify(input);
  renderOracle(input);
  assert.equal(JSON.stringify(input), before);
});
