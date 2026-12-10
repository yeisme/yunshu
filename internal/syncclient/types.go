package syncclient

import (
	"encoding/json"
	"errors"
	"fmt"
)

const (
	// DefaultProfileID is used when callers omit ProfileID.
	DefaultProfileID = "default"
	// CurrentEnvelopeVersion is the wire envelope format version (CONTRACT.md §2.3).
	CurrentEnvelopeVersion = 2
	// DefaultPushBatchSize caps envelopes pushed in one HTTP request.
	DefaultPushBatchSize = 250
	// DefaultPullLimit caps envelopes pulled per page.
	DefaultPullLimit = 500
	// MaxBlobBytes matches CONTRACT.md §2.3 (16 MiB).
	MaxBlobBytes = 16 << 20
)

var (
	// ErrNotPaired indicates the local profile is not paired with a sync hub.
	ErrNotPaired = errors.New("syncclient: profile is not paired with a sync hub")
	// ErrInvalidPairingURI indicates a malformed or unsafe yunshu-sync://v2 URI.
	ErrInvalidPairingURI = errors.New("syncclient: invalid pairing URI")
	// ErrCertFingerprintMismatch indicates the hub TLS leaf cert did not match the pinned SHA-256 digest.
	ErrCertFingerprintMismatch = errors.New("syncclient: TLS certificate fingerprint mismatch")
	// ErrDeviceRevoked indicates the hub revoked this device or its session.
	ErrDeviceRevoked = errors.New("syncclient: device revoked by sync hub")
	// ErrAuthInvalid indicates invalid vault credentials or expired/rejected session.
	ErrAuthInvalid = errors.New("syncclient: authentication failed")
	// ErrAuthLocked indicates the hub temporarily locked pairing attempts.
	ErrAuthLocked = errors.New("syncclient: authentication temporarily locked")
	// ErrDecryptFailed indicates AES-256-GCM verification failure (wrong key or tampered AAD/ciphertext).
	ErrDecryptFailed = errors.New("syncclient: envelope or blob decryption failed")
	// ErrCustodyNotFound indicates no stored custody bundle exists for the requested profile/hub.
	ErrCustodyNotFound = errors.New("syncclient: custody bundle not found")
	// ErrCustodyUnavailable indicates no native OS credential store is available on this platform.
	ErrCustodyUnavailable = errors.New("syncclient: native credential custody unavailable")
	// ErrConflictNotFound indicates the requested sync conflict ID does not exist.
	ErrConflictNotFound = errors.New("syncclient: conflict not found")
)

// APIError captures a structured HTTP error envelope returned by the sync hub.
type APIError struct {
	StatusCode int
	Code       string `json:"code"`
	Message    string `json:"error"`
}

func (e *APIError) Error() string {
	if e == nil {
		return ""
	}
	if e.Code != "" {
		return fmt.Sprintf("sync hub error (%d %s): %s", e.StatusCode, e.Code, e.Message)
	}
	return fmt.Sprintf("sync hub error (%d): %s", e.StatusCode, e.Message)
}

func (e *APIError) Unwrap() error {
	if e == nil {
		return nil
	}
	switch e.Code {
	case "YUNSHU_DEVICE_REVOKED":
		return ErrDeviceRevoked
	case "YUNSHU_AUTH_INVALID":
		return ErrAuthInvalid
	case "YUNSHU_AUTH_LOCKED":
		return ErrAuthLocked
	default:
		return nil
	}
}

// KDFParams defines Argon2id derivation parameters shared over GET /v1/healthz and /v1/sync/state.
type KDFParams struct {
	MemoryKiB   uint32 `json:"memory_kib"`
	Iterations  uint32 `json:"iterations"`
	Parallelism uint8  `json:"parallelism"`
	KeyLen      uint32 `json:"key_len"`
}

// DefaultKDFParams returns the production Argon2id parameters from CONTRACT.md §1.1.
func DefaultKDFParams() KDFParams {
	return KDFParams{
		MemoryKiB:   65536,
		Iterations:  3,
		Parallelism: 4,
		KeyLen:      32,
	}
}

// Validate checks that Argon2id parameters are safe and non-zero.
func (p KDFParams) Validate() error {
	if p.MemoryKiB < 8 || p.Iterations == 0 || p.Parallelism == 0 || p.KeyLen != 32 {
		return fmt.Errorf("invalid kdf_params: memory_kib=%d iterations=%d parallelism=%d key_len=%d",
			p.MemoryKiB, p.Iterations, p.Parallelism, p.KeyLen)
	}
	return nil
}

