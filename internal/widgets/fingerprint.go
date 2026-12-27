package widgets

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"yunshu/internal/model"
	"yunshu/internal/store"
)

// BuilderVersion participates in the fingerprint so that shipping new snapshot
// derivation logic invalidates every cached snapshot after an upgrade
// (design §3.3.1).
const BuilderVersion = "widgets-v2.0"

// FingerprintInputs is the canonical, fully-specified input of a snapshot build.
// Two builds with equal inputs always produce the same Fingerprint.Hex and
// therefore the same content_rev / ETag. generated_at is deliberately absent.
type FingerprintInputs struct {
	Version        int             `json:"v"`
	Builder        string          `json:"builder"`
	AuditRowID     int64           `json:"audit_rowid"`
	AuditHead      string          `json:"audit_head"`
	ChangelogSeq   int64           `json:"changelog_seq"`
	EntriesRowID   int64           `json:"entries_rowid"`
	AsOfDate       string          `json:"as_of_date"`
	Currency       string          `json:"currency"`
	Masked         bool            `json:"masked"`
	PrefsHash      string          `json:"prefs"`
	Sync           FingerprintSync `json:"sync"`
	ProfileID      string          `json:"profile_id"`
	BuilderHorizon int             `json:"upcoming_horizon_days"`
}

// FingerprintSync is the sync slice of the fingerprint (design §3.3.1).
type FingerprintSync struct {
	Mode          string `json:"mode"`
	Status        string `json:"status"`
	LastSyncedAt  string `json:"last_synced_at"`
	PendingPush   int    `json:"pending_push"`
	OpenConflicts int    `json:"open_conflicts"`
}

// Fingerprint is a persisted, cross-process snapshot identity.
type Fingerprint struct {
	// Hex is the full 64-character lowercase hex SHA-256 of the canonical inputs.
	Hex string
	// ContentRev is Hex[:16]; it becomes snapshot.content_rev and the HTTP ETag.
	ContentRev string
	Inputs     FingerprintInputs
}

// Digest renders the sidecar representation ("sha256:" + full hex).
func (f Fingerprint) Digest() string { return "sha256:" + f.Hex }

// FingerprintOptions configures ComputeFingerprint.
type FingerprintOptions struct {
	Clock         func() time.Time
	Currency      string
	PrivacyMasked bool
	ProfileID     string
	Prefs         WidgetPrefs
	Sync          *WidgetSyncSummary
	HorizonDays   int
}

// ErrFingerprintUnavailable reports that the store could not be read.
var ErrFingerprintUnavailable = errors.New("widgets: fingerprint unavailable")

// ComputeFingerprint hashes the persisted ledger identity (audit chain head,
// changelog head, entries rowid), the build inputs and the sync summary.
// It never reads time.Now: the caller injects the clock.
func ComputeFingerprint(ctx context.Context, st *store.Store, opts FingerprintOptions) (Fingerprint, error) {
	if st == nil {
		return Fingerprint{}, ErrFingerprintUnavailable
	}
	if opts.Clock == nil {
		return Fingerprint{}, errors.New("widgets: clock is required")
	}
	if ctx == nil {
		ctx = context.Background()
	}
	inputs := FingerprintInputs{
		Version:        1,
		Builder:        BuilderVersion,
		AsOfDate:       opts.Clock().In(model.Shanghai).Format(time.DateOnly),
		Currency:       normalizeCurrency(opts.Currency),
		Masked:         opts.PrivacyMasked,
		ProfileID:      profileIDOr(opts.ProfileID),
		BuilderHorizon: NormalizeHorizonDays(opts.HorizonDays),
	}
	prefsHash, err := PrefsDigest(opts.Prefs)
	if err != nil {
		return Fingerprint{}, err
	}
	inputs.PrefsHash = prefsHash

	sync := opts.Sync
	if sync == nil {
		loaded, lerr := LoadSyncSummary(ctx, st, inputs.ProfileID)
		if lerr != nil {
			return Fingerprint{}, lerr
		}
		sync = &loaded
	}
	inputs.Sync = FingerprintSync{
		Mode:          sync.Mode,
		Status:        sync.Status,
		LastSyncedAt:  sync.LastSyncedAt,
		PendingPush:   sync.PendingPushCount,
		OpenConflicts: sync.OpenConflictsCount,
	}

	if err := st.WithReadTx(ctx, func(tx *sql.Tx) error {
		return scanFingerprintRows(ctx, tx, &inputs)
	}); err != nil {
		return Fingerprint{}, fmt.Errorf("widgets: fingerprint query: %w", err)
	}

	canonical, err := json.Marshal(inputs)
	if err != nil {
		return Fingerprint{}, fmt.Errorf("widgets: canonicalize fingerprint: %w", err)
	}
	sum := sha256.Sum256(canonical)
	fhex := hex.EncodeToString(sum[:])
	return Fingerprint{Hex: fhex, ContentRev: fhex[:16], Inputs: inputs}, nil
}

