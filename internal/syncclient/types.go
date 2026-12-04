package syncclient

import (
	"encoding/json"
	"fmt"
	"net/http"
	"time"
)

const (
	// PermissionSyncLWW is recorded in audit_events.permission_used whenever
	// field-level last-write-wins conflict resolution mutates local state.
	PermissionSyncLWW  = "sync.lww"
	PermissionSyncPull = "sync.pull"

	ActionSyncConflictResolve  = "sync.conflict.resolve"
	ActionSyncConflictOverride = "sync.conflict.override"
	ActionSyncPullApply        = "sync.pull.apply"

	EntityTypeSyncConflict = "sync_conflict"

	defaultPullBatchLimit = 500
	defaultPushBatchLimit = 200
)

// Config configures a sync client instance.
type Config struct {
	ServerURL      string
	ProfileID      string
	DeviceName     string
	DevicePlatform string
	HTTPClient     *http.Client
	Keychain       KeychainStore
	KeychainSvc    string
	Clock          func() time.Time
	// Optional KDF override (zero uses OWASP/RFC 9106 interactive default: 64 MiB, t=3, p=1).
	KDFMemoryKiB   uint32
	KDFTime        uint32
	KDFParallelism uint8
}

// Status reports the local + remote synchronization state for UI/web bindings.
// LastSyncedAt is nil when no sync has completed yet (UI renders "—", never 0).
type Status struct {
	Configured     bool    `json:"configured"`
	Authenticated  bool    `json:"authenticated"`
	E2EUnlocked    bool    `json:"e2e_unlocked"`
	ServerURL      string  `json:"server_url"`
	UserID         string  `json:"user_id"`
	Email          string  `json:"email"`
	DeviceID       string  `json:"device_id"`
	DeviceName     string  `json:"device_name"`
	CursorSeq      int64   `json:"cursor_seq"`
	ServerSeq      int64   `json:"server_seq"`
	PendingChanges int     `json:"pending_changes"`
	ConflictCount  int     `json:"conflict_count"`
	LastSyncedAt   *string `json:"last_synced_at"`
	TokenCustody   string  `json:"token_custody"`
	LastError      string  `json:"last_error,omitempty"`
}

// PushResult summarizes one Push call.
type PushResult struct {
	PushedCount    int    `json:"pushed_count"`
	BatchesSent    int    `json:"batches_sent"`
	Replayed       bool   `json:"replayed"`
	ServerSeq      int64  `json:"server_seq"`
	IdempotencyKey string `json:"idempotency_key,omitempty"`
}

// PullResult summarizes one Pull call.
type PullResult struct {
	PulledCount   int              `json:"pulled_count"`
	SkippedSelf   int              `json:"skipped_self"`
	ConflictCount int              `json:"conflict_count"`
	CursorSeq     int64            `json:"cursor_seq"`
	ServerSeq     int64            `json:"server_seq"`
	Conflicts     []ConflictRecord `json:"conflicts"`
}

// PushPullResult summarizes a complete PushPull round-trip.
type PushPullResult struct {
	PushedCount   int              `json:"pushed_count"`
	PulledCount   int              `json:"pulled_count"`
	ConflictCount int              `json:"conflict_count"`
	ServerSeq     int64            `json:"server_seq"`
	CursorSeq     int64            `json:"cursor_seq"`
	SyncedAt      string           `json:"synced_at"`
	Conflicts     []ConflictRecord `json:"conflicts"`
}

// FieldConflict records a single field that was modified concurrently to different values.
type FieldConflict struct {
	Field        string `json:"field"`
	BaseValue    any    `json:"base_value"`
	LocalValue   any    `json:"local_value"`
	RemoteValue  any    `json:"remote_value"`
	Winner       string `json:"winner"` // "local" | "remote"
	WinningValue any    `json:"winning_value"`
	LosingValue  any    `json:"losing_value"`
}

// ConflictRecord is a durable, E2E-syncable record of a field-level LWW conflict resolution.
type ConflictRecord struct {
	ConflictID        string          `json:"conflict_id"`
	EntityType        string          `json:"entity_type"`
	EntityID          string          `json:"entity_id"`
	BaseRevision      int64           `json:"base_revision"`
	ServerRevision    int64           `json:"server_revision"`
	ResolvedRevision  int64           `json:"resolved_revision"`
	LocalDeviceID     string          `json:"local_device_id"`
	RemoteDeviceID    string          `json:"remote_device_id"`
	WinnerDeviceID    string          `json:"winner_device_id"`
	ConflictingFields []FieldConflict `json:"conflicting_fields"`
	LocalSnapshot     json.RawMessage `json:"local_snapshot"`
	RemoteSnapshot    json.RawMessage `json:"remote_snapshot"`
	MergedSnapshot    json.RawMessage `json:"merged_snapshot"`
	AuditID           string          `json:"audit_id"`
	Resolution        string          `json:"resolution"` // "lww"
	Status            string          `json:"status"`     // "recorded"
	CreatedAt         string          `json:"created_at"`
}

