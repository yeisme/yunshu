// Deterministic Brief Pack compiler. Monthly totals exclusively use the schema's
// Beijing-calendar view; month selectors are bound parameters, not duplicate SQL rules.
import { DatabaseSync } from 'node:sqlite';
export const TTL_SECONDS = 60;
export const BRIEF_SECTIONS = Object.freeze(['today', 'risk', 'pending', 'proposals', 'freshness', 'recent']);
const VALID_SECTIONS = new Set([...BRIEF_SECTIONS, 'daily', 'weekly']);
export const NUMBER_SQL = Object.freeze({
  spendMonthlyConfirmed: "SELECT COALESCE(SUM(amount_minor), 0) AS total_minor FROM v_confirmed_charge WHERE local_month = :month AND currency = 'CNY' AND ts_ms <= :asOfMs",
  spendMonthlyPrev: "SELECT COALESCE(SUM(amount_minor), 0) AS total_minor FROM v_confirmed_charge WHERE local_month = :month AND currency = 'CNY' AND ts_ms <= :asOfMs",
  spendMonthToDate: "SELECT COALESCE(SUM(amount_minor), 0) AS total_minor FROM v_confirmed_charge WHERE local_month = :month AND local_day BETWEEN date(:asOfDay, 'start of month') AND :asOfDay AND currency = 'CNY' AND ts_ms <= :asOfMs",
  spendPrevMonthToDate: `WITH bounds AS (
    SELECT date(:asOfDay, 'start of month', '-1 month') AS first_day,
           date(:asOfDay, 'start of month', '-1 month', '+' || (CAST(strftime('%d', :asOfDay) AS INTEGER) - 1) || ' days') AS requested_last_day,
           date(:asOfDay, 'start of month', '-1 month', '+1 month', '-1 day') AS month_last_day
  )
  SELECT COALESCE(SUM(c.amount_minor), 0) AS total_minor
    FROM v_confirmed_charge c, bounds b
   WHERE c.local_day BETWEEN b.first_day AND CASE WHEN b.requested_last_day > b.month_last_day THEN b.month_last_day ELSE b.requested_last_day END
     AND c.currency = 'CNY'
     AND c.ts_ms <= :asOfMs`,
  spendMonthlyDeltaPct: '(:spendMonthlyConfirmed - :spendMonthlyPrev) * 100.0 / NULLIF(:spendMonthlyPrev, 0)',
  subsActiveCount: "SELECT COUNT(*) FROM v_active_subs WHERE state = 'active'",
  subsMonthlyCostYuan: "SELECT SUM(CASE cycle WHEN 'monthly' THEN amount WHEN 'yearly' THEN amount/12.0 WHEN 'quarterly' THEN amount/3.0 WHEN 'weekly' THEN amount*52.0/12 END) FROM v_active_subs WHERE state = 'active' AND currency = 'CNY'",
  upcoming45dMinor: "SELECT SUM(amount_minor) FROM v_upcoming WHERE currency = 'CNY'",
  pendingConfirmCount: "SELECT COUNT(*) FROM events WHERE confidence = 'inferred' AND status IN ('estimated','disputed')",
  pendingConflictCount: "SELECT COUNT(*) FROM conflicts WHERE state = 'open'",
  pendingProposalCount: "SELECT COUNT(*) FROM actions WHERE state = 'proposed' AND (expires_at IS NULL OR expires_at > :now)",
  diskUsedPctLatest: "SELECT value_num FROM points WHERE series = 'node.disk_used_pct' AND source = :nodeSource ORDER BY ts_ms DESC LIMIT 1",
  connectorFreshness: "SELECT id AS connector, status, last_ok_at, fail_streak, last_error FROM connector_state WHERE enabled = 1 ORDER BY last_ok_at ASC",
  degradedFromConnectors: "SELECT id AS connector, status AS reason, last_ok_at AS lastSuccessAt FROM connector_state WHERE enabled = 1 AND status IN ('degraded','error')",
  todayCandidates: 'SELECT id, type, occurred_at, amount_minor FROM events WHERE status = \'scheduled\' AND ts_ms BETWEEN :now AND :now + 7*86400000 ORDER BY ts_ms LIMIT 8',
  priceChangeCandidates: "SELECT id, json_extract(payload,'$.from') AS from, json_extract(payload,'$.to') AS to, json_extract(payload,'$.effective') AS effective FROM events WHERE type = 'price_change' AND status IN ('estimated','confirmed') AND ts_ms > :now - 30*86400000",
  dailySpend: `SELECT local_day AS day, SUM(amount_minor) AS total_minor, COUNT(*) AS n
    FROM v_confirmed_charge
   WHERE currency = :currency AND ts_ms <= :asOfMs
   GROUP BY local_day
   ORDER BY local_day DESC
   LIMIT :limit`,
  weeklySpend: `SELECT week_start, SUM(amount_minor) AS total_minor, COUNT(*) AS n,
       CASE WHEN week_start = date(:asOfDay, '-' || ((strftime('%w', :asOfDay) + 6) % 7) || ' days') THEN :asOfLocal ELSE date(week_start, '+6 days') END AS through,
       CASE WHEN week_start = date(:asOfDay, '-' || ((strftime('%w', :asOfDay) + 6) % 7) || ' days') THEN 0 ELSE 1 END AS closed
    FROM v_confirmed_charge
   WHERE currency = :currency AND ts_ms <= :asOfMs
   GROUP BY week_start
   ORDER BY week_start DESC
   LIMIT :limit`,
});

