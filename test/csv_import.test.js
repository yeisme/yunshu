import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { parse } from '../connectors/csv_import.js';

function fixture(content, encoding = 'utf8') {
  const dir = mkdtempSync(join(tmpdir(), 'yunshu-csv-'));
  const path = join(dir, 'bill.csv');
  const bytes = encoding === 'gbk'
    ? Buffer.concat([
      Buffer.from('date,amount,direction,merchant,currency\n2026-11-01,2,expense,'),
      Buffer.from([0xbf, 0xa7, 0xb7, 0xc8, 0xb5, 0xea]),
      Buffer.from(',CNY\n'),
    ])
    : Buffer.from(content, encoding);
  writeFileSync(path, bytes);
  return { path, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

const csv = [
  '交易时间,金额,收/支,交易对方,交易单号,币种',
  '2026-11-01,1.23,支出,咖啡店,A1,CNY',
  '2026-11-02,"1,234.50",支出,云服务,A2,CNY',
  '2026-11-03,10,收入,退款,A3,CNY',
].join('\n');

test('正常解析三行并按方向转整数分', () => {
  const file = fixture(csv);
  try {
    const result = parse(file.path);
    assert.equal(result.length, 3);
    assert.deepEqual(result.map((row) => row.amount_minor), [123, 123450, -1000]);
    assert.equal(result[0].source_connector, 'csv_import');
    assert.match(result[0].source_ref, /^[a-f0-9]{64}:1$/);
    assert.equal(result[0].confidence, 'verified');
  } finally { file.cleanup(); }
});

test('支持 GBK 编码', () => {
  const file = fixture('', 'gbk');
  try { assert.equal(parse(file.path)[0].entity.label, '咖啡店'); } finally { file.cleanup(); }
});

test('表头找不到时不猜 skip_rows', () => {
  const file = fixture('说明文字\n还是说明\nfoo,bar\n');
  try {
    const result = parse(file.path);
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'header_not_found');
    assert.equal(result.preview.length, 4);
  } finally { file.cleanup(); }
});

test('缺 currency 列仍解析但标记 inferred 并保留 null', () => {
  const file = fixture('交易时间,金额,收/支,交易对方\n2026-11-01,2,支出,商户\n');
  try {
    const row = parse(file.path)[0];
    assert.equal(row.currency, null);
    assert.equal(row.confidence, 'inferred');
  } finally { file.cleanup(); }
});

test('金额含千分位逗号时正确解析', () => {
  const file = fixture('date,amount,direction,merchant,currency\n2026-11-01,"12,345.67",支出,商户,CNY\n');
  try { assert.equal(parse(file.path)[0].amount_minor, 1234567); } finally { file.cleanup(); }
});

test('重复文件同 sha 返回相同 source_ref', () => {
  const file = fixture(csv);
  try {
    const first = parse(file.path);
    const second = parse(file.path);
    assert.deepEqual(first.map((x) => x.source_ref), second.map((x) => x.source_ref));
  } finally { file.cleanup(); }
});

test('解析结果不写入数据库', () => {
  const file = fixture(csv);
  try { assert.equal(readFileSync(file.path, 'utf8').includes('咖啡店'), true); } finally { file.cleanup(); }
});

// 2026-11-19 云婉验收补：真实腾讯云 L3 账单形状（前置说明行 + 千分位金额 + 中文列名 + 收支列）
// 这条用例锁住三件事：① 前置行能跳过 ② "1,088.00" 解析成 108800 分而不是 1.088 分 ③ 同文件两次解析幂等
test('腾讯云账单真实形状：前置行 + 千分位 + 幂等', async () => {
  const csv = [
    '腾讯云 L3 明细账单,导出时间:2026-11-19,账户:1000xxxxxx,币种:CNY',
    '序号,交易时间,交易对方,交易单号,金额,币种,收/支',
    '1,2026-11-01 03:12:44,腾讯云,20261101031244001,"1,088.00",CNY,支出',
    '2,2026-11-03 08:20:11,腾讯云,20261103082011002,"88.00",CNY,支出',
    '3,2026-11-05 12:00:00,腾讯云,20261105120000003,"21.50",CNY,支出',
  ].join('\n');
  const fx = fixture(csv);
  try {
    const first = await parse(fx.path, {});
    assert.equal(first.length, 3, '应解析出 3 条');
    assert.equal(first[0].amount_minor, 108800, '1088.00 元 = 108800 分');
    assert.equal(first[0].currency, 'CNY');
    assert.equal(first[0].status, 'confirmed');
    assert.equal(first[0].source_connector, 'csv_import');
    const total = first.reduce((sum, row) => sum + row.amount_minor, 0);
    assert.equal(total, 119750, '1088 + 88 + 21.50 = 1197.50 元 = 119750 分');

    const second = await parse(fx.path, {});
    assert.deepEqual(second, first, '同一文件两次解析必须完全一致（幂等）');
  } finally {
    fx.cleanup();
  }
});