// PairingPayload represents the public connection metadata encoded in yunshu-sync://v2?data=...
// Per CONTRACT.md §1.2 it NEVER contains secrets or passwords.
type PairingPayload struct {
	V          int      `json:"v"`
	HubID      string   `json:"hub_id"`
	HubName    string   `json:"hub_name,omitempty"`
	URLs       []string `json:"urls"`
	CertFP     string   `json:"cert_fp,omitempty"`
	WebEnabled bool     `json:"web_enabled,omitempty"`
	IssuedAt   string   `json:"issued_at,omitempty"`
}

// HubHealth matches GET /v1/healthz from CONTRACT.md §2.1.
type HubHealth struct {
	OK                bool      `json:"ok"`
	Service           string    `json:"service"`
	Version           string    `json:"version"`
	HubID             string    `json:"hub_id"`
	HubName           string    `json:"hub_name"`
	Initialized       bool      `json:"initialized"`
	WebEnabled        bool      `json:"web_enabled"`
	SeparateE2EE      bool      `json:"separate_e2ee"`
	KDFSalt           string    `json:"kdf_salt"`
	E2EEKDFSalt       string    `json:"e2ee_kdf_salt,omitempty"`
	KDFParams         KDFParams `json:"kdf_params"`
	HasWrappedDataKey bool      `json:"has_wrapped_data_key"`
	CertFP            string    `json:"cert_fp,omitempty"`
	Capabilities      []string  `json:"capabilities"`
}

// ProbeResult reports reachability and health metadata for a candidate hub URL.
type ProbeResult struct {
	URL       string     `json:"url"`
	Reachable bool       `json:"reachable"`
	LatencyMS int64      `json:"latency_ms"`
	Health    *HubHealth `json:"health,omitempty"`
	Error     string     `json:"error,omitempty"`
}

// PairConfig holds user-provided parameters to pair the local profile with a sync hub.
type PairConfig struct {
	HubURL         string   `json:"hub_url"`
	CandidateURLs  []string `json:"candidate_urls,omitempty"`
	CertFP         string   `json:"cert_fp,omitempty"`
	Password       string   `json:"password"`
	SeparateE2EE   bool     `json:"separate_e2ee,omitempty"`
	E2EEPassphrase string   `json:"e2ee_passphrase,omitempty"`
	DeviceName     string   `json:"device_name"`
	Platform       string   `json:"platform"`
	ClientDeviceID string   `json:"client_device_id,omitempty"`
	PairCode       string   `json:"pair_code,omitempty"`
	ProfileID      string   `json:"profile_id,omitempty"`
}

// PairRequest matches POST /v1/vault/pair from CONTRACT.md §2.2.
type PairRequest struct {
	AuthProof       string `json:"auth_proof,omitempty"`
	Password        string `json:"password,omitempty"`
	DeviceName      string `json:"device_name"`
	Platform        string `json:"platform"`
	ClientDeviceID  string `json:"client_device_id,omitempty"`
	PairCode        string `json:"pair_code,omitempty"`
	WrappedDataKey  string `json:"wrapped_data_key,omitempty"`
	WrappedKeyNonce string `json:"wrapped_key_nonce,omitempty"`
	SetCookie       bool   `json:"set_cookie,omitempty"`
}

// PairResponse matches POST /v1/vault/pair 200 OK from CONTRACT.md §2.2.
type PairResponse struct {
	HubID            string `json:"hub_id"`
	DeviceID         string `json:"device_id"`
	SessionID        string `json:"session_id"`
	AccessToken      string `json:"access_token"`
	AccessExpiresAt  string `json:"access_expires_at"`
	RefreshToken     string `json:"refresh_token"`
	RefreshExpiresAt string `json:"refresh_expires_at"`
	WrappedDataKey   string `json:"wrapped_data_key"`
	WrappedKeyNonce  string `json:"wrapped_key_nonce"`
	HeadSeq          int64  `json:"head_seq"`
}

// RefreshRequest matches POST /v1/vault/refresh.
type RefreshRequest struct {
	RefreshToken string `json:"refresh_token"`
}