const cache = new WeakMap();
const VALID_WINDOWS = new Set(['today', 'week', 'month']);
const VALID_DETAILS = new Set(['lite', 'full']);
const RECENT_TOKEN_CAP = 300;
const AGGREGATE_TOKEN_CAP = 300;
const AGGREGATE_LITE_TOKEN_CAP = 180;
const capFor = (detail) => detail === 'full' ? 900 : 600;

function shanghaiNow(date = new Date()) {
  const shifted = new Date(date.getTime() + 8 * 60 * 60 * 1000);
  const iso = shifted.toISOString().replace('Z', '+08:00');
  return `${iso.slice(0, 19)}+08:00`;
}
function parseJson(value, fallback = {}) {
  try { return value == null ? fallback : JSON.parse(value); } catch { return fallback; }
}
function query(db, sql, params = {}) {
  if (!db?.prepare) throw new Error('store database is unavailable');
  const statement = db.prepare(sql);
  try { return statement.all(params); } catch { return statement.all(...Object.values(params)); }
}
function openDatabase(store) {
  if (store?.db?.prepare) return { db: store.db, close: () => {} };
  if (!store?.dbPath) return { db: null, close: () => {} };
  try {
    const db = new DatabaseSync(store.dbPath, { readOnly: true });
    return { db, close: () => db.close() };
  } catch { return { db: null, close: () => {} }; }
}
function firstValue(row) {
  if (!row) return null;
  const value = Object.values(row)[0];
  return value == null ? null : value;
}
function one(db, sql, params = {}) {
  const rows = query(db, sql, params);
  return rows[0] ?? null;
}
function text(value, fallback = '') { return value == null ? fallback : String(value); }
function validRef(ref) { return /^(ent|evt|act|cfl)_[A-Za-z0-9]+$/.test(String(ref)); }
function healthOf(store, db) {
  if (db) {
    try { return query(db, NUMBER_SQL.connectorFreshness).map((row) => ({
      id: row.connector, enabled: true, status: row.status, lastOkAt: row.last_ok_at,
      failStreak: Number(row.fail_streak || 0), lastError: row.last_error,
    })); } catch { /* fall through to the public store API */ }
  }
  return typeof store.connectorHealth === 'function' ? store.connectorHealth() : [];
}
function connectorRows(health) {
  return health.filter((row) => row.enabled !== false);
}
function degradedFor(health) {
  return connectorRows(health).filter((row) => ['degraded', 'error', 'down'].includes(row.status)).map((row) => ({
    connector: row.id,
    reason: row.status === 'error' && row.lastError ? 'connector_error' : row.status,
    lastSuccessAt: row.lastOkAt ?? null,
    affects: [row.id],
  }));
}
function dataAsOf(health, generatedAt) {
  const values = connectorRows(health).map((row) => row.lastOkAt).filter(Boolean).sort();
  return values[0] || generatedAt;
}
function coverage(window, generatedAt, degraded) {
  const start = new Date(generatedAt);
  if (window === 'today') start.setHours(0, 0, 0, 0);
  if (window === 'week') start.setTime(start.getTime() - 7 * 86400000);
  if (window === 'month') start.setDate(1);
  return { from: shanghaiNow(start), to: generatedAt, complete: degraded.length === 0 };
}
function gap(gaps, section, reason) {
  gaps.push({ section, ruleId: `rule_${section}_v1`, reason });
}
function asNullIfDegraded(value, degraded, gaps, section) {
  if (degraded.length) { gap(gaps, section, 'source_degraded'); return null; }
  return value;
}
function dbRows(_store, db, sql, params, fallback = []) {
  if (db) {
    try { return query(db, sql, params); } catch { return fallback; }
  }
  return fallback;
}
function strictDbRows(db, sql, params) {
  if (!db) return null;
  try { return query(db, sql, params); } catch { return null; }
}
function eventRows(store, db, sql, params, fallbackQuery = {}) {
  if (db) {
    try { return query(db, sql, params); } catch { /* use public search below */ }
  }
  try { return store.search(fallbackQuery); } catch { return []; }
}

