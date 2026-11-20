import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { compileBrief } from '../lib/brief.js';
import { registerRoutes } from '../lib/http.js';
import { Store } from '../lib/store.js';

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'yunshu-brief-recent-'));
  const store = new Store(home);
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  return store;
}

function seedEntity(store) {
  store.exec("INSERT INTO entities(id,type,label,created_at,updated_at) VALUES ('ent_shop','org','Shop','2026-10-01','2026-10-01')");
}

function record(store, idempotencyKey, occurredAt, overrides = {}) {
  return store.record({
    type: 'charge', subject: 'ent_shop', occurredAt, sourceConnector: 'test',
    idempotencyKey, amountMinor: 199, currency: 'CNY', ...overrides,
  }).id;
}

function recent(store, options = {}) {
  return compileBrief(store, { sections: ['recent'], ...options });
}

test('recent sorts by instant across mixed offsets, ties by ID, and caps full at five and lite at two', (t) => {
  const store = fixture(t);
  seedEntity(store);
  const newest = record(store, 'newest', '2026-11-04T01:00:00Z');
  const olderSameDay = record(store, 'older-offset', '2026-11-04T08:30:00+08:00');
  const tied = record(store, 'tie', '2026-11-03T20:00:00-05:00');
  const november = record(store, 'nov', '2026-11-01T00:01:00+08:00');
  const october = record(store, 'oct', '2026-10-31T23:59:00+08:00');
  record(store, 'sixth', '2026-10-28T00:00:00Z');
  const firstTwo = [newest, tied].sort().reverse();
  const full = recent(store, { window: 'today', detail: 'full' });
  assert.deepEqual(Object.keys(full.sections), ['recent']);
  assert.deepEqual(full.sections.recent.map(({ ref }) => ref), [...firstTwo, olderSameDay, november, october]);
  assert.deepEqual(full.sections.recent.slice(0, 3).map(({ occurredAt }) => occurredAt), [
    '2026-11-04T09:00:00+08:00', '2026-11-04T09:00:00+08:00', '2026-11-04T08:30:00+08:00',
  ]);
  assert.deepEqual(recent(store).sections.recent.map(({ ref }) => ref), firstTwo);
});

test('recent excludes a future confirmed event from the recent ledger', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-11-20T04:00:00Z') });
  const store = fixture(t);
  seedEntity(store);
  const current = record(store, 'current', '2026-11-19T00:00:00Z');
  const future = record(store, 'future', '2026-12-20T04:00:00Z', { amountMinor: 6600 });

  const refs = recent(store, { detail: 'full' }).sections.recent.map(({ ref }) => ref);
  assert.deepEqual(refs, [current]);
  assert.equal(refs.includes(future), false, '未来事件不应进入 recent');
});

test('recent includes an event exactly at now because the upper bound is inclusive', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-11-20T04:00:00Z') });
  const store = fixture(t);
  seedEntity(store);
  const atNow = record(store, 'at-now', '2026-11-20T04:00:00Z', { amountMinor: 6600 });
  const earlier = record(store, 'earlier', '2026-11-19T04:00:00Z');

  // 选择 <= now：恰好现在发生的已确认事件属于“截至现在”的最近入账。
  assert.deepEqual(recent(store, { detail: 'full' }).sections.recent.map(({ ref }) => ref), [atNow, earlier]);
});

test('recent retains actual IDs, signed minor units, and the exact row shape', (t) => {
  const store = fixture(t);
  seedEntity(store);
  const out = record(store, 'out', '2026-11-01T08:00:00+08:00', {
    amountMinor: 12345, confidence: 'verified',
    payload: { merchant: 'Bookshop', label: 'Books', plan: 'Ignored', category: 'reading', direction: '支出' },
  });
  const incoming = record(store, 'in', '2026-11-02T00:00:00Z', {
    type: 'refund', amountMinor: -129, currency: 'USD', payload: { plan: 'Annual' },
  });
  const explicit = record(store, 'direction', '2026-11-03T00:00:00Z', {
    amountMinor: 7, payload: { direction: ' IN ' },
  });
  assert.deepEqual(recent(store, { detail: 'full' }).sections.recent, [
    { ref: explicit, occurredAt: '2026-11-03T08:00:00+08:00', merchant: 'Shop', label: null, amountMinor: 7, currency: 'CNY', direction: 'in', status: 'confirmed', confidence: 'asserted', category: null },
    { ref: incoming, occurredAt: '2026-11-02T08:00:00+08:00', merchant: 'Shop', label: 'Annual', amountMinor: -129, currency: 'USD', direction: 'in', status: 'confirmed', confidence: 'asserted', category: null },
    { ref: out, occurredAt: '2026-11-01T08:00:00+08:00', merchant: 'Bookshop', label: 'Books', amountMinor: 12345, currency: 'CNY', direction: 'out', status: 'confirmed', confidence: 'verified', category: 'reading' },
  ]);
});

