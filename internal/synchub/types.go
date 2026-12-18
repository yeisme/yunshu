package synchub

import (
	"errors"
	"fmt"
)

// Machine-readable error codes defined by CONTRACT.md §2 and spec/remote-auth-agent-v3.md.
const (
	CodeInvalidArgument     = "YUNSHU_INVALID_ARGUMENT"
	CodeAuthInvalid         = "YUNSHU_AUTH_INVALID"
	CodeAuthLocked          = "YUNSHU_AUTH_LOCKED"
	CodeDeviceRevoked       = "YUNSHU_DEVICE_REVOKED"
	CodeScopeDenied         = "YUNSHU_SCOPE_DENIED"
	CodeRateLimited         = "YUNSHU_RATE_LIMITED"
	CodeStorageUnavailable  = "YUNSHU_STORAGE_UNAVAILABLE"
	CodeApprovalPending     = "YUNSHU_APPROVAL_PENDING"
	CodeApprovalRejected    = "YUNSHU_APPROVAL_REJECTED"
	CodeQuotaExceeded       = "YUNSHU_QUOTA_EXCEEDED"
	CodeNetworkPolicyDenied = "YUNSHU_NETWORK_POLICY_DENIED"
	CodePasskeyRequired     = "YUNSHU_PASSKEY_REQUIRED"
	CodeGuestExpired        = "YUNSHU_GUEST_EXPIRED"
	CodeHostLedgerRequired  = "YUNSHU_HOST_LEDGER_REQUIRED"
	CodeNotFound            = "YUNSHU_NOT_FOUND"
	CodeConflict            = "YUNSHU_CONFLICT"
	CodePayloadTooLarge     = "YUNSHU_PAYLOAD_TOO_LARGE"
	CodeWebDisabled         = "YUNSHU_WEB_DISABLED"
	CodeInternal            = "YUNSHU_INTERNAL"
)

// Sentinel errors for callers and HTTP status mapping.
var (
	ErrInvalidArgument     = errors.New(CodeInvalidArgument)
	ErrAuthInvalid         = errors.New(CodeAuthInvalid)
	ErrAuthLocked          = errors.New(CodeAuthLocked)
	ErrDeviceRevoked       = errors.New(CodeDeviceRevoked)
	ErrCSRFRequired        = errors.New("YUNSHU_CSRF_REQUIRED")
	ErrScopeDenied         = errors.New(CodeScopeDenied)
	ErrRateLimited         = errors.New(CodeRateLimited)
	ErrStorageUnavailable  = errors.New(CodeStorageUnavailable)
	ErrApprovalPending     = errors.New(CodeApprovalPending)
	ErrApprovalRejected    = errors.New(CodeApprovalRejected)
	ErrQuotaExceeded       = errors.New(CodeQuotaExceeded)
	ErrNetworkPolicyDenied = errors.New(CodeNetworkPolicyDenied)
	ErrPasskeyRequired     = errors.New(CodePasskeyRequired)
	ErrGuestExpired        = errors.New(CodeGuestExpired)
	ErrHostLedgerRequired  = errors.New(CodeHostLedgerRequired)
	ErrNotFound            = errors.New(CodeNotFound)
	ErrConflict            = errors.New(CodeConflict)
	ErrPayloadTooLarge     = errors.New(CodePayloadTooLarge)
	ErrWebDisabled         = errors.New(CodeWebDisabled)
	ErrVaultNotInit        = errors.New("vault is not initialized")
	ErrClockRequired       = errors.New("clock function is required")
	ErrUnsupportedVersion  = errors.New("unsupported pairing URI version")
)

// Canonical credential prefixes for Unified Principal isolation.
const (
	SessionAccessTokenPrefix  = "ys_acc_"
	SessionRefreshTokenPrefix = "ys_ref_"
	AgentMCPKeyPrefix         = "ys_mcp_"
	AgentCLIKeyPrefix         = "ys_cli_"
	AgentAnyKeyPrefix         = "ys_agt_"
	GuestPassPrefix           = "ysg_"
)

const (
	// ServiceName is the public service identifier reported by /v1/healthz.
	ServiceName = "yunshu-hub"
	// ServiceVersion is the v2 protocol version reported by /v1/healthz.
	ServiceVersion = "2.0.0"

	DefaultProfileID = "default"
	MaxJSONBodyBytes = 4 << 20  // 4 MiB
	MaxBlobBytes     = 16 << 20 // 16 MiB
	MaxPullLimit     = 500
)

// KDFParams defines the Argon2id parameters used for vault key derivation.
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