const RECENT_SQL = `
  SELECT e.id, e.amount_minor, e.currency, e.status, e.confidence, e.payload,
         en.label AS entity_label,
         datetime(e.occurred_at, '+8 hours') AS local_occurred_at
    FROM events e
    JOIN entities en ON en.id = e.subject
   WHERE e.status = 'confirmed'
     AND e.confidence IN ('verified', 'asserted')
     AND e.ts_ms <= :nowMs
     AND typeof(e.amount_minor) = 'integer'
     AND e.currency IS NOT NULL AND e.currency <> ''
   ORDER BY e.ts_ms DESC, e.id DESC
   LIMIT :limit`;

function recentDirection(payload, amountMinor) {
  const explicit = nonBlankText(payload.direction)?.trim().toLowerCase();
  if (explicit === 'in' || explicit === 'out') return explicit;
  if (amountMinor > 0) return 'out';
  if (amountMinor < 0) return 'in';
  return null;
}
function nonBlankText(value) {
  return typeof value === 'string' && value.trim() ? value : null;
}
function compileRecent(db, detail, nowMs) {
  return query(db, RECENT_SQL, { nowMs, limit: detail === 'full' ? 5 : 2 }).map((row) => {
    const payload = parseJson(row.payload) ?? {};
    return {
      ref: row.id,
      occurredAt: row.local_occurred_at ? `${row.local_occurred_at.replace(' ', 'T')}+08:00` : null,
      merchant: nonBlankText(payload.merchant) ?? nonBlankText(row.entity_label),
      label: nonBlankText(payload.label) ?? nonBlankText(payload.plan),
      amountMinor: row.amount_minor,
      currency: row.currency,
      direction: recentDirection(payload, row.amount_minor),
      status: row.status,
      confidence: row.confidence,
      category: payload.category ?? null,
    };
  });
}

