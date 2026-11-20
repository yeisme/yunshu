import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { compileBrief } from '../lib/brief.js';
import { Store } from '../lib/store.js';

function fixture(t, now = '2026-11-30T16:00:00Z') {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(now) });
  const home = mkdtempSync(join(tmpdir(), 'yunshu-ledger-'));
  const store = new Store(home);
  store.exec("INSERT INTO entities(id,type,label,created_at,updated_at) VALUES ('ent_test','org','Test','2026-10-01','2026-10-01')");
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  return store;
}

function charge(store, key, occurredAt, amountMinor, currency = 'CNY', overrides = {}) {
  return store.record({ type: 'charge', subject: 'ent_test', occurredAt, amountMinor, currency, sourceConnector: 'test', idempotencyKey: key, ...overrides });
}

test('daily and weekly brief exclude future confirmed charges at asOfMs', (t) => {
  const store = fixture(t, '2026-11-20T04:00:00Z');
  charge(store, 'before', '2026-11-19T00:00:00Z', 100);
  const future = charge(store, 'future', '2026-12-20T04:00:00Z', 6600);
  const brief = compileBrief(store, { sections: ['daily', 'weekly'], detail: 'full' });
  assert.equal(brief.asOfMs, Date.parse('2026-11-20T12:00:00+08:00'));
  assert.equal(brief.sections.daily.rows.some(({ totalMinor }) => totalMinor === 6600), false);
  assert.equal(brief.sections.weekly.rows.some(({ totalMinor }) => totalMinor === 6600), false);
  assert.equal(brief.sections.daily.rows.reduce((sum, row) => sum + row.totalMinor, 0), 100);
  assert.ok(future.id);
});

test('daily and monthly aggregation uses Beijing date at the UTC month boundary', (t) => {
  const store = fixture(t, '2026-11-19T04:00:00Z');
  charge(store, 'boundary', '2026-10-31T19:12:44.000Z', 108800);
  const brief = compileBrief(store, { sections: ['daily'], detail: 'full' });
  assert.deepEqual(brief.sections.daily.rows[0], {
    day: '2026-11-01', totalMinor: 108800, count: 1, categoryBreakdown: [], topMerchant: null,
  });
  assert.equal(brief.numbers.spendMonthlyConfirmed, 108800);
  const db = new DatabaseSync(store.dbPath, { readOnly: true });
  try {
    const row = db.prepare("SELECT month, currency, total_minor, n FROM v_monthly_spend WHERE month='2026-11'").get();
    assert.deepEqual(Object.keys(row), ['month', 'currency', 'total_minor', 'n']);
    assert.deepEqual({ ...row }, { month: '2026-11', currency: 'CNY', total_minor: 108800, n: 1 });
  } finally { db.close(); }
});

test('v_monthly_spend keeps the legacy month currency total count columns', (t) => {
  const store = fixture(t, '2026-11-19T04:00:00Z');
  charge(store, 'columns', '2026-11-03T00:00:00Z', 950);
  const db = new DatabaseSync(store.dbPath, { readOnly: true });
  try {
    const columns = db.prepare("PRAGMA table_info(v_monthly_spend)").all().map(({ name }) => name);
    assert.deepEqual(columns, ['month', 'currency', 'total_minor', 'n']);
  } finally { db.close(); }
});

test('daily and monthly totals keep USD separate from CNY', (t) => {
  const store = fixture(t);
  charge(store, 'cny', '2026-11-10T00:00:00Z', 1000, 'CNY');
  charge(store, 'usd', '2026-11-10T01:00:00Z', 2000, 'USD');
  const db = new DatabaseSync(store.dbPath, { readOnly: true });
  try {
    assert.deepEqual(db.prepare("SELECT currency, total_minor FROM v_daily_spend WHERE local_day='2026-11-10' ORDER BY currency").all().map((row) => ({ ...row })), [
      { currency: 'CNY', total_minor: 1000 }, { currency: 'USD', total_minor: 2000 },
    ]);
  } finally { db.close(); }
  const rows = compileBrief(store, { sections: ['daily'] }).sections.daily.rows;
  assert.deepEqual(rows, [{ day: '2026-11-10', totalMinor: 1000, count: 1 }]);
});

test('month-to-date clamps a 31st day comparison to the prior month end', (t) => {
  const store = fixture(t, '2026-12-31T04:00:00Z');
  charge(store, 'current', '2026-12-15T00:00:00Z', 300);
  charge(store, 'prior-30', '2026-11-30T00:00:00Z', 500);
  charge(store, 'future-current', '2027-01-01T00:00:00Z', 900);
  const { numbers } = compileBrief(store, { sections: ['daily'] });
  assert.equal(numbers.spendMonthToDate, 300);
  assert.equal(numbers.spendPrevMonthToDate, 500);
  assert.equal(numbers.comparisonClamped, true);
});

test('daily and weekly enforce lite/full row limits and truncation', (t) => {
  const store = fixture(t);
  for (let i = 0; i < 9; i += 1) charge(store, `day-${i}`, `2026-11-${String(1 + i).padStart(2, '0')}T00:00:00Z`, i + 1);
  for (let i = 0; i < 5; i += 1) charge(store, `week-${i}`, `2026-${String(10 - i).padStart(2, '0')}-01T00:00:00Z`, 10 + i);
  const lite = compileBrief(store, { sections: ['daily', 'weekly'], detail: 'lite' });
  const full = compileBrief(store, { sections: ['daily', 'weekly'], detail: 'full' });
  assert.ok(lite.sections.daily.rows.length <= 7);
  assert.equal(lite.sections.daily.truncated, true);
  assert.ok(lite.sections.weekly.rows.length <= 4);
  assert.equal(lite.sections.weekly.truncated, true);
  assert.ok(full.sections.daily.rows.length <= 7);
  assert.ok(full.sections.weekly.rows.length <= 4);
  assert.equal(full.sections.daily.rows[0].categoryBreakdown.length, 0);
  assert.equal(full.sections.weekly.rows[0].categoryBreakdown.length, 0);
});
