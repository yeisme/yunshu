-- 方案 B：保留绝对时刻（UTC）；月份统一在视图按北京时间 +8 hours 转换。
-- 避免 UTC 月界把北京时间次月凌晨的支出归入上月；不要在消费方重写月份聚合。
-- 云枢存储 DDL 草案（SQLite / node:sqlite）
-- 定位：spec，供实现者照抄；业务逻辑不在此文件
-- 关键约定：
--   1) 金额一律 INTEGER 最小货币单位（分），配 currency；禁止 REAL（浮点会毁账本）
--   2) 时间一律 TEXT，ISO8601 且带偏移（'2026-11-03T09:12:00+08:00'）；同时存 ts_ms 便于排序
--   3) 主键用 ULID 文本（ent_/evt_/act_ 前缀 + 26 位）
--   4) 事件只增不改：无 UPDATE 权限（见文末触发器与审计约定）
--   5) 凭据永不入库：只允许 secret_ref 字符串

PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

-- ─────────────────────────── 元信息 ───────────────────────────
CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);  -- schema_version / created_at / last_migrate

-- ─────────────────────────── Entity ──────────────────────────
CREATE TABLE IF NOT EXISTS entities (
  id           TEXT PRIMARY KEY,
  type         TEXT NOT NULL,            -- person/org/account/subscription/commitment/device/node/service/network/location/document/agent/channel
  label        TEXT NOT NULL,
  aliases      TEXT,                     -- JSON array
  attrs        TEXT NOT NULL DEFAULT '{}',  -- JSON：类型专有字段（弱 schema）
  state        TEXT NOT NULL DEFAULT 'active',  -- active|paused|archived|lapsed
  owner        TEXT NOT NULL DEFAULT 'person_self',
  tags         TEXT,                     -- JSON array
  sources      TEXT NOT NULL DEFAULT '[]',  -- JSON array: [{connector,ref,at,confidence}]
  confidence   TEXT NOT NULL DEFAULT 'asserted',  -- 最高可信度（verified>asserted>inferred）
  schema_version INTEGER NOT NULL DEFAULT 1,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  deleted_at   TEXT                      -- 软删除
);
CREATE INDEX IF NOT EXISTS idx_ent_type_state ON entities(type, state);
CREATE INDEX IF NOT EXISTS idx_ent_owner      ON entities(owner);
CREATE UNIQUE INDEX IF NOT EXISTS ux_ent_dedupe ON entities(type, lower(label)) WHERE deleted_at IS NULL;

-- ─────────────────────────── Edge ────────────────────────────
CREATE TABLE IF NOT EXISTS edges (
  id         TEXT PRIMARY KEY,
  from_id    TEXT NOT NULL REFERENCES entities(id),
  rel        TEXT NOT NULL,   -- billed_to|owned_by|runs_on|connected_to|supplied_by|member_of|located_at|documented_by
  to_id      TEXT NOT NULL REFERENCES entities(id),
  since      TEXT,
  until      TEXT,
  source     TEXT NOT NULL,
  confidence TEXT NOT NULL DEFAULT 'asserted'
);
CREATE INDEX IF NOT EXISTS idx_edge_from ON edges(from_id, rel);
CREATE INDEX IF NOT EXISTS idx_edge_to   ON edges(to_id, rel);