function compileNumbers(store, db, generatedAt, asOfMs, degraded, gaps) {
  const now = asOfMs;
  const fallbackEvents = (() => { try { return store.search({ limit: 500 }); } catch { return []; } })();
  // generatedAt is already Beijing ISO8601. These are selectors only; event
  // classification and aggregation belong exclusively to v_monthly_spend.
  const month = generatedAt.slice(0, 7);
  const priorMonth = new Date(`${month}-01T00:00:00Z`);
  priorMonth.setUTCMonth(priorMonth.getUTCMonth() - 1);
  const prevMonth = priorMonth.toISOString().slice(0, 7);
  const current = dbRows(store, db, NUMBER_SQL.spendMonthlyConfirmed, { month, asOfMs: now }, []).at(0)?.total_minor ?? null;
  const previous = dbRows(store, db, NUMBER_SQL.spendMonthlyPrev, { month: prevMonth, asOfMs: now }, []).at(0)?.total_minor ?? null;
  const asOfDay = generatedAt.slice(0, 10);
  const monthToDateRows = strictDbRows(db, NUMBER_SQL.spendMonthToDate, { month, asOfDay, asOfMs: now });
  const prevMonthToDateRows = strictDbRows(db, NUMBER_SQL.spendPrevMonthToDate, { asOfDay, asOfMs: now });
  const monthToDate = monthToDateRows === null ? null : monthToDateRows.at(0)?.total_minor ?? null;
  const prevMonthToDate = prevMonthToDateRows === null ? null : prevMonthToDateRows.at(0)?.total_minor ?? null;
  const dayOfMonth = Number(generatedAt.slice(8, 10));
  const previousMonthLastDay = new Date(Date.UTC(Number(generatedAt.slice(0, 4)), Number(generatedAt.slice(5, 7)) - 1, 0)).getUTCDate();
  const comparisonClamped = dayOfMonth > previousMonthLastDay;
  if (current === null || previous === null) gap(gaps, 'numbers', 'monthly_view_unavailable');
  const active = firstValue(dbRows(store, db, NUMBER_SQL.subsActiveCount, {}, []).at(0));
  const subCost = firstValue(dbRows(store, db, NUMBER_SQL.subsMonthlyCostYuan, {}, []).at(0));
  const upcoming = firstValue(dbRows(store, db, NUMBER_SQL.upcoming45dMinor, {}, []).at(0));
  const inferred = firstValue(dbRows(store, db, NUMBER_SQL.pendingConfirmCount, {}, []).at(0));
  const conflicts = firstValue(dbRows(store, db, NUMBER_SQL.pendingConflictCount, {}, []).at(0));
  const proposals = firstValue(dbRows(store, db, NUMBER_SQL.pendingProposalCount, { now: generatedAt }, []).at(0));
  let disk = null;
  if (db) {
    try { disk = one(db, NUMBER_SQL.diskUsedPctLatest, { nodeSource: 'node' })?.value_num ?? null; } catch { /* no points table in M0 */ }
  }
  const eventValues = fallbackEvents.filter((row) => ['scheduled', 'estimated'].includes(row.status) && row.currency === 'CNY' && Number(row.ts_ms) <= now + 45 * 86400000 && Number(row.ts_ms) >= now);
  const fallbackNumber = (value, alternate) => value == null ? alternate : Number(value);
  const spend = current === null ? null : Number(current);
  const prev = previous === null ? null : Number(previous);
  const upcomingFallback = eventValues.reduce((sum, row) => sum + Number(row.amount_minor || 0), 0);
  const pendingFallback = fallbackEvents.filter((row) => row.confidence === 'inferred' && ['estimated', 'disputed'].includes(row.status)).length;
  const values = {
    spendMonthlyConfirmed: asNullIfDegraded(spend, degraded, gaps, 'numbers'),
    spendMonthlyPrev: asNullIfDegraded(prev, degraded, gaps, 'numbers'),
    spendMonthToDate: asNullIfDegraded(monthToDate === null ? null : Number(monthToDate), degraded, gaps, 'numbers'),
    spendPrevMonthToDate: asNullIfDegraded(prevMonthToDate === null ? null : Number(prevMonthToDate), degraded, gaps, 'numbers'),
    comparisonClamped: degraded.length ? false : comparisonClamped,
    spendMonthlyDeltaPct: null,
    subsActiveCount: asNullIfDegraded(active, degraded, gaps, 'numbers'),
    subsMonthlyCostYuan: asNullIfDegraded(subCost, degraded, gaps, 'numbers'),
    upcoming45dMinor: asNullIfDegraded(fallbackNumber(upcoming, upcomingFallback), degraded, gaps, 'numbers'),
    pendingConfirmCount: asNullIfDegraded(fallbackNumber(inferred, pendingFallback), degraded, gaps, 'numbers'),
    pendingConflictCount: asNullIfDegraded(conflicts, degraded, gaps, 'numbers'),
    pendingProposalCount: asNullIfDegraded(proposals, degraded, gaps, 'numbers'),
    diskUsedPctLatest: asNullIfDegraded(disk, degraded, gaps, 'numbers'),
  };
  if (values.spendMonthlyConfirmed !== null && values.spendMonthlyPrev !== null && Number(values.spendMonthlyPrev) !== 0) {
    values.spendMonthlyDeltaPct = (Number(values.spendMonthlyConfirmed) - Number(values.spendMonthlyPrev)) * 100 / Number(values.spendMonthlyPrev);
  }
  return values;
}

