import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildEventCard, buildOracleCard } from '../connectors/feishu/card.js';
import { choose, parseReply } from '../connectors/feishu/commands.js';
import { sendCard } from '../connectors/feishu/send.js';

function markdownTexts(card) {
  return card.body.elements.filter((item) => item.tag === 'markdown').map((item) => item.content);
}

function buttons(card) {
  return card.body.elements.flatMap((item) => item.columns ?? []).flatMap((column) => column.elements ?? []);
}

function envFixture() {
  const dir = mkdtempSync(join(tmpdir(), 'yunshu-feishu-'));
  const path = join(dir, '.env');
  writeFileSync(path, 'FEISHU_APP_ID=test-app\nFEISHU_APP_SECRET=test-secret\n');
  return { path, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test('oracle is a Card 2.0 value with five bounded sections and fallback commands', () => {
  const card = buildOracleCard({
    date: '2026-11-19',
    yesterday: '昨'.repeat(80),
    today: ['今'.repeat(80), '二'.repeat(80), '三'.repeat(80)],
    risk: '险'.repeat(80),
    decision: '决'.repeat(80),
    freshness: '新'.repeat(80),
  });
  assert.equal(card.schema, '2.0');
  const texts = markdownTexts(card);
  assert.ok(texts.includes('昨'.repeat(40)));
  assert.ok(texts.includes('险'.repeat(50)));
  assert.ok(texts.includes('决'.repeat(45)));
  assert.ok(texts.includes('新'.repeat(30)));
  assert.equal(texts.filter((text) => text.startsWith('今') || text.startsWith('二') || text.startsWith('三')).every((text) => text.length <= 40), true);
  assert.match(texts.at(-1), /回复 1 确认/);
  assert.equal(buttons(card).length, 3);
});

test('card builders are pure and event cards include both button and text paths', () => {
  const input = { title: '重启服务', consequence: '服务将短暂中断', impact: '一个节点', actionId: 'act_123' };
  const before = JSON.stringify(input);
  const card = buildEventCard(input);
  assert.equal(JSON.stringify(input), before);
  assert.equal(card.schema, '2.0');
  assert.match(markdownTexts(card).at(-1), /回复 ok 批准/);
  assert.equal(buttons(card).length, 3);
});

test('parseReply maps numeric and word fallbacks', () => {
  assert.deepEqual(parseReply('1'), { verb: 'approve' });
  assert.deepEqual(parseReply('2'), { verb: 'reject' });
  assert.deepEqual(parseReply(' OK '), { verb: 'approve' });
  assert.deepEqual(parseReply('no'), { verb: 'reject' });
});

test('parseReply maps explicit action ids and does not guess', () => {
  assert.deepEqual(parseReply('/approve act_abc123'), { verb: 'approve', actionId: 'act_abc123' });
  assert.deepEqual(parseReply('/reject act_abc123'), { verb: 'reject', actionId: 'act_abc123' });
  assert.deepEqual(parseReply('/choose act_abc123 2'), { verb: 'choose', actionId: 'act_abc123', option: 2 });
  assert.deepEqual(parseReply('please approve this'), { verb: 'unknown' });
  assert.deepEqual(parseReply('/approve evt_not_an_action'), { verb: 'unknown' });
});

test('choose only selects explicitly configured values', () => {
  assert.equal(choose('1', { approve: 'yes' }), 'yes');
  assert.deepEqual(choose('/reject act_a', { reject: 'no' }), 'no');
  assert.deepEqual(choose('maybe', { approve: 'yes' }), { verb: 'unknown' });
});

test('sendCard dryRun returns an interactive payload without fetch', async () => {
  let calls = 0;
  const card = buildEventCard({ actionId: 'act_dry' });
  const payload = await sendCard('oc_chat', card, { dryRun: true, fetch: async () => { calls += 1; } });
  assert.equal(calls, 0);
  assert.equal(payload.receive_id, 'oc_chat');
  assert.equal(payload.msg_type, 'interactive');
  assert.deepEqual(JSON.parse(payload.content), card);
});

test('sendCard exchanges a token then sends the message', async () => {
  const fixture = envFixture();
  try {
    const requests = [];
    const result = await sendCard('oc_chat', { schema: '2.0' }, {
      envPath: fixture.path,
      fetch: async (url, options) => {
        requests.push({ url, options });
        if (requests.length === 1) return new Response(JSON.stringify({ code: 0, tenant_access_token: 'token-for-test' }), { status: 200 });
        return new Response(JSON.stringify({ code: 0, data: { message_id: 'om_1' } }), { status: 200 });
      },
    });
    assert.deepEqual(result, { message_id: 'om_1' });
    assert.equal(requests.length, 2);
    assert.match(requests[0].url, /tenant_access_token\/internal$/);
    assert.match(requests[1].url, /messages\?receive_id_type=chat_id$/);
    assert.match(requests[1].options.headers.authorization, /^Bearer /);
  } finally {
    fixture.cleanup();
  }
});

test('sendCard sanitizes rate limits and network failures', async () => {
  const fixture = envFixture();
  try {
    await assert.rejects(
      sendCard('oc_chat', {}, { envPath: fixture.path, fetch: async () => new Response('', { status: 429 }) }),
      (error) => error.code === 'rate_limited' && error.message === 'rate_limited',
    );
    await assert.rejects(
      sendCard('oc_chat', {}, { envPath: fixture.path, fetch: async () => { throw new Error('provider secret'); } }),
      (error) => error.code === 'network_error' && error.message === 'network_error',
    );
  } finally {
    fixture.cleanup();
  }
});