// Validate ensures Argon2id parameters are bounded and safe.
func (p KDFParams) Validate() error {
	if p.Parallelism == 0 || p.Parallelism > 32 {
		return fmt.Errorf("%w: invalid parallelism %d", ErrInvalidArgument, p.Parallelism)
	}
	if p.Iterations == 0 || p.Iterations > 64 {
		return fmt.Errorf("%w: invalid iterations %d", ErrInvalidArgument, p.Iterations)
	}
	if p.MemoryKiB < 8*uint32(p.Parallelism) || p.MemoryKiB > 1024*1024 {
		return fmt.Errorf("%w: invalid memory_kib %d", ErrInvalidArgument, p.MemoryKiB)
	}
	if p.KeyLen != 32 {
		return fmt.Errorf("%w: key_len must be 32", ErrInvalidArgument)
	}
	return nil
}

// PairingPayload carries only public connection metadata encoded in yunshu-sync://v2 URIs.
type PairingPayload struct {
	V          int      `json:"v"`
	HubID      string   `json:"hub_id"`
	HubName    string   `json:"hub_name"`
	URLs       []string `json:"urls"`
	CertFP     string   `json:"cert_fp,omitempty"`
	WebEnabled bool     `json:"web_enabled"`
	IssuedAt   string   `json:"issued_at"`
}

// PairingInfo bundles the pairing payload, encoded URI, rendered QR variants,
// ranked URL candidates, and optional LAN approval code.
type PairingInfo struct {
	Payload           PairingPayload    `json:"payload"`
	URI               string            `json:"uri"`
	QRSVG             string            `json:"qr_svg"`
	QRASCII           string            `json:"qr_ascii"`
	URLCandidates     []HubURLCandidate `json:"url_candidates"`
	PairCode          string            `json:"pair_code,omitempty"`
	PairCodeExpiresAt string            `json:"pair_code_expires_at,omitempty"`
}

// HubURLCandidate is one ranked hub connection address. It is host-side
// metadata only: PairingPayload keeps its frozen field set, so candidate
// ranking reaches clients exclusively through the order of `urls`.
type HubURLCandidate struct {
	URL            string   `json:"url"`
	Kind           string   `json:"kind"`            // HostKind
	Interface      string   `json:"interface"`       // may be empty (public_url, loopback)
	Rank           int      `json:"rank"`            // lower is better
	InPairingURI   bool     `json:"in_pairing_uri"`  // false for virtual interfaces
	RecommendedFor []string `json:"recommended_for"` // "native", "pwa"
	SecureContext  bool     `json:"secure_context"`  // https and host is not a bare IP
	Note           string   `json:"note"`            // e.g. "疑似运营商 CGNAT"
}