function compileSections(store, db, generatedAt, asOfMs, dataAt, degraded, requested, detail, numbers, gaps) {
  const sections = {};
  const now = asOfMs;
  if (requested.includes('today')) {
    try {
      const rows = eventRows(store, db, NUMBER_SQL.todayCandidates, { now }, { limit: 8 });
      const prices = eventRows(store, db, NUMBER_SQL.priceChangeCandidates, { now }, { type: 'price_change', limit: 8 });
      sections.today = [...rows, ...prices].slice(0, 3).filter((row) => validRef(row.id)).map((row) => {
        const payload = parseJson(row.payload);
        const label = text(row.label || row.subject || row.id);
        const to = payload.to ?? row.to;
        const title = row.type === 'price_change' && to != null ? `${label} 调价至 ${to}` : `${label} ${row.type || '待处理'}`;
        return { ref: row.id, kind: row.type === 'price_change' ? 'price_change' : 'action', title: title.slice(0, 40), ...(detail === 'full' ? { why: row.type === 'price_change' ? '调价需要确认' : '未来 7 天待发生', drill: { tool: 'yunshu_get', params: { id: row.subject || row.id } } } : {}), numbers: row.type === 'price_change' ? ['upcoming45dMinor'] : [], confidence: row.confidence || 'asserted', ruleId: row.type === 'price_change' ? 'rule_subs_price_change_v2' : 'rule_today_candidates_v1', dataAsOf: row.occurred_at || dataAt };
      });
    } catch { sections.today = null; gap(gaps, 'today', 'query_failed'); }
  }
  if (requested.includes('risk')) {
    try {
      const result = [];
      if (numbers.diskUsedPctLatest != null) result.push({ ref: 'ent_node', kind: 'disk', level: Number(numbers.diskUsedPctLatest) >= 95 ? 'crit' : 'warn', detail: `磁盘使用率 ${numbers.diskUsedPctLatest}%`, threshold: 'disk_used_pct>=85', numbers: ['diskUsedPctLatest'], ruleId: 'rule_disk_used_v1', confidence: 'verified', why: '超过阈值' });
      for (const item of degraded) result.push({ ref: `ent_connector_${item.connector}`, kind: 'connector', level: 'warn', detail: `连接器 ${item.connector} 已降级`, threshold: 'degraded', numbers: [], ruleId: 'rule_connector_degraded_v1', confidence: 'verified', why: '来源不完整' });
      sections.risk = result.slice(0, 2);
    } catch { sections.risk = null; gap(gaps, 'risk', 'query_failed'); }
  }
  if (requested.includes('pending')) {
    try {
      const rows = dbRows(store, db, "SELECT id FROM conflicts WHERE state = 'open' ORDER BY created_at DESC, id DESC LIMIT 8", {}, []);
      const conflicts = rows.filter((row) => validRef(row.id)).map((row) => ({ ref: row.id, kind: 'conflict', ask: '这条冲突应采用哪一项？', numbers: ['pendingConflictCount'], ruleId: 'rule_conflict_amount_v1', confidence: 'inferred', ...(detail === 'full' ? { why: '来源不一致，需确认' } : {}) }));
      // Honor the existing conflict queue first; fill remaining slots with
      // the latest disputed events, not synthetic references to them.
      const disputed = dbRows(store, db, "SELECT id, confidence FROM events WHERE status = 'disputed' ORDER BY ts_ms DESC, id DESC LIMIT :limit", { limit: 8 - conflicts.length });
      sections.pending = [...conflicts, ...disputed.filter((row) => validRef(row.id)).map((row) => ({
        ref: row.id,
        kind: row.confidence === 'inferred' ? 'inferred_event' : 'disputed_event',
        ask: '这条有争议的记录应确认还是驳回？',
        numbers: row.confidence === 'inferred' ? ['pendingConfirmCount'] : [],
        ruleId: 'rule_disputed_event_v1',
        confidence: row.confidence,
        ...(detail === 'full' ? { why: '记录状态有争议，需确认' } : {}),
      }))];
    } catch { sections.pending = []; }
  }
  if (requested.includes('proposals')) {
    try {
      const rows = dbRows(store, db, "SELECT id, verb, effect, approval, args, expires_at FROM actions WHERE state = 'proposed' AND (expires_at IS NULL OR expires_at > :now) ORDER BY created_at DESC LIMIT 5", { now: generatedAt }, []);
      sections.proposals = rows.filter((row) => validRef(row.id)).map((row) => ({ ref: row.id, verb: row.verb, effect: row.effect, approval: row.approval, preview: text(parseJson(row.args).preview, '待批准动作'), ...(detail === 'full' ? { why: '动作仍在等待批准' } : {}), expiresAt: row.expires_at || null, confidence: 'asserted' }));
    } catch { sections.proposals = []; }
  }
  if (requested.includes('freshness')) {
    const freshness = healthOf(store, db);
    sections.freshness = connectorRows(freshness).map((row) => {
      let state = 'degraded';
      if (row.status === 'ok') state = 'ok';
      else if (row.status === 'idle') state = 'never';
      return { domain: row.id, connector: row.id, dataAsOf: row.lastOkAt || null, gapHours: row.lastOkAt ? (Date.now() - Date.parse(row.lastOkAt)) / 3600000 : null, state, ref: `connector:${row.id}`, confidence: 'verified', why: state === 'ok' ? '最近成功' : '来源不完整' };
    });
  }
  if (requested.includes('recent')) {
    try { sections.recent = compileRecent(db, detail, now); }
    catch { sections.recent = null; gap(gaps, 'recent', 'query_failed'); }
  }
  for (const [section, sql, limit] of [['daily', NUMBER_SQL.dailySpend, 7], ['weekly', NUMBER_SQL.weeklySpend, 4]]) {
    if (!requested.includes(section)) continue;
    try {
      const params = section === 'weekly'
        ? { currency: 'CNY', asOfMs, asOfDay: generatedAt.slice(0, 10), asOfLocal: generatedAt, limit: limit + 1 }
        : { currency: 'CNY', asOfMs, limit: limit + 1 };
      const rows = strictDbRows(db, sql, params);
      if (rows === null) throw new Error(`${section} query failed`);
      const truncated = rows.length > limit;
      const kept = rows.slice(0, limit);
      if (section === 'daily') {
        sections.daily = { asOf: generatedAt, currency: 'CNY', rows: kept.map((row) => ({ day: row.day, totalMinor: Number(row.total_minor), count: Number(row.n), ...(detail === 'full' ? { categoryBreakdown: [], topMerchant: null } : {}) })), limit, truncated };
      } else {
        sections.weekly = { asOf: generatedAt, currency: 'CNY', rows: kept.map((row) => ({ weekStart: row.week_start, through: row.through, totalMinor: Number(row.total_minor), count: Number(row.n), closed: Boolean(row.closed), ...(detail === 'full' ? { categoryBreakdown: [], topMerchant: null } : {}) })), limit, truncated };
      }
    } catch { sections[section] = null; gap(gaps, section, 'query_failed'); }
  }
  return sections;
}
function trimRecent(brief) {
  const recent = brief.sections.recent;
  if (!Array.isArray(recent)) return false;
  const rowCount = recent.length;
  // This deterministic estimate includes the section name, not just its rows.
  while (JSON.stringify({ recent }).length / 4 > RECENT_TOKEN_CAP) recent.pop();
  if (recent.length === rowCount) return false;
  gap(brief.gaps, 'recent', `trimmed_to_${RECENT_TOKEN_CAP}`);
  return true;
}
function trimAggregateSections(brief, detail) {
  const daily = brief.sections.daily;
  const weekly = brief.sections.weekly;
  if (!daily && !weekly) return false;
  const cap = detail === 'full' ? AGGREGATE_TOKEN_CAP : AGGREGATE_LITE_TOKEN_CAP;
  const extension = () => JSON.stringify({ daily, weekly });
  let truncated = false;
  while (extension().length / 4 > cap) {
    const target = Array.isArray(daily?.rows) && daily.rows.length ? daily : weekly;
    if (!target?.rows?.length) break;
    target.rows.pop();
    target.truncated = true;
    truncated = true;
  }
  return truncated;
}
function trimBrief(brief, cap) {
  let truncated = false;
  const fits = () => JSON.stringify(brief).length / 4 <= cap;
  for (const item of brief.sections.proposals || []) if (!fits() && item.why) { delete item.why; truncated = true; }
  if (!fits() && brief.sections.freshness?.length) { brief.sections.freshness = brief.sections.freshness.map(({ domain, dataAsOf }) => ({ domain, dataAsOf })); truncated = true; }
  if (!fits() && Array.isArray(brief.sections.risk) && brief.sections.risk.length > 1) { brief.sections.risk = brief.sections.risk.slice(0, 1); truncated = true; }
  return truncated;
}