// RefreshResponse matches POST /v1/vault/refresh 200 OK.
type RefreshResponse struct {
	HubID            string `json:"hub_id,omitempty"`
	DeviceID         string `json:"device_id,omitempty"`
	SessionID        string `json:"session_id,omitempty"`
	AccessToken      string `json:"access_token"`
	AccessExpiresAt  string `json:"access_expires_at"`
	RefreshToken     string `json:"refresh_token"`
	RefreshExpiresAt string `json:"refresh_expires_at"`
	WrappedDataKey   string `json:"wrapped_data_key,omitempty"`
	WrappedKeyNonce  string `json:"wrapped_key_nonce,omitempty"`
	HeadSeq          int64  `json:"head_seq,omitempty"`
}

// SyncStateResponse matches GET /v1/sync/state from CONTRACT.md §2.3.
type SyncStateResponse struct {
	HubID           string    `json:"hub_id"`
	HeadSeq         int64     `json:"head_seq"`
	EnvelopeCount   int64     `json:"envelope_count"`
	BlobCount       int64     `json:"blob_count"`
	WrappedDataKey  string    `json:"wrapped_data_key"`
	WrappedKeyNonce string    `json:"wrapped_key_nonce"`
	KDFSalt         string    `json:"kdf_salt"`
	E2EEKDFSalt     string    `json:"e2ee_kdf_salt,omitempty"`
	KDFParams       KDFParams `json:"kdf_params"`
	DeviceID        string    `json:"device_id"`
}

// SyncKeyRequest matches POST /v1/sync/key from CONTRACT.md §2.3.
type SyncKeyRequest struct {
	WrappedDataKey   string `json:"wrapped_data_key"`
	WrappedKeyNonce  string `json:"wrapped_key_nonce"`
	ExpectedPrevHash string `json:"expected_prev_hash,omitempty"`
}

// SyncKeyResponse matches POST /v1/sync/key 200 OK.
type SyncKeyResponse struct {
	OK              bool   `json:"ok,omitempty"`
	WrappedDataKey  string `json:"wrapped_data_key,omitempty"`
	WrappedKeyNonce string `json:"wrapped_key_nonce,omitempty"`
	Updated         bool   `json:"updated,omitempty"`
}

// PushEnvelope matches one encrypted change item in POST /v1/sync/push.
type PushEnvelope struct {
	ChangeID    string `json:"change_id"`
	EntityType  string `json:"entity_type"`
	EntityID    string `json:"entity_id"`
	Op          string `json:"op"`
	ClientRev   int    `json:"client_rev"`
	EnvelopeVer int    `json:"envelope_ver"`
	Nonce       string `json:"nonce"`
	Ciphertext  string `json:"ciphertext"`
	OccurredAt  string `json:"occurred_at"`
}

// PushRequest matches POST /v1/sync/push request body.
type PushRequest struct {
	ProfileID string         `json:"profile_id"`
	Envelopes []PushEnvelope `json:"envelopes"`
}

// PushAccepted records the server sequence assigned to an accepted change_id.
type PushAccepted struct {
	ChangeID string `json:"change_id"`
	Seq      int64  `json:"seq"`
}

// PushResponse matches POST /v1/sync/push 200 OK.
type PushResponse struct {
	Accepted     []PushAccepted `json:"accepted"`
	DuplicateIDs []string       `json:"duplicate_ids"`
	HeadSeq      int64          `json:"head_seq"`
}

// PullEnvelope matches one encrypted change item returned by GET /v1/sync/pull.
type PullEnvelope struct {
	Seq         int64  `json:"seq"`
	ChangeID    string `json:"change_id"`
	DeviceID    string `json:"device_id"`
	ProfileID   string `json:"profile_id"`
	EntityType  string `json:"entity_type"`
	EntityID    string `json:"entity_id"`
	Op          string `json:"op"`
	ClientRev   int    `json:"client_rev"`
	EnvelopeVer int    `json:"envelope_ver"`
	Nonce       string `json:"nonce"`
	Ciphertext  string `json:"ciphertext"`
	OccurredAt  string `json:"occurred_at"`
}

// PullResponse matches GET /v1/sync/pull 200 OK.
type PullResponse struct {
	Envelopes []PullEnvelope `json:"envelopes"`
	NextSeq   int64          `json:"next_seq"`
	HeadSeq   int64          `json:"head_seq"`
	HasMore   bool           `json:"has_more"`
}

// BlobUploadResponse matches PUT /v1/sync/blobs/{sha256} 200 OK.
type BlobUploadResponse struct {
	SHA256    string `json:"sha256"`
	SizeBytes int64  `json:"size_bytes"`
	Created   bool   `json:"created"`
}

