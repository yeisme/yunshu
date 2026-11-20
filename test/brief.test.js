import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { compileBrief, NUMBER_SQL } from '../lib/brief.js';
import { Store } from '../lib/store.js';

function fixture() {
  const home = mkdtempSync(join(tmpdir(), 'yunshu-brief-'));
  const store = new Store(home);
  const now = new Date().toISOString();
  store.exec(`INSERT INTO entities(id,type,label,created_at,updated_at) VALUES ('ent_test','person','Test','${now}','${now}')`);
  return { store, cleanup: () => { store.close(); rmSync(home, { recursive: true, force: true }); } };
}
function seedCharge(store, amount, date, key) {
  return store.record({ type: 'charge', subject: 'ent_test', amountMinor: amount, currency: 'CNY', occurredAt: date, sourceConnector: 'test', idempotencyKey: key, confidence: 'verified' });
}

test('compileBrief has the exact envelope and six default sections', () => {
  const { store, cleanup } = fixture();
  try {
    const brief = compileBrief(store);
    assert.equal(brief.version, 'brief/0.1');
    assert.match(brief.generatedAt, /\+08:00$/);
    assert.ok(brief.dataAsOf);
    assert.deepEqual(Object.keys(brief.sections), ['today', 'risk', 'pending', 'proposals', 'freshness', 'recent']);
    assert.equal(brief.ttlSeconds, 60);
    assert.equal(brief.budget.truncated, false);
  } finally { cleanup(); }
});

test('monthly spend uses confirmed CNY charges and preserves cents', () => {
  const { store, cleanup } = fixture();
  try {
    seedCharge(store, 1234, '2026-11-03T09:00:00+08:00', 'brief-spend-1');
    seedCharge(store, 2000, '2026-11-04T09:00:00+08:00', 'brief-spend-2');
    store.record({ type: 'charge', subject: 'ent_test', amountMinor: 9999, currency: 'CNY', occurredAt: '2026-11-05T09:00:00+08:00', status: 'estimated', confidence: 'inferred', sourceConnector: 'test', idempotencyKey: 'brief-spend-est' });
    const brief = compileBrief(store, { sections: ['today'], detail: 'full' });
    assert.equal(brief.numbers.spendMonthlyConfirmed, 3234);
    assert.equal(brief.numbers.pendingConfirmCount, 1);
  } finally { cleanup(); }
});

test('non-month SQL retains contract text; monthly totals use the shared view', () => {
  const spec = JSON.parse(readFileSync(new URL('../spec/brief.draft.json', import.meta.url)));
  for (const [key, sql] of Object.entries(NUMBER_SQL)) {
    if (['spendMonthlyConfirmed', 'spendMonthlyPrev'].includes(key)) {
      assert.match(sql, /FROM v_confirmed_charge/);
      assert.match(sql, /ts_ms <= :asOfMs/);
    } else if (['spendMonthToDate', 'spendPrevMonthToDate', 'dailySpend', 'weeklySpend'].includes(key)) {
      assert.match(sql, /ts_ms <= :asOfMs/);
    } else assert.equal(sql, spec.numbers[key].sql, key);
  }
});

test('cache is keyed by window, sections, and detail and reports age', () => {
  const { store, cleanup } = fixture();
  try {
    const first = compileBrief(store, { window: 'week', sections: ['risk'], detail: 'lite' });
    const second = compileBrief(store, { window: 'week', sections: ['risk'], detail: 'lite' });
    assert.equal(second.generatedAt, first.generatedAt);
    assert.equal(second.cacheAgeSeconds, 0);
    const different = compileBrief(store, { window: 'week', sections: ['risk'], detail: 'full' });
    assert.notEqual(different, second);
  } finally { cleanup(); }
});

test('invalid brief arguments fail closed', () => {
  const { store, cleanup } = fixture();
  try {
    assert.throws(() => compileBrief(store, { window: 'year' }), /invalid window/);
    assert.throws(() => compileBrief(store, { sections: ['unknown'] }), /invalid sections/);
    assert.throws(() => compileBrief(store, { detail: 'debug' }), /invalid detail/);
  } finally { cleanup(); }
});

test('degraded connectors make aggregates null rather than zero', () => {
  const { store, cleanup } = fixture();
  try {
    store.exec("INSERT INTO connector_state(id,enabled,status,last_ok_at,updated_at) VALUES ('imap',1,'degraded','2026-11-18T00:00:00+08:00','2026-11-19T00:00:00+08:00')");
    const brief = compileBrief(store, { sections: ['freshness', 'risk'] });
    assert.equal(brief.coverage.complete, false);
    assert.equal(brief.numbers.spendMonthlyConfirmed, null);
    assert.equal(brief.numbers.pendingConfirmCount, null);
    assert.equal(brief.degraded[0].connector, 'imap');
    assert.ok(brief.gaps.some((item) => item.reason === 'source_degraded'));
  } finally { cleanup(); }
});

test('today candidates are bounded and carry provenance in full detail', () => {
  const { store, cleanup } = fixture();
  try {
    for (let i = 0; i < 5; i += 1) store.record({ type: 'renewal', subject: 'ent_test', occurredAt: new Date(Date.now() + i * 3600000).toISOString(), status: 'scheduled', sourceConnector: 'test', idempotencyKey: `today-${i}` });
    const brief = compileBrief(store, { sections: ['today'], detail: 'full' });
    assert.ok(brief.sections.today.length <= 3);
    if (brief.sections.today[0]) {
      assert.match(brief.sections.today[0].ref, /^evt_/);
      assert.ok(brief.sections.today[0].ruleId);
      assert.ok(brief.sections.today[0].dataAsOf);
    }
  } finally { cleanup(); }
});

test('requested sections can be narrowed without inventing empty failures', () => {
  const { store, cleanup } = fixture();
  try {
    const brief = compileBrief(store, { sections: ['risk'] });
    assert.deepEqual(Object.keys(brief.sections), ['risk']);
    assert.deepEqual(brief.sections.risk, []);
  } finally { cleanup(); }
});