export function compileBrief(store, options = {}) {
  const window = options.window || 'today';
  const requested = options.sections || [...BRIEF_SECTIONS];
  const detail = options.detail || 'lite';
  if (!VALID_WINDOWS.has(window)) throw new TypeError(`brief: invalid window ${window}`);
  if (!VALID_DETAILS.has(detail)) throw new TypeError(`brief: invalid detail ${detail}`);
  if (!Array.isArray(requested) || requested.some((section) => !VALID_SECTIONS.has(section))) throw new TypeError('brief: invalid sections');
  const key = JSON.stringify(['person_self', window, [...new Set(requested)].sort(), detail]);
  const now = Date.now(); const previous = cache.get(store)?.get(key);
  if (previous && now - previous.createdMs < TTL_SECONDS * 1000) {
    const cached = structuredClone(previous.brief); cached.cacheAgeSeconds = Math.floor((now - previous.createdMs) / 1000); return cached;
  }
  const generatedAt = shanghaiNow();
  const asOfMs = Date.parse(generatedAt);
  const opened = openDatabase(store);
  const db = opened.db;
  const health = healthOf(store, db);
  const degraded = degradedFor(health);
  const gaps = [];
  const dataAt = dataAsOf(health, generatedAt);
  const numbers = compileNumbers(store, db, generatedAt, asOfMs, degraded, gaps);
  const brief = { version: 'brief/0.1', generatedAt, asOfMs, dataAsOf: dataAt, degraded, coverage: coverage(window, generatedAt, degraded), gaps, ttlSeconds: TTL_SECONDS, cacheAgeSeconds: 0, budget: { truncated: false }, numbers, sections: compileSections(store, db, generatedAt, asOfMs, dataAt, degraded, [...new Set(requested)], detail, numbers, gaps) };
  const recentTruncated = trimRecent(brief);
  const aggregateTruncated = trimAggregateSections(brief, detail);
  const envelopeTruncated = trimBrief(brief, capFor(detail));
  brief.budget.truncated = recentTruncated || aggregateTruncated || envelopeTruncated;
  if (envelopeTruncated) brief.gaps.push({ section: 'budget', ruleId: 'rule_brief_budget_v1', reason: `trimmed_to_${capFor(detail)}` });
  if (!cache.has(store)) cache.set(store, new Map());
  cache.get(store).set(key, { createdMs: now, brief: structuredClone(brief) });
  opened.close();
  return brief;
}

export default compileBrief;
