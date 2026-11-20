import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Store } from '../lib/store.js';
import { compileBrief } from '../lib/brief.js';

test('compileBrief reconciles Beijing November to 119750, not 10950', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-11-19T04:00:00Z') });
  const home = mkdtempSync(join(tmpdir(), 'yunshu-brief-tz-'));
  const store = new Store(home);
  try {
    store.exec("INSERT INTO entities(id,type,label,created_at,updated_at) VALUES('ent_test','org','Test','2026-11-01','2026-11-01')");
    for (const [index, [amount, date]] of [[108800, '2026-10-31T19:12:44.000Z'], [10000, '2026-11-02T00:00:00Z'], [950, '2026-11-03T00:00:00Z']].entries()) {
      store.record({ type: 'charge', subject: 'ent_test', amountMinor: amount, currency: 'CNY', occurredAt: date, sourceConnector: 'test', idempotencyKey: `tz-${index}` });
    }
    assert.equal(compileBrief(store).numbers.spendMonthlyConfirmed, 119750);
  } finally { store.close(); rmSync(home, { recursive: true, force: true }); }
});

test('monthly view failure stays null instead of falling back to UTC string prefixes', () => {
  const brief = compileBrief({ connectorHealth: () => [], search: () => [{ type: 'charge', status: 'confirmed', currency: 'CNY', amount_minor: 108800, occurred_at: '2026-10-31T19:12:44.000Z' }] });
  assert.equal(brief.numbers.spendMonthlyConfirmed, null);
  assert.ok(brief.gaps.some((gap) => gap.reason === 'monthly_view_unavailable'));
});
