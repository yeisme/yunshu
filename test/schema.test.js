import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { Store } from '../lib/store.js';

function fixture(t, legacy = false) {
  const home = mkdtempSync(join(tmpdir(), 'yunshu-schema-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  if (legacy) {
    const old = new DatabaseSync(join(home, 'yunshu.db'));
    const spec = readFileSync(new URL('../spec/store.draft.sql', import.meta.url), 'utf8');
    for (const name of ['meta', 'entities', 'events', 'actions', 'connector_state']) {
      const definition = spec.match(new RegExp(`CREATE TABLE ${name} \\([\\s\\S]*?\\n\\);`))[0];
      old.exec(definition);
    }
    old.exec("INSERT INTO meta VALUES('schema_version','1')");
    old.exec("INSERT INTO entities(id,type,label,created_at,updated_at) VALUES('ent_legacy','org','preserved','2026-11-01','2026-11-01')");
    assert.equal(old.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table'").get().n, 5);
    old.close();
  }
  const store = new Store(home);
  const db = new DatabaseSync(store.dbPath);
  db.exec('PRAGMA foreign_keys=ON');
  t.after(() => { db.close(); store.close(); });
  return { home, store, db };
}

function counts(db) {
  return Object.fromEntries(db.prepare("SELECT type, COUNT(*) AS n FROM sqlite_master WHERE type IN ('table','view','trigger') AND name NOT LIKE 'sqlite_%' GROUP BY type").all().map((row) => [row.type, row.n]));
}
function seed(store) {
  store.exec("INSERT INTO entities(id,type,label,created_at,updated_at) VALUES('ent_test','org','Test','2026-11-01','2026-11-01')");
  return store.record({ type: 'charge', subject: 'ent_test', occurredAt: '2026-10-31T19:12:44.000Z', amountMinor: 108800, currency: 'CNY', sourceConnector: 'test', idempotencyKey: 'boundary' });
}

test('new database contains 10 tables, 7 views and 3 triggers', (t) => {
  const { db, store } = fixture(t);
  assert.deepEqual(counts(db), { table: 10, trigger: 3, view: 7 });
  assert.equal(store.schemaVersion(), 3);
});

test('legacy five-table database upgrades idempotently and preserves rows', (t) => {
  const { db, store, home } = fixture(t, true);
  assert.deepEqual(counts(db), { table: 10, trigger: 3, view: 7 });
  assert.equal(db.prepare("SELECT label FROM entities WHERE id='ent_legacy'").get().label, 'preserved');
  const reopened = new Store(home);
  try { assert.equal(reopened.schemaVersion(), store.schemaVersion()); } finally { reopened.close(); }
  assert.deepEqual(counts(db), { table: 10, trigger: 3, view: 7 });
});

test('append-only trigger refuses event UPDATE', (t) => {
  const { store, db } = fixture(t);
  const { id } = seed(store);
  assert.throws(() => db.prepare('UPDATE events SET amount_minor=1 WHERE id=?').run(id), /append-only/);
});

test('append-only trigger refuses event DELETE', (t) => {
  const { store, db } = fixture(t);
  const { id } = seed(store);
  assert.throws(() => db.prepare('DELETE FROM events WHERE id=?').run(id), /append-only/);
});

test('amount requires currency even when application validation is bypassed', (t) => {
  const { store, db } = fixture(t);
  seed(store);
  assert.throws(() => db.exec(`INSERT INTO events(id,type,subject,occurred_at,ts_ms,recorded_at,status,amount_minor,source_connector,confidence)
    VALUES('evt_bad','charge','ent_test','2026-11-02T00:00:00Z',1793577600000,'2026-11-02T00:00:00Z','confirmed',100,'test','verified')`), /requires currency/);
});

test('Beijing November includes UTC October boundary: exact reconciliation 119750 cents', (t) => {
  const { store, db } = fixture(t);
  seed(store);
  for (const [amount, date, key] of [[10000, '2026-11-02T00:00:00Z', 'two'], [950, '2026-11-03T00:00:00Z', 'three']]) {
    store.record({ type: 'charge', subject: 'ent_test', occurredAt: date, amountMinor: amount, currency: 'CNY', sourceConnector: 'test', idempotencyKey: key });
  }
  assert.equal(db.prepare("SELECT total_minor FROM v_monthly_spend WHERE month='2026-11' AND currency='CNY'").get().total_minor, 119750);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM v_monthly_spend WHERE month='2026-10'").get().n, 0);
});

test('upgrade replaces an existing UTC month view', (t) => {
  const { store, db, home } = fixture(t);
  seed(store);
  db.exec("DROP VIEW v_monthly_spend; CREATE VIEW v_monthly_spend AS SELECT '2026-10' AS month, currency, SUM(amount_minor) AS total_minor FROM events GROUP BY currency; UPDATE meta SET value='1' WHERE key='schema_version'");
  const upgraded = new Store(home);
  try {
    assert.equal(db.prepare('SELECT month FROM v_monthly_spend').get().month, '2026-11');
  } finally { upgraded.close(); }
});
