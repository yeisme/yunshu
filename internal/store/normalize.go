package store

import "strings"

func defaultCSVAccount(sourceID, currency string) string {
	return "acct_csv_" + strings.ToLower(currency) + "_" + hashText(sourceID)
}

func csvAccountName(accountID string) string {
	return "CSV 导入账户 · " + hashText(accountID)[:12]
}

// Merchant rules are exact after NFKC, case folding and whitespace folding.
// A merchant is not evidence of an upstream source or a category assignment.
var merchantAliases = map[string]string{
	"腾讯云":           "腾讯云",
	"腾讯云计算":         "腾讯云",
	"tencent cloud": "腾讯云",
}

func canonicalMerchant(raw *string) *string {
	if raw != nil {
		if canonical, ok := merchantAliases[normalizeMerchant(*raw)]; ok {
			return &canonical
		}
	}
	return raw
}

// Keep the legacy IDs on a miss; a matched row supplies the canonical FK.
const normalizedEntriesSQL = `SELECT e.entry_id,e.occurred_at,e.business_date,e.amount_minor,e.currency,e.direction,
COALESCE(a.account_id,e.account_id),COALESCE(c.category_id,e.category_id),e.merchant_name,e.note,e.status,e.pending_reason,
e.confirmed_at,e.excluded_reason,e.dedupe_key,e.import_batch_id,e.lineage_id,e.external_ref,
COALESCE(s.source_id,e.source_id),e.match_fingerprint,e.occurred_at_epoch_ms
FROM ledger_entries e LEFT JOIN account a USING(account_id) LEFT JOIN category c USING(category_id)
LEFT JOIN source s ON s.source_id=e.source_id ORDER BY e.occurred_at_epoch_ms,e.entry_id`

const legacySourcesSQL = `SELECT source_id,name,source_type,last_success_at,coverage_start,coverage_end,status
FROM ledger_sources ORDER BY source_id`

const normalizedSourcesSQL = `SELECT s.source_id,s.name,s.source_type,s.last_success_at,s.coverage_start,s.coverage_end,s.status FROM source s
WHERE json_extract(s.metadata,'$.import_capture_only') IS NOT 1 OR EXISTS (SELECT 1 FROM ledger_sources l WHERE l.source_id=s.source_id)
UNION ALL
SELECT l.source_id,l.name,l.source_type,l.last_success_at,l.coverage_start,l.coverage_end,l.status
FROM ledger_sources l LEFT JOIN source s USING(source_id) WHERE s.source_id IS NULL ORDER BY source_id`

const legacyAccountsSQL = `SELECT account_id,name,account_type,institution,currency,status,source_id FROM ledger_accounts`

const normalizedAccountsSQL = `SELECT a.account_id,a.name,a.account_type,a.institution,a.currency,a.status,a.source_id FROM account a
UNION ALL
SELECT l.account_id,l.name,l.account_type,l.institution,l.currency,l.status,l.source_id
FROM ledger_accounts l LEFT JOIN account a USING(account_id) WHERE a.account_id IS NULL`