// RemoteDevice matches GET /v1/devices item from CONTRACT.md §2.2.
type RemoteDevice struct {
	DeviceID   string `json:"device_id"`
	DeviceName string `json:"device_name"`
	Platform   string `json:"platform"`
	Status     string `json:"status"`
	CreatedAt  string `json:"created_at"`
	LastSeenAt string `json:"last_seen_at"`
	LastIP     string `json:"last_ip"`
	RevokedAt  string `json:"revoked_at,omitempty"`
	Current    bool   `json:"current"`
}

// DeviceListResponse matches GET /v1/devices 200 OK.
type DeviceListResponse struct {
	Devices []RemoteDevice `json:"devices"`
}

// SyncStatus summarizes local sync state for UI bindings and widget snapshots.
type SyncStatus struct {
	Mode                   string `json:"mode"` // local_only | paired
	ProfileID              string `json:"profile_id"`
	HubID                  string `json:"hub_id,omitempty"`
	HubURL                 string `json:"hub_url,omitempty"`
	HubName                string `json:"hub_name,omitempty"`
	CertFP                 string `json:"cert_fp,omitempty"`
	DeviceID               string `json:"device_id,omitempty"`
	SessionID              string `json:"session_id,omitempty"`
	SeparateE2EE           bool   `json:"separate_e2ee"`
	Status                 string `json:"status"` // idle | syncing | error | disconnected | revoked
	LastSyncedAt           string `json:"last_synced_at,omitempty"`
	LastPushedChangelogSeq int64  `json:"last_pushed_changelog_seq"`
	LastPulledSeq          int64  `json:"last_pulled_seq"`
	PendingPushCount       int    `json:"pending_push_count"`
	DeferredCount          int    `json:"deferred_count"`
	OpenConflictsCount     int    `json:"open_conflicts_count"`
	CustodyMode            string `json:"custody_mode"`
	LastError              string `json:"last_error,omitempty"`
}

// SyncResult reports counts produced by a PushPull cycle.
type SyncResult struct {
	PushedCount     int    `json:"pushed_count"`
	PulledCount     int    `json:"pulled_count"`
	AppliedCount    int    `json:"applied_count"`
	DeferredCount   int    `json:"deferred_count"`
	ReplayedCount   int    `json:"replayed_count"`
	ConflictCount   int    `json:"conflict_count"`
	BlobsUploaded   int    `json:"blobs_uploaded"`
	BlobsDownloaded int    `json:"blobs_downloaded"`
	HeadSeq         int64  `json:"head_seq"`
	SyncedAt        string `json:"synced_at"`
}

// SyncConflict represents a persisted 3-way merge conflict in sync_conflicts.
type SyncConflict struct {
	ConflictID     string          `json:"conflict_id"`
	ProfileID      string          `json:"profile_id"`
	EntityType     string          `json:"entity_type"`
	EntityID       string          `json:"entity_id"`
	LocalRev       int             `json:"local_rev"`
	RemoteRev      int             `json:"remote_rev"`
	BaseJSON       json.RawMessage `json:"base_json"`
	LocalJSON      json.RawMessage `json:"local_json"`
	RemoteJSON     json.RawMessage `json:"remote_json"`
	MergedJSON     json.RawMessage `json:"merged_json"`
	ConflictFields []string        `json:"conflict_fields"`
	Status         string          `json:"status"` // open | accepted | overridden
	ResolutionJSON json.RawMessage `json:"resolution_json,omitempty"`
	CreatedAt      string          `json:"created_at"`
	ResolvedAt     string          `json:"resolved_at,omitempty"`
}

// OverrideConflictRequest resolves an open conflict by writing chosen fields back to SQLite.
type OverrideConflictRequest struct {
	ConflictID   string         `json:"conflict_id"`
	Strategy     string         `json:"strategy"` // keep_local | keep_remote | custom
	ChosenFields map[string]any `json:"chosen_fields,omitempty"`
}

// RealtimeEvent describes an event received from GET /v1/sync/events or watcher lifecycle.
type RealtimeEvent struct {
	Type       string `json:"type"` // sync_head | device_revoked | connected | error
	ProfileID  string `json:"profile_id,omitempty"`
	HeadSeq    int64  `json:"head_seq,omitempty"`
	DeviceID   string `json:"device_id,omitempty"`
	Error      string `json:"error,omitempty"`
	OccurredAt string `json:"occurred_at,omitempty"`
}