// ConflictFieldChoice selects which side ("local" | "remote") wins for one conflicting field.
type ConflictFieldChoice struct {
	Field string `json:"field"`
	Side  string `json:"side"` // "local" | "remote"
}

// OverrideConflictResult summarizes an explicit user field override on a recorded/accepted conflict.
type OverrideConflictResult struct {
	ConflictID       string         `json:"conflict_id"`
	EntityType       string         `json:"entity_type"`
	EntityID         string         `json:"entity_id"`
	ResolvedRevision int64          `json:"resolved_revision"`
	Status           string         `json:"status"` // "overridden"
	AuditID          string         `json:"audit_id"`
	Conflict         ConflictRecord `json:"conflict"`
}

// HubDevice describes a device registered under the authenticated Hub user account.
type HubDevice struct {
	DeviceID   string `json:"device_id"`
	DeviceName string `json:"device_name"`
	Platform   string `json:"platform"`
	Status     string `json:"status"`
	CreatedAt  string `json:"created_at"`
	LastSeenAt string `json:"last_seen_at,omitempty"`
	RevokedAt  string `json:"revoked_at,omitempty"`
	Current    bool   `json:"current"`
}

// HubSession describes a session registered under the authenticated Hub user account.
type HubSession struct {
	SessionID  string `json:"session_id"`
	DeviceID   string `json:"device_id"`
	DeviceName string `json:"device_name,omitempty"`
	Status     string `json:"status"`
	CreatedAt  string `json:"created_at"`
	ExpiresAt  string `json:"expires_at"`
	RevokedAt  string `json:"revoked_at,omitempty"`
	Current    bool   `json:"current"`
}

// AuthResult contains sanitized account/session metadata returned after RegisterAndLogin / Login.
// Raw access/refresh tokens and plaintext keys are NEVER included here.
type AuthResult struct {
	UserID         string `json:"user_id"`
	Email          string `json:"email"`
	DeviceID       string `json:"device_id"`
	DeviceName     string `json:"device_name"`
	SessionID      string `json:"session_id"`
	TokenCustody   string `json:"token_custody"`
	E2EUnlocked    bool   `json:"e2e_unlocked"`
	WrappedDataKey string `json:"wrapped_data_key"`
}

// ---- Wire Protocol DTOs (matching server/internal/auth & server/internal/sync 1:1) ----

type serverErrorEnvelope struct {
	RequestID      string                 `json:"request_id,omitempty"`
	ServerSeq      int64                  `json:"server_seq,omitempty"`
	ServerRevision *int64                 `json:"server_revision,omitempty"`
	Conflicts      []ServerConflictDetail `json:"conflicts,omitempty"`
	Error          struct {
		Code      string `json:"code"`
		Message   string `json:"message"`
		Retryable bool   `json:"retryable"`
	} `json:"error"`
}

// ServerConflictDetail mirrors server/internal/sync.ConflictDetail from HTTP 409 responses.
type ServerConflictDetail struct {
	EntityType     string `json:"entity_type"`
	EntityID       string `json:"entity_id"`
	BaseRevision   int64  `json:"base_revision"`
	ServerRevision int64  `json:"server_revision"`
	ServerSeq      int64  `json:"server_seq"`
	Status         string `json:"status"`
}

// RevisionConflictError is returned by Push when the server responds with 409 YUNSHU_REVISION_CONFLICT.
type RevisionConflictError struct {
	Code           string
	Message        string
	ServerSeq      int64
	ServerRevision int64
	Conflicts      []ServerConflictDetail
}

func (e *RevisionConflictError) Error() string {
	return fmt.Sprintf("%s (server_seq=%d, conflicts=%d): %s", e.Code, e.ServerSeq, len(e.Conflicts), e.Message)
}

// ServerAPIError captures non-2xx responses from yunshud.
type ServerAPIError struct {
	HTTPStatus int
	Code       string
	Message    string
	Retryable  bool
}

func (e *ServerAPIError) Error() string {
	return fmt.Sprintf("sync server HTTP %d %s: %s", e.HTTPStatus, e.Code, e.Message)
}

type serverRegisterRequest struct {
	Email          string    `json:"email"`
	Password       string    `json:"password"`
	WrappedDataKey string    `json:"wrapped_data_key"`
	KDFParams      KDFParams `json:"kdf_params"`
}