func scanFingerprintRows(ctx context.Context, tx *sql.Tx, inputs *FingerprintInputs) error {
	hasAudit := hasTableTx(ctx, tx, "audit_events")
	hasChangelog := hasTableTx(ctx, tx, "changelog")
	hasEntries := hasTableTx(ctx, tx, "ledger_entries")

	if hasAudit {
		if err := tx.QueryRowContext(ctx, `
			SELECT COALESCE((SELECT rowid      FROM audit_events ORDER BY rowid DESC LIMIT 1), 0),
			       COALESCE((SELECT event_hash FROM audit_events ORDER BY rowid DESC LIMIT 1), '')`,
		).Scan(&inputs.AuditRowID, &inputs.AuditHead); err != nil {
			return err
		}
	}
	if hasChangelog {
		if err := tx.QueryRowContext(ctx, `SELECT COALESCE((SELECT MAX(seq) FROM changelog), 0)`).
			Scan(&inputs.ChangelogSeq); err != nil {
			return err
		}
	}
	if hasEntries {
		if err := tx.QueryRowContext(ctx, `SELECT COALESCE((SELECT MAX(rowid) FROM ledger_entries), 0)`).
			Scan(&inputs.EntriesRowID); err != nil {
			return err
		}
	}
	return nil
}

// PrefsDigest canonicalises widget prefs into "sha256:<hex of canonical JSON>".
// json.Marshal on a struct with a fixed field order and a slice of structs is
// deterministic, so the digest is stable across processes.
func PrefsDigest(prefs WidgetPrefs) (string, error) {
	normalized := normalizePrefs(prefs)
	raw, err := json.Marshal(normalized)
	if err != nil {
		return "", fmt.Errorf("widgets: marshal prefs: %w", err)
	}
	sum := sha256.Sum256(raw)
	return "sha256:" + hex.EncodeToString(sum[:]), nil
}

// LoadSyncSummary reads the sync slice from the store (local_only when absent).
func LoadSyncSummary(ctx context.Context, st *store.Store, profileID string) (WidgetSyncSummary, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	var out WidgetSyncSummary
	err := st.WithReadTx(ctx, func(tx *sql.Tx) error {
		out = loadSyncSummaryTx(ctx, tx, profileIDOr(profileID))
		return nil
	})
	if err != nil {
		return WidgetSyncSummary{}, fmt.Errorf("widgets: load sync summary: %w", err)
	}
	return out, nil
}

func normalizeCurrency(ccy string) string {
	c := strings.ToUpper(strings.TrimSpace(ccy))
	if len(c) != 3 {
		return "CNY"
	}
	return c
}

func profileIDOr(id string) string {
	if strings.TrimSpace(id) == "" {
		return "default"
	}
	return strings.TrimSpace(id)
}