-- ─────────────────────────── Event ───────────────────────────
CREATE TABLE IF NOT EXISTS events (
  id          TEXT PRIMARY KEY,
  type        TEXT NOT NULL,     -- charge|payment|refund|renewal|trial_end|price_change|cancel|checkup|visit|note|maintenance|fault|incident|deploy|restart|alarm|run_end|plan|deadline|...
  subject     TEXT NOT NULL REFERENCES entities(id),
  objects     TEXT,              -- JSON array of entity ids
  occurred_at TEXT NOT NULL,
  ts_ms       INTEGER NOT NULL,  -- occurred_at 的毫秒排序键
  recorded_at TEXT NOT NULL,
  status      TEXT NOT NULL,     -- confirmed|scheduled|estimated|disputed|reversed
  amount_minor INTEGER,          -- 金额型事件才有
  currency    TEXT,              -- 有 amount_minor 必填
  fx_rate     TEXT,              -- 记账时锁定的汇率（多币种不可事后重算）
  payload     TEXT NOT NULL DEFAULT '{}',   -- JSON：period/plan/merchant/…
  evidence    TEXT NOT NULL DEFAULT '[]',   -- JSON：[{kind,ref,snippet}]
  source_connector TEXT NOT NULL,           -- 无来源的记录非法（不变式 2）
  source_ref  TEXT,
  confidence  TEXT NOT NULL,
  links       TEXT,              -- JSON array：document 实体 id
  idempotency_key TEXT,
  schema_version INTEGER NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_evt_idem ON events(idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_evt_subject_time ON events(subject, ts_ms);
CREATE INDEX IF NOT EXISTS idx_evt_type_time    ON events(type, ts_ms);
CREATE INDEX IF NOT EXISTS idx_evt_status_time  ON events(status, ts_ms DESC);

-- ─────────────────────────── Metric ──────────────────────────
CREATE TABLE IF NOT EXISTS series (
  name        TEXT PRIMARY KEY,   -- finance.spend_monthly / health.weight / node.disk_used_pct
  subject     TEXT NOT NULL,
  unit        TEXT NOT NULL,
  period      TEXT NOT NULL,      -- point|day|week|month|year
  aggregation TEXT NOT NULL,      -- sum|avg|last|max|min
  retention   TEXT,
  quality     TEXT NOT NULL,      -- reported|computed
  schema_version INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS points (
  series  TEXT NOT NULL REFERENCES series(name),
  subject TEXT NOT NULL,   -- 归属实体（node/device/person）；2026-11-19 补：原设计缺此列会让多节点指标串
  at      TEXT NOT NULL,
  ts_ms   INTEGER NOT NULL,
  value_num REAL,          -- 度量允许浮点（不是钱）
  source  TEXT NOT NULL,
  PRIMARY KEY (series, subject, at)
);
CREATE INDEX IF NOT EXISTS idx_pt_series_subject_time ON points(series, subject, ts_ms DESC);

-- ─────────────────────────── Action ──────────────────────────
CREATE TABLE IF NOT EXISTS actions (
  id           TEXT PRIMARY KEY,
  verb         TEXT NOT NULL,        -- record_event|create_entity|update_entity|send_message|http_probe|ssh_read|restart_service|deploy|change_config|pay|delete_entity|job_run
  target       TEXT,
  args         TEXT NOT NULL DEFAULT '{}',
  effect       TEXT NOT NULL,        -- read|propose|reversible|irreversible|money
  approval     TEXT NOT NULL,        -- none|human|quota
  requested_by TEXT NOT NULL,        -- JSON：{kind:'agent'|'human'|'schedule', agent?, run?, sessionId?}
  dry_run      INTEGER NOT NULL DEFAULT 1,
  dry_run_impact TEXT,               -- JSON：影响面摘要（人读）
  idempotency_key TEXT NOT NULL,
  state        TEXT NOT NULL,        -- proposed|approved|rejected|executing|done|failed|expired
  result       TEXT,                 -- JSON：{ok,detail,evidence[]}
  decided_by   TEXT,                 -- JSON：{kind,at}
  expires_at   TEXT,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_act_idem ON actions(idempotency_key);
CREATE INDEX IF NOT EXISTS idx_act_state ON actions(state, created_at DESC);

-- ─────────────────────────── 冲突与合并 ─────────────────────
CREATE TABLE IF NOT EXISTS conflicts (
  id         TEXT PRIMARY KEY,
  target_kind TEXT NOT NULL,    -- entity|event
  target_id  TEXT NOT NULL,
  field      TEXT NOT NULL,
  observed_values TEXT NOT NULL,  -- JSON：[{connector,value,confidence,at}]；列名不用 values（SQLite 保留字，实测建表失败）
  state      TEXT NOT NULL DEFAULT 'open',   -- open|resolved|ignored
  resolution TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_conf_open ON conflicts(state, created_at DESC);

CREATE TABLE IF NOT EXISTS merge_candidates (
  id         TEXT PRIMARY KEY,
  a_id       TEXT NOT NULL,
  b_id       TEXT NOT NULL,
  reason     TEXT NOT NULL,
  score      REAL,
  state      TEXT NOT NULL DEFAULT 'open',
  created_at TEXT NOT NULL
);

-- ─────────────────────────── 连接器健康 ─────────────────────
CREATE TABLE IF NOT EXISTS connector_state (
  id           TEXT PRIMARY KEY,
  enabled      INTEGER NOT NULL DEFAULT 1,
  status       TEXT NOT NULL DEFAULT 'idle',   -- idle|ok|degraded|disabled|error
  last_ok_at   TEXT,
  last_run_at  TEXT,
  cursor       TEXT,          -- JSON
  fail_streak  INTEGER NOT NULL DEFAULT 0,
  last_error   TEXT,
  updated_at   TEXT NOT NULL
);

-- ─────────────────────────── 派生视图（口径唯一的地方）────────
-- 现金制 confirmed charge 的唯一入口；视图不带参数，调用方按 ts_ms 冻结时点。
CREATE VIEW IF NOT EXISTS v_confirmed_charge AS
SELECT id, ts_ms, local_day, local_month,
       date(local_day, '-' || ((strftime('%w', local_day) + 6) % 7) || ' days') AS week_start,
       currency, amount_minor
FROM (
  SELECT e.id, e.ts_ms,
         strftime('%Y-%m-%d', datetime(e.occurred_at, '+8 hours')) AS local_day,
         strftime('%Y-%m', datetime(e.occurred_at, '+8 hours')) AS local_month,
         e.currency, e.amount_minor
  FROM events e
  WHERE e.type = 'charge'
    AND e.status = 'confirmed'
    AND e.confidence IN ('verified', 'asserted')
    AND typeof(e.amount_minor) = 'integer'
    AND e.currency IS NOT NULL AND e.currency <> ''
);

CREATE VIEW IF NOT EXISTS v_daily_spend AS
SELECT local_day, currency, SUM(amount_minor) AS total_minor, COUNT(*) AS n
FROM v_confirmed_charge
GROUP BY local_day, currency;

CREATE VIEW IF NOT EXISTS v_weekly_spend AS
SELECT week_start, currency, SUM(amount_minor) AS total_minor, COUNT(*) AS n
FROM v_confirmed_charge
GROUP BY week_start, currency;

-- 本月支出：兼容旧调用的 month/currency/total_minor/n 接口。
CREATE VIEW IF NOT EXISTS v_monthly_spend AS
SELECT local_month AS month, currency, SUM(amount_minor) AS total_minor, COUNT(*) AS n
FROM v_confirmed_charge
GROUP BY local_month, currency;

-- 45 天内待发生（现金流预测，不进支出）
CREATE VIEW IF NOT EXISTS v_upcoming AS
SELECT e.id, e.type, e.occurred_at, e.amount_minor, e.currency, en.label
FROM events e JOIN entities en ON en.id = e.subject
WHERE e.status IN ('scheduled','estimated')
  AND e.ts_ms BETWEEN CAST(strftime('%s','now') AS INTEGER) * 1000
                  AND CAST(strftime('%s','now') AS INTEGER) * 1000 + 45 * 86400000
ORDER BY e.ts_ms;

-- 订阅月成本（活跃订阅按 cycle 归一化；cycle 字段在 attrs 里）
-- ⚠️ 单位陷阱（2026-11-19 登记）：本视图 amount 来自 attrs，单位是**元**；
--    而 events.amount_minor 是**分**。两者禁止直接相加，跨源比较必须先 ×100 或统一列。
CREATE VIEW IF NOT EXISTS v_active_subs AS
SELECT id, label, owner,
       json_extract(attrs, '$.amount')  AS amount,
       json_extract(attrs, '$.currency') AS currency,
       json_extract(attrs, '$.cycle')   AS cycle,
       json_extract(attrs, '$.next_charge_on') AS next_charge_on,
       state
FROM entities
WHERE type = 'subscription' AND deleted_at IS NULL;

-- 待处理队列的入口
CREATE VIEW IF NOT EXISTS v_pending AS
SELECT 'action' AS kind, id AS ref, state, created_at FROM actions WHERE state = 'proposed'
UNION ALL
SELECT 'conflict', id, state, created_at FROM conflicts WHERE state = 'open'
UNION ALL
SELECT 'merge', id, state, created_at FROM merge_candidates WHERE state = 'open';

-- ─────────────────────────── 约束执行 ───────────────────────
-- 事件只增不改：应用层不得 UPDATE events 的非元数据列；DDL 层用触发器兜底
CREATE TRIGGER IF NOT EXISTS trg_events_no_update
BEFORE UPDATE ON events
WHEN NEW.id IS NOT OLD.id
  OR NEW.type IS NOT OLD.type
  OR NEW.amount_minor IS NOT OLD.amount_minor
  OR NEW.occurred_at IS NOT OLD.occurred_at
BEGIN
  SELECT RAISE(ABORT, 'events are append-only; write a reversing event instead');
END;

CREATE TRIGGER IF NOT EXISTS trg_events_no_delete
BEFORE DELETE ON events
BEGIN
  SELECT RAISE(ABORT, 'events are append-only; use redaction, not deletion');
END;

-- 金额必有币种（不变式 4）
CREATE TRIGGER IF NOT EXISTS trg_amount_currency
BEFORE INSERT ON events
WHEN NEW.amount_minor IS NOT NULL AND (NEW.currency IS NULL OR NEW.currency = '')
BEGIN
  SELECT RAISE(ABORT, 'amount_minor requires currency');
END;