// HealthResponse is returned by GET /v1/healthz.
type HealthResponse struct {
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

// PairRequest is accepted by POST /v1/vault/pair.
type PairRequest struct {
	AuthProof       string `json:"auth_proof"`
	Password        string `json:"password,omitempty"`
	DeviceName      string `json:"device_name"`
	Platform        string `json:"platform"`
	ClientDeviceID  string `json:"client_device_id,omitempty"`
	PairCode        string `json:"pair_code,omitempty"`
	WrappedDataKey  string `json:"wrapped_data_key,omitempty"`
	WrappedKeyNonce string `json:"wrapped_key_nonce,omitempty"`
	SetCookie       bool   `json:"set_cookie,omitempty"`
}

// PairResponse is returned by POST /v1/vault/pair and POST /v1/vault/refresh.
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

// RefreshRequest is accepted by POST /v1/vault/refresh.
type RefreshRequest struct {
	RefreshToken string `json:"refresh_token"`
	SetCookie    bool   `json:"set_cookie,omitempty"`
}

// DeviceRecord represents one paired client device.
type DeviceRecord struct {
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

// DevicesResponse is returned by GET /v1/devices.
type DevicesResponse struct {
	Devices []DeviceRecord `json:"devices"`
}

// SyncStateResponse is returned by GET /v1/sync/state.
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

// SyncKeyRequest is accepted by POST /v1/sync/key.
type SyncKeyRequest struct {
	WrappedDataKey   string `json:"wrapped_data_key"`
	WrappedKeyNonce  string `json:"wrapped_key_nonce"`
	ExpectedPrevHash string `json:"expected_prev_hash,omitempty"`
}

// PushEnvelope is an opaque E2EE change envelope pushed by a client.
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

// PushRequest is accepted by POST /v1/sync/push.
type PushRequest struct {
	ProfileID string         `json:"profile_id"`
	Envelopes []PushEnvelope `json:"envelopes"`
}

// AcceptedEnvelope records the server sequence assigned to an accepted change_id.
type AcceptedEnvelope struct {
	ChangeID string `json:"change_id"`
	Seq      int64  `json:"seq"`
}

// PushResponse is returned by POST /v1/sync/push.
type PushResponse struct {
	Accepted     []AcceptedEnvelope `json:"accepted"`
	DuplicateIDs []string           `json:"duplicate_ids"`
	HeadSeq      int64              `json:"head_seq"`
}

// PullEnvelope is an opaque E2EE change envelope returned by GET /v1/sync/pull.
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

// PullResponse is returned by GET /v1/sync/pull.
type PullResponse struct {
	Envelopes []PullEnvelope `json:"envelopes"`
	NextSeq   int64          `json:"next_seq"`
	HeadSeq   int64          `json:"head_seq"`
	HasMore   bool           `json:"has_more"`
}

// BlobUploadResponse is returned by PUT /v1/sync/blobs/{sha256}.
type BlobUploadResponse struct {
	SHA256    string `json:"sha256"`
	SizeBytes int64  `json:"size_bytes"`
	Created   bool   `json:"created"`
}

// ShortcutsQuickCaptureRequest is accepted by POST /v1/shortcuts/quick-capture.
type ShortcutsQuickCaptureRequest struct {
	Text           string `json:"text"`
	IdempotencyKey string `json:"idempotency_key"`
}

// ShortcutsQuickCaptureResponse is returned by POST /v1/shortcuts/quick-capture.
type ShortcutsQuickCaptureResponse struct {
	EntryID      string `json:"entry_id"`
	BusinessDate string `json:"business_date"`
	AmountMinor  int64  `json:"amount_minor"`
	Currency     string `json:"currency"`
	Direction    string `json:"direction"`
	MerchantName string `json:"merchant_name"`
	Status       string `json:"status"`
}

// HostConfig configures a Manager instance for embedded desktop or standalone yunshud hosting.
type HostConfig struct {
	DataDir             string `json:"data_dir"`
	ListenAddr          string `json:"listen_addr"`
	PublicURL           string `json:"public_url,omitempty"`
	HubName             string `json:"hub_name,omitempty"`
	WebEnabled          bool   `json:"web_enabled"`
	TLSSelfSigned       bool   `json:"tls_self_signed"`
	TLSCertPath         string `json:"tls_cert_path,omitempty"`
	TLSKeyPath          string `json:"tls_key_path,omitempty"`
	RequirePairApproval bool   `json:"require_pair_approval"`
}

// HostStatus summarizes the live state of a managed sync hub host.
type HostStatus struct {
	Running         bool              `json:"running"`
	HubID           string            `json:"hub_id"`
	HubName         string            `json:"hub_name"`
	Initialized     bool              `json:"initialized"`
	WebEnabled      bool              `json:"web_enabled"`
	SeparateE2EE    bool              `json:"separate_e2ee"`
	ListenAddr      string            `json:"listen_addr"`
	BoundAddr       string            `json:"bound_addr,omitempty"`
	URLs            []string          `json:"urls"`
	URLCandidates   []HubURLCandidate `json:"url_candidates"`
	CertFP          string            `json:"cert_fp,omitempty"`
	DeviceCount     int               `json:"device_count"`
	HeadSeq         int64             `json:"head_seq"`
	EnvelopeCount   int64             `json:"envelope_count"`
	BlobCount       int64             `json:"blob_count"`
	HasWrappedKey   bool              `json:"has_wrapped_key"`
	Capabilities    []string          `json:"capabilities"`
	PairingRequired bool              `json:"pairing_required"`
}

// PrincipalKind identifies the security class of an authenticated caller.
type PrincipalKind string

const (
	PrincipalDeviceSession PrincipalKind = "device_session"
	PrincipalAgentKey      PrincipalKind = "agent_key"
	PrincipalIngressToken  PrincipalKind = "ingress_token"
	PrincipalGuestPass     PrincipalKind = "guest_pass"
)

// NetworkZone classifies the origin network tier of a client IP.
const (
	NetworkZoneLoopback  = "loopback"
	NetworkZoneLAN       = "lan"
	NetworkZoneTailscale = "tailscale"
	NetworkZonePublic    = "public"
)

// Principal identifies an authenticated caller across all synchub surfaces.
// For device_session principals, DeviceID mirrors SubjectID for backward
// compatibility with existing sync and RPC gateway callers.
type Principal struct {
	Kind        PrincipalKind `json:"kind"`
	HubID       string        `json:"hub_id"`
	SubjectID   string        `json:"subject_id"` // device_id / key_id / token_id / pass_id
	DeviceID    string        `json:"device_id,omitempty"`
	SessionID   string        `json:"session_id,omitempty"`
	ActorLabel  string        `json:"actor_label,omitempty"`
	Scopes      []string      `json:"scopes,omitempty"`
	ViaCookie   bool          `json:"via_cookie,omitempty"`
	PasskeyUsed bool          `json:"passkey_used,omitempty"`
	NetworkZone string        `json:"network_zone,omitempty"` // loopback | lan | tailscale | public
	ClientIP    string        `json:"client_ip,omitempty"`
}

// ErrorResponse is the standard JSON error envelope.
type ErrorResponse struct {
	Error string `json:"error"`
	Code  string `json:"code"`
}