test('recent excludes ineligible ledger rows; pending includes real disputed refs and open conflicts', (t) => {
  const store = fixture(t);
  seedEntity(store);
  const eligible = record(store, 'eligible', '2026-11-01T00:00:00Z');
  const latest = '2026-11-19T00:00:00Z';
  const disputed = record(store, 'disputed', latest, { status: 'disputed', confidence: 'inferred' });
  const assertedDispute = record(store, 'asserted-dispute', '2026-11-18T00:00:00Z', { status: 'disputed' });
  for (const status of ['scheduled', 'estimated', 'reversed']) record(store, status, latest, { status });
  record(store, 'inferred', latest, { confidence: 'inferred' });
  record(store, 'no-money', latest, { type: 'note', amountMinor: null, currency: null });
  record(store, 'fraction', latest, { amountMinor: 1.5 });
  store.exec(`INSERT INTO conflicts(id,target_kind,target_id,field,observed_values,state,created_at,updated_at)
              VALUES ('cfl_open','event','${eligible}','amount_minor','[]','open','2026-11-01','2026-11-01'),
                     ('cfl_closed','event','${eligible}','amount_minor','[]','resolved','2026-11-02','2026-11-02')`);
  const brief = compileBrief(store, { sections: ['recent', 'pending'], detail: 'full' });
  assert.deepEqual(brief.sections.recent.map(({ ref }) => ref), [eligible]);
  assert.deepEqual(brief.sections.pending.map(({ ref }) => ref), ['cfl_open', disputed, assertedDispute]);
  assert.equal(brief.sections.pending[1].confidence, 'inferred');
  assert.equal(brief.sections.pending[2].confidence, 'asserted');
  assert.equal(brief.numbers.pendingConfirmCount, 1);
  assert.equal(brief.numbers.pendingConflictCount, 1);
});

test('pending keeps the total to eight, with open conflicts before the newest disputes', (t) => {
  const store = fixture(t);
  seedEntity(store);
  for (let i = 1; i <= 6; i += 1) {
    store.exec(`INSERT INTO conflicts(id,target_kind,target_id,field,observed_values,created_at,updated_at)
                VALUES ('cfl_${i}','entity','ent_shop','label','[]','2026-11-01','2026-11-01')`);
  }
  record(store, 'oldest', '2026-11-01T00:00:00Z', { status: 'disputed' });
  const second = record(store, 'second', '2026-11-02T00:00:00Z', { status: 'disputed' });
  const first = record(store, 'first', '2026-11-03T00:00:00Z', { status: 'disputed' });
  const { sections } = compileBrief(store, { sections: ['pending'], detail: 'full' });
  assert.deepEqual(sections.pending.map(({ ref }) => ref), ['cfl_6', 'cfl_5', 'cfl_4', 'cfl_3', 'cfl_2', 'cfl_1', first, second]);
});

test('UTC month-edge recent timestamp agrees with Beijing November spend from the view', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-11-19T04:00:00Z') });
  const store = fixture(t);
  seedEntity(store);
  const edge = record(store, 'nov-edge', '2026-10-31T19:12:44Z', { amountMinor: 108800 });
  record(store, 'oct', '2026-10-31T15:00:00Z', { amountMinor: 200 });
  const brief = recent(store, { window: 'month' });
  const row = brief.sections.recent[0];
  assert.equal(row.ref, edge);
  assert.equal(row.occurredAt, '2026-11-01T03:12:44+08:00');
  const db = new DatabaseSync(store.dbPath, { readOnly: true });
  try {
    const november = db.prepare("SELECT total_minor FROM v_monthly_spend WHERE month = ? AND currency = 'CNY'").get(row.occurredAt.slice(0, 7));
    assert.equal(brief.numbers.spendMonthlyConfirmed, november.total_minor);
  } finally { db.close(); }
  assert.equal(brief.numbers.spendMonthlyConfirmed, 108800);
  assert.equal(brief.numbers.spendMonthlyConfirmed, row.amountMinor);
  assert.equal(brief.numbers.spendMonthlyPrev, 200);
});

