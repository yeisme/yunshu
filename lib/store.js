// 云枢存储层（M0 宿主骨架）
// 依据：docs/01-architecture.md §3（存储布局）、spec/store.draft.sql（DDL 草案）
//
// M0 只验机制，不实现业务口径：
//   - 用 node:sqlite 的 DatabaseSync 建库
//   - 开启 WAL、foreign_keys
//   - 幂等迁移（按 schema_version 递增，只前进不回退）
//   - record / search 的最小实现：够跑通「append-only」「幂等去重」「金额缺币种被拒」三条不变式
//
// 不变式的三道防线（缺一不可）：
//   1) DDL 触发器（trg_events_no_update / trg_events_no_delete /
//      trg_amount_currency）——数据库层兜底，绕过应用层也拦得住
//   2) 唯一索引 ux_evt_idem —— 幂等键去重
//   3) 应用层先查后写 + 唯一约束冲突时回查 —— 并发下返回既有记录

import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/** 完整 DDL 的运行时快照；版本 3 统一 confirmed charge 的日周月统计视图。 */
const SCHEMA_VERSION = 3;

/** 取 ISO8601 带偏移的本地时间（架构 §3：时间一律 TEXT + 偏移）。 */
export function isoNow(date = new Date()) {
  const pad = (n, w = 2) => String(Math.abs(n)).padStart(w, '0');
  const off = -date.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  const local = new Date(date.getTime() + off * 60_000);
  const ymd = `${local.getUTCFullYear()}-${pad(local.getUTCMonth() + 1)}-${pad(local.getUTCDate())}`;
  const hms = `${pad(local.getUTCHours())}:${pad(local.getUTCMinutes())}:${pad(local.getUTCSeconds())}`;
  return `${ymd}T${hms}${sign}${pad(Math.trunc(Math.abs(off) / 60))}:${pad(Math.abs(off) % 60)}`;
}

/** ULID 风格排序键（不引入依赖：时间戳 + 随机，26 位 Crockford base32）。 */
export function newId(prefix) {
  const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  const encode = (n, len) => {
    let out = '';
    for (let i = 0; i < len; i += 1) {
      out = ALPHABET[n % 32] + out;
      n = Math.floor(n / 32);
    }
    return out;
  };
  const time = encode(Date.now(), 10);
  const rand = Array.from({ length: 16 }, () =>
    ALPHABET[Math.floor(Math.random() * 32)],
  ).join('');
  return `${prefix}_${time}${rand}`;
}

/**
 * 云枢 SQLite 存储。
 * 同步 API（DatabaseSync）：单用户单进程、毫秒级查询，架构 §3 明确接受。
 */
export class Store {
  #db;
  #dbPath;

  constructor(home) {
    mkdirSync(home, { recursive: true });
    this.#dbPath = join(home, 'yunshu.db');
    this.#db = new DatabaseSync(this.#dbPath);
    // WAL：崩溃后可从 WAL 恢复（架构 §2/§3）
    this.#db.exec('PRAGMA journal_mode = WAL;');
    this.#db.exec('PRAGMA foreign_keys = ON;');
    this.#db.exec('PRAGMA busy_timeout = 5000;');
    this.#migrate();
  }

  get dbPath() {
    return this.#dbPath;
  }