type serverRegisterResponse struct {
	UserID         string          `json:"user_id"`
	Email          string          `json:"email"`
	WrappedDataKey string          `json:"wrapped_data_key"`
	KDFParams      json.RawMessage `json:"kdf_params"`
	Status         string          `json:"status"`
	CreatedAt      string          `json:"created_at"`
}

type serverLoginRequest struct {
	Email          string `json:"email"`
	Password       string `json:"password"`
	DeviceID       string `json:"device_id,omitempty"`
	DeviceName     string `json:"device_name,omitempty"`
	DevicePlatform string `json:"device_platform,omitempty"`
}

type serverAuthTokenResponse struct {
	UserID           string          `json:"user_id"`
	DeviceID         string          `json:"device_id"`
	SessionID        string          `json:"session_id"`
	AccessToken      string          `json:"access_token"`
	RefreshToken     string          `json:"refresh_token"`
	TokenType        string          `json:"token_type"`
	ExpiresIn        int64           `json:"expires_in"`
	AccessExpiresAt  string          `json:"access_expires_at"`
	RefreshExpiresAt string          `json:"refresh_expires_at"`
	WrappedDataKey   string          `json:"wrapped_data_key"`
	KDFParams        json.RawMessage `json:"kdf_params"`
}

type serverPushChange struct {
	EntityType      string `json:"entity_type"`
	EntityID        string `json:"entity_id"`
	Op              string `json:"op"`
	BaseRevision    int64  `json:"base_revision"`
	Ciphertext      string `json:"ciphertext"`
	Nonce           string `json:"nonce,omitempty"`
	KeyVersion      int    `json:"key_version,omitempty"`
	ClientUpdatedAt string `json:"client_updated_at,omitempty"`
}

type serverPushRequest struct {
	IdempotencyKey string             `json:"idempotency_key"`
	Changes        []serverPushChange `json:"changes"`
}

type serverAppliedChange struct {
	ChangeID   string `json:"change_id"`
	EntityType string `json:"entity_type"`
	EntityID   string `json:"entity_id"`
	Op         string `json:"op"`
	Revision   int64  `json:"revision"`
	Seq        int64  `json:"seq"`
	Status     string `json:"status"`
}

type serverPushResponse struct {
	IdempotencyKey string                `json:"idempotency_key"`
	Replayed       bool                  `json:"replayed"`
	ServerSeq      int64                 `json:"server_seq"`
	AuditID        string                `json:"audit_id"`
	Applied        []serverAppliedChange `json:"applied"`
}

type serverChangeRecord struct {
	ChangeID        string  `json:"change_id"`
	Seq             int64   `json:"seq"`
	DeviceID        string  `json:"device_id"`
	EntityType      string  `json:"entity_type"`
	EntityID        string  `json:"entity_id"`
	Op              string  `json:"op"`
	Revision        int64   `json:"revision"`
	Status          string  `json:"status"`
	Ciphertext      string  `json:"ciphertext"`
	Nonce           string  `json:"nonce,omitempty"`
	KeyVersion      int     `json:"key_version"`
	ClientUpdatedAt *string `json:"client_updated_at,omitempty"`
	CreatedAt       string  `json:"created_at"`
}

type serverPullResponse struct {
	Changes   []serverChangeRecord `json:"changes"`
	NextSeq   int64                `json:"next_seq"`
	ServerSeq int64                `json:"server_seq"`
	HasMore   bool                 `json:"has_more"`
}

type serverStateResponse struct {
	UserID         string           `json:"user_id"`
	ServerSeq      int64            `json:"server_seq"`
	TotalEntities  int64            `json:"total_entities"`
	ActiveEntities int64            `json:"active_entities"`
	VoidedEntities int64            `json:"voided_entities"`
	EntityCounts   map[string]int64 `json:"entity_counts"`
	LastPushedAt   *string          `json:"last_pushed_at"`
	DeviceCount    int64            `json:"device_count"`
}

// encryptedEntityEnvelope is the plaintext JSON structure encrypted into serverPushChange.Ciphertext.
// Never sent unencrypted over the wire; server sees only AES-256-GCM ciphertext + nonce.
type encryptedEntityEnvelope struct {
	SchemaVersion   int             `json:"v"`
	EntityType      string          `json:"entity_type"`
	EntityID        string          `json:"entity_id"`
	Op              string          `json:"op"`
	LocalOp         string          `json:"local_op"`
	ClientUpdatedAt string          `json:"client_updated_at"`
	DeviceID        string          `json:"device_id"`
	Snapshot        json.RawMessage `json:"snapshot"`
	Extra           json.RawMessage `json:"extra,omitempty"` // e.g. venture link intent metadata
}