test('empty Store returns a default recent array with no recent gap', (t) => {
  const brief = compileBrief(fixture(t));
  assert.deepEqual(brief.sections.recent, []);
  assert.equal(brief.gaps.some(({ section }) => section === 'recent'), false);
  assert.equal(brief.budget.truncated, false);
});

test('failed recent query returns null and a recent gap, not an empty ledger', () => {
  const store = { db: { prepare() { throw new Error('database unavailable'); } } };
  const brief = recent(store);
  assert.equal(brief.sections.recent, null);
  assert.deepEqual(brief.gaps.find(({ section }) => section === 'recent'), {
    section: 'recent', ruleId: 'rule_recent_v1', reason: 'query_failed',
  });
  assert.equal(brief.budget.truncated, false);
});

test('recent section budget removes whole oldest rows without an envelope trim gap', (t) => {
  const store = fixture(t);
  seedEntity(store);
  const merchant = '长'.repeat(350);
  const label = '描述'.repeat(110);
  const category = 'category'.repeat(8);
  const latest = record(store, 'latest', '2026-11-04T00:00:00Z', { payload: { merchant, label, category } });
  record(store, 'older', '2026-11-02T00:00:00Z', { payload: { merchant, label, category } });
  record(store, 'oldest', '2026-11-01T00:00:00Z');
  const brief = compileBrief(store, { detail: 'full' });
  assert.deepEqual(brief.sections.recent.map(({ ref }) => ref), [latest]);
  assert.deepEqual(brief.sections.recent.map((row) => [row.merchant, row.label, row.category]), [[merchant, label, category]]);
  assert.ok(JSON.stringify({ recent: brief.sections.recent }).length / 4 <= 300);
  assert.equal(brief.budget.truncated, true);
  assert.deepEqual(brief.gaps, [{ section: 'recent', ruleId: 'rule_recent_v1', reason: 'trimmed_to_300' }]);
});

test('recent cap counts the section name and drops even the last row if it cannot fit', (t) => {
  const store = fixture(t);
  seedEntity(store);
  const date = '2026-11-04T00:00:00Z';
  record(store, 'sizing', date, { payload: { merchant: 'A' } });
  const [row] = recent(store).sections.recent;
  // Each extra plain ASCII character increases the JSON estimate by 1/4.
  const merchant = 'A'.repeat(1 + 1200 - JSON.stringify([row]).length);
  record(store, 'oversize', '2026-11-05T00:00:00Z', { payload: { merchant } });
  const brief = recent(store, { window: 'week' });
  assert.deepEqual(brief.sections.recent, []);
  assert.equal(brief.budget.truncated, true);
  assert.deepEqual(brief.gaps.map(({ reason }) => reason), ['trimmed_to_300']);
});

test('GET /brief accepts sections=recent and detail=full in the existing response envelope', async (t) => {
  const store = fixture(t);
  seedEntity(store);
  const refs = [1, 2, 3].map((day) => record(store, `http-${day}`, `2026-11-0${day}T00:00:00Z`));
  const routes = new Map();
  const dispose = registerRoutes({
    webServer: { register(route) { routes.set(route.path, route.handler); return () => {}; } },
    connection: { requestRejection: () => undefined },
  }, { service: { store } });
  t.after(dispose);
  const response = { setHeader() {}, end(body) { this.body = JSON.parse(body); } };
  await routes.get('/plugin/yunshu/brief')({
    method: 'GET', url: '/plugin/yunshu/brief?sections=recent&detail=full', headers: {},
  }, response);
  assert.equal(response.statusCode, 200);
  assert.equal(response.body.ok, true);
  assert.deepEqual(Object.keys(response.body.data.brief.sections), ['recent']);
  assert.deepEqual(response.body.data.brief.sections.recent.map(({ ref }) => ref), refs.reverse());
});