  /** 幂等执行完整 DDL；缺失对象可自修复，统计视图在 v3 事务内替换。 */
  #migrate() {
    const schema = readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');
    const hasMeta = this.#db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'meta'").get();
    const current = hasMeta ? Number(this.#db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get()?.value || 0) : 0;
    if (current > SCHEMA_VERSION) throw new Error(`yunshu: unsupported schema version ${current}`);
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      if (current < SCHEMA_VERSION) this.#db.exec('DROP VIEW IF EXISTS v_monthly_spend');
      this.#db.exec(schema);
      this.#db.prepare(
        "INSERT INTO meta(key,value) VALUES('schema_version',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
      ).run(String(SCHEMA_VERSION));
      if (current < SCHEMA_VERSION) {
        this.#db.prepare(
          "INSERT INTO meta(key,value) VALUES('last_migrate',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        ).run(isoNow());
      }
      this.#db.exec('COMMIT');
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw new Error(`yunshu schema migration failed: ${error.message}`, { cause: error });
    }
    return SCHEMA_VERSION;
  }

  /** 当前 schema_version。 */
  schemaVersion() {
    const row = this.#db
      .prepare("SELECT value FROM meta WHERE key = 'schema_version'")
      .get();
    return row ? Number(row.value) : 0;
  }

  /**
   * 写一条事件。幂等：同 idempotency_key 返回既有记录，不报错、不重复写。
   * 金额必须带币种（DDL 触发器兜底，这里先给清晰的应用层报错）。
   */
  record(input) {
    const {
      type,
      subject,
      occurredAt = isoNow(),
      status = 'confirmed',
      amountMinor = null,
      currency = null,
      payload = {},
      evidence = [],
      sourceConnector,
      sourceRef = null,
      confidence = 'asserted',
      idempotencyKey,
    } = input ?? {};

    if (!type) throw new Error('record: type is required');
    if (!subject) throw new Error('record: subject is required');
    if (!sourceConnector) {
      // 不变式 2：无来源的记录非法
      throw new Error('record: sourceConnector is required');
    }
    if (!idempotencyKey) throw new Error('record: idempotencyKey is required');
    if (amountMinor !== null && !currency) {
      throw new Error('record: amount_minor requires currency');
    }

    const existing = this.#findByIdem('events', idempotencyKey);
    if (existing) return { id: existing.id, deduped: true };

    const id = newId('evt');
    const recordedAt = isoNow();
    try {
      this.#db
        .prepare(
          `INSERT INTO events (
             id, type, subject, objects, occurred_at, ts_ms, recorded_at,
             status, amount_minor, currency, fx_rate, payload, evidence,
             source_connector, source_ref, confidence, links,
             idempotency_key, schema_version
           ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1)`,
        )
        .run(
          id,
          type,
          subject,
          null,
          occurredAt,
          Date.parse(occurredAt),
          recordedAt,
          status,
          amountMinor,
          currency,
          null,
          JSON.stringify(payload),
          JSON.stringify(evidence),
          sourceConnector,
          sourceRef,
          confidence,
          null,
          idempotencyKey,
        );
    } catch (error) {
      // 并发下唯一索引冲突：回查既有记录，保持幂等语义
      const raced = this.#findByIdem('events', idempotencyKey);
      if (raced) return { id: raced.id, deduped: true };
      throw error;
    }

    return { id, deduped: false };
  }

  /**
   * 将连接器草案原子地归一化为实体与事件。
   * 连接器不直接写库；这里负责实体 upsert、事件幂等和事务边界。
   */
  ingestDrafts(drafts = []) {
    if (!Array.isArray(drafts)) throw new TypeError('ingestDrafts: drafts must be an array');
    let inserted = 0;
    let deduped = 0;
    let conflicts = 0;
    this.#db.exec('BEGIN');
    try {
      for (const draft of drafts) {
        if (!draft || !draft.source_connector || !draft.source_ref) {
          throw new Error('ingestDrafts: source_connector and source_ref are required');
        }
        const entity = draft.entity ?? {
          type: 'org',
          label: draft.payload?.merchant || '未识别商户',
          attrs: {},
        };
        const type = entity.type || 'org';
        const label = entity.label || '未识别商户';
        const now = isoNow();
        let existingEntity = this.#db
          .prepare('SELECT id, attrs, confidence FROM entities WHERE type = ? AND lower(label) = lower(?) AND deleted_at IS NULL')
          .get(type, label);
        let subject;
        if (existingEntity) {
          subject = existingEntity.id;
          const oldAttrs = JSON.parse(existingEntity.attrs || '{}');
          const newAttrs = { ...oldAttrs, ...(entity.attrs || {}) };
          this.#db.prepare(
            `UPDATE entities SET attrs = ?, sources = json_insert(COALESCE(sources, '[]'), '$[#]', json(?)),
             confidence = ?, updated_at = ? WHERE id = ?`,
          ).run(
            JSON.stringify(newAttrs),
            JSON.stringify({ connector: draft.source_connector, ref: draft.source_ref, at: now, confidence: draft.confidence || 'inferred' }),
            draft.confidence || existingEntity.confidence || 'inferred', now, subject,
          );
        } else {
          subject = newId('ent');
          this.#db.prepare(
            `INSERT INTO entities (id, type, label, attrs, sources, confidence, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          ).run(
            subject, type, label, JSON.stringify(entity.attrs || {}),
            JSON.stringify([{ connector: draft.source_connector, ref: draft.source_ref, at: now, confidence: draft.confidence || 'inferred' }]),
            draft.confidence || 'inferred', now, now,
          );
        }
        const idempotencyKey = `${draft.source_connector}:${draft.source_ref}`;
        const existingEvent = this.#findByIdem('events', idempotencyKey);
        if (existingEvent) {
          deduped += 1;
          continue;
        }
        try {
          this.#db.prepare(
            `INSERT INTO events (id, type, subject, occurred_at, ts_ms, recorded_at, status,
             amount_minor, currency, payload, evidence, source_connector, source_ref, confidence,
             idempotency_key, schema_version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
          ).run(
            newId('evt'), draft.type || 'charge', subject, draft.occurred_at || now,
            Date.parse(draft.occurred_at || now), now, draft.status || 'confirmed',
            draft.amount_minor ?? null, draft.currency ?? null, JSON.stringify(draft.payload || {}),
            JSON.stringify(draft.evidence || []), draft.source_connector, draft.source_ref,
            draft.confidence || 'inferred', idempotencyKey,
          );
          inserted += 1;
        } catch (error) {
          const raced = this.#findByIdem('events', idempotencyKey);
          if (raced) deduped += 1;
          else throw error;
        }
      }
      this.#db.exec('COMMIT');
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    }
    return { inserted, deduped, conflicts };
  }

  /** 按 type/主体/时间窗检索事件，走索引，不做全表扫描。 */
  search(query = {}) {
    const {
      type = null,
      subject = null,
      since = null,
      until = null,
      limit = 50,
    } = query;

    const where = [];
    const params = [];
    if (type) {
      where.push('type = ?');
      params.push(type);
    }
    if (subject) {
      where.push('subject = ?');
      params.push(subject);
    }
    if (since !== null) {
      where.push('ts_ms >= ?');
      params.push(since);
    }
    if (until !== null) {
      where.push('ts_ms <= ?');
      params.push(until);
    }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const safeLimit = Math.max(1, Math.min(Number(limit) || 50, 500));

    const rows = this.#db
      .prepare(
        `SELECT id, type, subject, occurred_at, ts_ms, status, amount_minor,
                currency, source_connector, idempotency_key
           FROM events
           ${clause}
          ORDER BY ts_ms DESC
          LIMIT ?`,
      )
      .all(...params, safeLimit);

    return rows.map((row) => ({ ...row }));
  }

  /** 连接器健康列表（M0 为空：连接器还没实现）。 */
  connectorHealth() {
    const rows = this.#db
      .prepare(
        `SELECT id, enabled, status, last_ok_at, last_run_at, fail_streak
           FROM connector_state ORDER BY id`,
      )
      .all();
    return rows.map((row) => ({
      id: row.id,
      enabled: Boolean(row.enabled),
      status: row.status,
      lastOkAt: row.last_ok_at,
      lastRunAt: row.last_run_at,
      failStreak: Number(row.fail_streak),
    }));
  }

  /** 记一条 job_run（heartbeat 用；只写审计事实，不发送任何消息）。 */
  recordJobRun(job, detail = {}) {
    const id = newId('act');
    const now = isoNow();
    const key = `job:${job}:${now}`;
    try {
      this.#db
        .prepare(
          `INSERT INTO actions (
             id, verb, target, args, effect, approval, requested_by,
             dry_run, idempotency_key, state, result, created_at, updated_at
           ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        )
        .run(
          id,
          'job_run',
          job,
          JSON.stringify(detail),
          'read',
          'none',
          JSON.stringify({ kind: 'schedule', job }),
          0,
          key,
          'done',
          JSON.stringify({ ok: true }),
          now,
          now,
        );
    } catch (error) {
      // 与既有 idempotency_key 冲突时不重复写
      if (this.#findByIdem('actions', key)) return { id: key, deduped: true };
      throw error;
    }
    return { id, deduped: false };
  }

  /** 统计（测试与状态用）。 */
  countEvents() {
    return Number(this.#db.prepare('SELECT COUNT(*) AS n FROM events').get().n);
  }

  #findByIdem(table, key) {
    return this.#db
      .prepare(`SELECT id FROM ${table} WHERE idempotency_key = ?`)
      .get(key);
  }

  /** 直接执行 SQL（测试造数据用，业务代码不要调）。 */
  exec(sql) {
    this.#db.exec(sql);
  }

  close() {
    this.#db.close();
  }
}

export default Store;
