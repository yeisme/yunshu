import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Store } from '../lib/store.js';
import { createInboxConsumer, INBOX_TICK_MS, startInboxTick } from '../lib/inbox.js';
import { registerRoutes } from '../lib/http.js';

const csv = 'date,amount,direction,merchant,currency\n2026-11-01T03:12:44+08:00,12.34,expense,Test,CNY\n';
function fixture(t, overrides = {}) {
  const home = mkdtempSync(join(tmpdir(), 'yunshu-inbox-test-'));
  const store = new Store(home);
  mkdirSync(join(home, 'inbox'));
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  return { home, store, consumer: createInboxConsumer({ store, home, ...overrides }), put: (name, value = csv) => writeFileSync(join(home, 'inbox', name), value) };
}
function failedError(home, name) { return JSON.parse(readFileSync(join(home, 'inbox', 'failed', `${name}.error.json`), 'utf8')); }

test('normal CSV ingests and moves to done', (t) => {
  const { home, store, consumer, put } = fixture(t);
  put('bill.csv');
  assert.equal(consumer.scanOnce().ingested, 1);
  assert.equal(store.countEvents(), 1);
  assert.equal(existsSync(join(home, 'inbox', 'bill.csv')), false);
  assert.match(readdirSync(join(home, 'inbox', 'done'))[0], /^bill\..+\.csv$/);
});
test('rescan is empty and identical reupload dedupes events', (t) => {
  const { store, consumer, put } = fixture(t);
  put('bill.csv'); consumer.scanOnce();
  assert.equal(consumer.scanOnce().scanned, 0);
  put('bill.csv');
  const result = consumer.scanOnce();
  assert.equal(result.deduped, 1);
  assert.equal(result.ingested, 0);
  assert.equal(store.countEvents(), 1);
});
test('missing header preserves upload under failed with diagnostic', (t) => {
  const { home, consumer, put } = fixture(t);
  put('bad.csv', 'one\ntwo\nthree\nfour\nfive\nsix');
  assert.equal(consumer.scanOnce().failed, 1);
  assert.equal(readFileSync(join(home, 'inbox/failed/bad.csv'), 'utf8'), 'one\ntwo\nthree\nfour\nfive\nsix');
  const error = failedError(home, 'bad.csv');
  assert.equal(error.reason, 'header_not_found');
  assert.equal(error.preview.length, 5);
  assert.ok(error.at);
});
test('empty upload goes to failed with empty_file', (t) => {
  const { home, consumer, put } = fixture(t);
  put('empty.csv', ''); consumer.scanOnce();
  assert.equal(failedError(home, 'empty.csv').reason, 'empty_file');
});
test('non CSV is ignored and logged through recordJobRun', (t) => {
  const logs = [];
  const { home, put, consumer } = fixture(t, { store: { recordJobRun: (...args) => logs.push(args) } });
  put('notes.txt', 'leave me');
  assert.equal(consumer.scanOnce().scanned, 0);
  assert.equal(readFileSync(join(home, 'inbox/notes.txt'), 'utf8'), 'leave me');
  assert.ok(logs.some(([job, detail]) => job === 'inbox' && detail.status === 'ignored'));
});
test('multiple files processed in one scan', (t) => {
  const { consumer, put } = fixture(t);
  put('a.csv'); put('b.csv', csv.replace('12.34', '56.78'));
  const result = consumer.scanOnce();
  assert.equal(result.scanned, 2);
  assert.equal(result.ingested, 2);
});
test('done directory created on demand', (t) => {
  const { home, consumer, put } = fixture(t);
  assert.equal(existsSync(join(home, 'inbox/done')), false);
  put('bill.csv'); consumer.scanOnce();
  assert.equal(existsSync(join(home, 'inbox/done')), true);
});
test('mixed scan counts files separately from inserted/deduped rows', (t) => {
  const { consumer, put } = fixture(t);
  put('a.csv'); put('b.csv'); put('bad.csv', 'bad'); put('note.txt', 'keep');
  const { details, ...counts } = consumer.scanOnce();
  assert.deepEqual(counts, { scanned: 3, ingested: 1, deduped: 1, failed: 1 });
  assert.equal(details.length, 3);
});
test('unknown encoding is quarantined as encoding_unknown', (t) => {
  const { home, consumer, put } = fixture(t);
  put('invalid.csv', Buffer.from([0xff])); consumer.scanOnce();
  assert.equal(failedError(home, 'invalid.csv').reason, 'encoding_unknown');
});
test('failed filename collisions preserve both original files and errors', (t) => {
  const { home, consumer, put } = fixture(t);
  put('bad.csv', 'first'); consumer.scanOnce();
  put('bad.csv', 'second'); consumer.scanOnce();
  assert.equal(readFileSync(join(home, 'inbox/failed/bad.csv'), 'utf8'), 'first');
  const subdir = readdirSync(join(home, 'inbox/failed'), { withFileTypes: true }).find((entry) => entry.isDirectory());
  assert.equal(readFileSync(join(home, 'inbox/failed', subdir.name, 'bad.csv'), 'utf8'), 'second');
});
test('ingest failure preserves file in failed and no partial events', (t) => {
  const { home, consumer, store, put } = fixture(t);
  put('currency.csv', csv.replace(',currency', '').replace(',CNY', ''));
  assert.equal(consumer.scanOnce().failed, 1);
  assert.equal(store.countEvents(), 0);
  assert.equal(failedError(home, 'currency.csv').reason, 'ingest_failed');
});
test('five-minute silent tick cleans up its interval on disposal', (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  let scans = 0;
  const dispose = startInboxTick({ scanOnce: () => { scans += 1; } }, {});
  t.mock.timers.tick(INBOX_TICK_MS);
  assert.equal(scans, 1);
  dispose(); t.mock.timers.tick(INBOX_TICK_MS);
  assert.equal(scans, 1);
});
test('manual route authenticates before scanning and only accepts POST', async () => {
  const routes = [];
  let scans = 0, rejection = 401;
  registerRoutes({ webServer: { register: (route) => { routes.push(route); return () => {}; } }, connection: { requestRejection: () => rejection } }, {
    service: { inbox: { scanOnce: () => { scans += 1; return { scanned: 1 }; } } }, allowedHosts: [],
  });
  const route = routes.find((entry) => entry.path.endsWith('/inbox/scan'));
  const response = { setHeader() {}, end(body) { this.body = body; } };
  await route.handler({ method: 'POST', headers: {} }, response);
  assert.equal(response.statusCode, 401); assert.equal(scans, 0);
  rejection = undefined;
  await route.handler({ method: 'GET', headers: {} }, response);
  assert.equal(response.statusCode, 405); assert.equal(scans, 0);
  await route.handler({ method: 'POST', headers: { origin: 'https://evil.invalid', host: 'localhost' } }, response);
  assert.equal(response.statusCode, 403); assert.equal(scans, 0);
  await route.handler({ method: 'POST', headers: {} }, response);
  assert.equal(response.statusCode, 200); assert.deepEqual(JSON.parse(response.body), { scanned: 1 });
});
