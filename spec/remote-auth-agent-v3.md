# Yunshu Remote Auth v3, Remote Agent & Unified Hub Contract (`remote-auth-agent-v3`)

> **Authority**: Single canonical protocol and schema contract for Milestone M0–M3 across `internal/synchub`, `internal/mcpserver`, `internal/agentauth`, `internal/rpcgateway`, `server/cmd/yunshud`, `cmd/yunshu`, `cmd/yunshu-mcp`, and `web/src/`.
> **Status**: Canonical v3.0 · Aligned with [CONTRACT-V2.md](CONTRACT-V2.md), [agent-api.md](agent-api.md), [auth-sync-v19.md](auth-sync-v19.md), and [UI-SYSTEM-V3.md](UI-SYSTEM-V3.md).
> **Build & Crypto Invariants**: Pure Go (`CGO_ENABLED=0`), zero external C/crypto runtime dependencies, zero CDN dependencies in Web/PWA, `int64` minor units for all money values (`unknown ≠ 0`), Asia/Shanghai business timezone, RFC 3339 timestamps.

---

## 1. Architecture & Dual-Tier Hub Modes

The unified `synchub` server (hosted inside `yunshud` or embedded inside the Desktop Sync Host) operates in two explicit capability tiers over strict database isolation:

| Storage File | Owner / Role | Contents |
| --- | --- | --- |
| `hub.db` (SQLite WAL, `synchronous=FULL`, `foreign_keys=1`) | `internal/synchub` | Vault KDF verifier, paired devices, sessions, login challenges, device-login requests, WebAuthn credentials/challenges, automation/ingress tokens, remote C-level approval vouchers, agent nodes, routine definitions & runs, guest passes, security policies & events, E2EE sync envelopes & blob metadata. |
| `agent_vault.enc` + `agent_vault.idx.json` | `internal/agentauth` | Encrypted owner master key material + Ed25519-signed verification index for `ys_mcp_*`, `ys_cli_*`, `ys_agt_*` keys and `KillSwitch` policy. |
| `yunshu.db` (optional Host Ledger) | `internal/store` + `internal/app` | Authoritative financial ledger, budgets, subscriptions, anomalies, planning, confirmation tokens, and hash-chained `audit_events`. |

### Dual-Tier Operating Modes

1. **Blind Relay Mode (No Host Ledger Attached)**:
   - Serves `/v1/healthz`, `/v1/auth/*`, `/v1/vault/*`, `/v1/devices/*`, `/v1/sessions/*`, `/v1/sync/*`, `/v1/automation/tokens/*`, `/v1/security/*`, `/v1/agents/heartbeat`, `/v1/agents/nodes`.
   - Zero access to plaintext ledger contents; E2EE envelopes and blobs remain opaque ciphertext.
   - Any endpoint requiring live ledger access (`/v1/mcp`, `/v1/cli/exec`, `/v1/approvals/*/decide` execution, `/v1/ingress/capture`, `/v1/shortcuts/quick-capture`, `/v1/guest/*`, built-in routine execution) MUST return `503 Service Unavailable` with error code `YUNSHU_HOST_LEDGER_REQUIRED` (or `404` for unmounted legacy hooks where preserved for v1/v2 compatibility).
2. **Host Ledger Mode (`--ledger-db` or Desktop Embedded Host)**:
   - Mounts all Blind Relay endpoints plus Web RPC Gateway (`/api/rpc/*`, `/api/events`), MCP Streamable HTTP (`/v1/mcp`), Remote CLI (`/v1/cli/exec`), Async C-Level Approvals (`/v1/approvals/*`), Routine Engine (`/v1/routines/*`), Unified Ingress (`/v1/ingress/capture`), and Guest Pass read projections (`/v1/guest/*`).

---

## 2. Unified Principal Model & Isolation Matrix

Every authenticated HTTP request resolves to one of four mutually exclusive `PrincipalKind` values defined in `internal/synchub/types.go`:

```go
type PrincipalKind string

const (
	PrincipalDeviceSession PrincipalKind = "device_session"
	PrincipalAgentKey      PrincipalKind = "agent_key"
	PrincipalIngressToken  PrincipalKind = "ingress_token"
	PrincipalGuestPass     PrincipalKind = "guest_pass"
)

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
```

> **Backward Compatibility**: For `device_session` principals, `DeviceID` MUST remain populated with the same value as `SubjectID` so existing `/v1/sync/*` and `internal/rpcgateway` callers continue unchanged.

### 2.1 Credential Prefixes & Access Boundaries

| `PrincipalKind` | Credential Prefix / Transport | Issuance | Allowed Endpoints | Strictly Forbidden |
| --- | --- | --- | --- | --- |
| `device_session` | `ys_acc_*` + `ys_ref_*` (or legacy raw 43-char base64url token) via `Authorization: Bearer` or HttpOnly `yunshu_session` cookie (+ `X-Yunshu-CSRF: 1` on mutations) | Challenge-Response (`auth_proof_hmac` / `auth_proof`), Trusted Device Approval, or WebAuthn Passkey | `/v1/sync/*`, `/api/rpc/*`, `/api/events`, `/v1/devices/*`, `/v1/sessions/*`, `/v1/auth/passkey/*`, `/v1/auth/device-login/pending`, `/v1/auth/device-login/{id}/decide`, `/v1/approvals/*`, `/v1/agents/nodes`, `/v1/routines/*`, `/v1/automation/tokens/*`, `/v1/security/*`, `/v1/guest-passes/*`, `/v1/shortcuts/quick-capture`, `/v1/ingress/capture` | None (Owner root identity; high-risk operations may require Passkey Step-Up). |
| `agent_key` | `ys_mcp_*`, `ys_cli_*`, `ys_agt_*` via `Authorization: Bearer` | `agentauth` v2 encrypted vault (Ed25519-signed index) | `/v1/mcp` (`ys_mcp_*`, `ys_agt_*`), `/v1/cli/exec` (`ys_cli_*`, `ys_agt_*`), `GET /v1/approvals/{id}` (own approvals only), `/v1/agents/heartbeat`, `/v1/routines/poll`, `/v1/routines/runs/{id}/complete` — always intersected with R/D/C scopes, tool/command/account allowlists, network zone policy & daily/RPM quotas | `/v1/sync/*` (opaque E2EE ciphertext), `/api/rpc/*`, managing devices/sessions/keys/tokens/guest passes, deciding ANY approval (`POST /v1/approvals/{id}/decide`), self-issuing `confirmation_token`. |
| `ingress_token` | `yst_*` via `Authorization: Bearer` (converges mobile `automation_tokens`) | Owner `device_session` (`POST /v1/automation/tokens`) | `/v1/ingress/capture`, `/v1/shortcuts/quick-capture`, `/v1/widgets/snapshot` (bounded by issued scopes: `widgets:read`, `capture:pending`, `capture:confirm`, `force_masked`, TTL, network zone) | `/v1/sync/*`, `/api/rpc/*`, `/v1/mcp`, reading full ledger, C-level confirmations outside explicit `capture:confirm` structured capture, managing any settings or credentials. |
| `guest_pass` | `ysg_*` via `Authorization: Bearer` (or `X-Yunshu-Guest-Pass` header) | Owner `device_session` (`POST /v1/guest-passes`) | Read-only `/v1/guest/summary`, `/v1/guest/entries` strictly filtered by `profile_id`, `account_ids`, redaction policy, `expires_at`, and `max_uses` | ALL mutating endpoints (`POST`/`PUT`/`PATCH`/`DELETE`), `/v1/sync/*`, `/api/rpc/*`, `/v1/mcp`, exporting raw DB, viewing redacted fields. |

### 2.2 Hard Principal Isolation Rules

1. `Handler.AuthenticateRequest(r)` MUST ONLY accept `device_session` credentials and MUST immediately reject any token bearing prefix `yst_`, `ys_mcp_`, `ys_cli_`, `ys_agt_`, or `ysg_` (whether presented in `Authorization: Bearer` or smuggled via `yunshu_session` Cookie) with `401 YUNSHU_AUTH_INVALID`.
2. Tokens are stored exclusively as SHA-256 hex digests (`HashToken`) in `hub.db` (or Argon2id/Ed25519-indexed verifiers in `agent_vault.idx.json`). Plaintext credentials are returned **at most once** upon issuance and MUST NEVER appear in list APIs, logs, or error messages.
3. Revoking a device (`RevokeDevice`) atomically revokes all active `sessions` for that device AND cascades revocation to all active `automation_tokens` created by that device.

### 2.3 Network Zone Classification (`ClassifyNetworkZone`)

Every request IP (`ClientIP(r)`) is classified deterministically into one of four zones (`internal/synchub/netutil.go`):

| Zone Constant | Wire Value | Matching Ranges |
| --- | --- | --- |
| `NetworkZoneLoopback` | `"loopback"` | `127.0.0.0/8`, `::1`, `::ffff:127.0.0.0/104`, `localhost`, `*.localhost` |
| `NetworkZoneTailscale` | `"tailscale"` | `100.64.0.0/10` (RFC 6598 CGNAT / Tailscale IPv4), `::ffff:100.64.0.0/106`, `fd7a:115c:a1e0::/48` (Tailscale IPv6 ULA) |
| `NetworkZoneLAN` | `"lan"` | RFC 1918 IPv4 (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`), IPv4-mapped equivalents, non-Tailscale RFC 4193 IPv6 ULA (`fc00::/7`) |
| `NetworkZonePublic` | `"public"` | All other routable IPs, plus **fail-closed default** for empty, malformed, or unparseable inputs |

---

## 3. Canonical Error Codes & HTTP Status Mapping

All JSON error responses conform to `ErrorResponse`:

```json
{
  "error": "human-readable message without secrets",
  "code": "YUNSHU_*"
}
```

| Go Constant | Wire Code | HTTP Status | Meaning / Caller Action |
| --- | --- | --- | --- |
| `CodeInvalidArgument` | `YUNSHU_INVALID_ARGUMENT` | `400` / `405` | Malformed JSON, unknown field, invalid parameter, or unsupported HTTP method. |
| `CodeAuthInvalid` | `YUNSHU_AUTH_INVALID` | `401` (or `403` for missing CSRF) | Missing, expired, malformed, or wrong-class credential; invalid/replayed nonce; missing `X-Yunshu-CSRF: 1` on cookie mutation. |
| `CodeDeviceRevoked` | `YUNSHU_DEVICE_REVOKED` | `401` | Device or session was explicitly revoked; client must clear credentials and re-authenticate. |
| `CodeGuestExpired` | `YUNSHU_GUEST_EXPIRED` | `401` | Guest pass (`ysg_*`) has expired, reached `max_uses`, or been revoked. |
| `CodeApprovalPending` | `YUNSHU_APPROVAL_PENDING` | `202` | Remote C-level action created an async approval voucher; caller polls `poll_url` or awaits `approval_decided` SSE. |
| `CodeApprovalRejected` | `YUNSHU_APPROVAL_REJECTED` | `403` | Owner rejected the remote approval voucher (or it expired before decision). |
| `CodeScopeDenied` | `YUNSHU_SCOPE_DENIED` | `403` | Authenticated principal lacks the required scope, tool/command permission, or channel match. |
| `CodeNetworkPolicyDenied` | `YUNSHU_NETWORK_POLICY_DENIED` | `403` | Request origin `network_zone` is outside the policy's `allowed_zones`. |
| `CodePasskeyRequired` | `YUNSHU_PASSKEY_REQUIRED` | `403` | Operation requires a fresh WebAuthn Passkey assertion (step-up auth) per security policy. |
| `CodeWebDisabled` | `YUNSHU_WEB_DISABLED` | `403` | Web session/gateway mode is disabled (`web_enabled=false`) or legacy plaintext login is disabled. |
| `CodeNotFound` | `YUNSHU_NOT_FOUND` | `404` | Target resource, endpoint, or optional hook does not exist. |
| `CodeConflict` | `YUNSHU_CONFLICT` | `409` | Optimistic lock revision mismatch, duplicate initialization, active token limit reached, or invalid state transition. |
| `CodePayloadTooLarge` | `YUNSHU_PAYLOAD_TOO_LARGE` | `413` | JSON request body exceeds `4 MiB` (`MaxJSONBodyBytes`) or blob exceeds `16 MiB` (`MaxBlobBytes`). |
| `CodeAuthLocked` | `YUNSHU_AUTH_LOCKED` | `429` | Per-IP or global auth failure backoff active; inspect `Retry-After` header (whole seconds ≥ 1). |
| `CodeRateLimited` | `YUNSHU_RATE_LIMITED` | `429` | Token-bucket request rate limit exceeded; inspect `Retry-After` header. |
| `CodeQuotaExceeded` | `YUNSHU_QUOTA_EXCEEDED` | `429` | Principal exceeded Security Sentinel `daily_quota` or `rpm_limit`. |
| `CodeHostLedgerRequired` | `YUNSHU_HOST_LEDGER_REQUIRED` | `503` | Hub is running in Blind Relay mode without a host `yunshu.db` attached. |
| `CodeStorageUnavailable` | `YUNSHU_STORAGE_UNAVAILABLE` | `503` | Backing storage temporarily unavailable; safe to retry after `Retry-After`. |
| `CodeInternal` | `YUNSHU_INTERNAL` | `500` | Unexpected server error (sanitized, never leaks credentials). |

---

## 4. Unified SSE Real-Time Event Bus

Both `GET /v1/sync/events?profile_id=<id>` (for native sync clients & desktop hosts) and `GET /api/events` (for Web/PWA gateway) subscribe to the shared `EventBroker`. Responses MUST set `Content-Type: text/event-stream`, `Cache-Control: no-cache`, `Connection: keep-alive`, and `X-Accel-Buffering: no`, and MUST subscribe to the broker **before** flushing the initial `: connected\n\n` frame.

| Go Constant | `event:` Name | Delivery Scope | Payload Summary |
| --- | --- | --- | --- |
| `EventSyncHead` | `sync_head` | `/v1/sync/events` | `{profile_id, head_seq, device_id}` |
| `EventDeviceRevoked` | `device_revoked` | `/v1/sync/events` (**revoked `device_id` ONLY**, then closes stream) | `{device_id}` |
| `EventWorkspaceChanged` | `workspace_changed` | `/api/events` | `{source, entry_id?, confirmed?, device_id?}` |
| `EventDeviceLoginRequested` | `device_login_requested` | Owner `device_session` streams (`/v1/sync/events`, `/api/events`) | `{request_id, user_code, device_name, platform, client_ip, network_zone, requested_scope, expires_at}` |
| `EventApprovalRequested` | `approval_requested` | Owner `device_session` streams | `{approval_id, agent_key_id, agent_name, action, target_id, summary, summary_hash, client_ip, network_zone, expires_at}` |
| `EventApprovalDecided` | `approval_decided` | Owner `device_session` streams + waiting Agent pollers | `{approval_id, state, audit_id?, decided_at, decision_reason?}` |
| `EventAgentHeartbeat` | `agent_heartbeat` | Owner `device_session` streams | `{node_id, agent_key_id, agent_name, status, current_run_id?, network_zone, last_heartbeat_at}` |
| `EventRoutineRunUpdated` | `routine_run_updated` | Owner `device_session` streams | `{run_id, routine_id, status, executor_kind, summary_text?, audit_id?, duration_ms?}` |
| `EventSecurityAlert` | `security_alert` | Owner `device_session` streams | `{event_id, event_type, severity, principal_kind, subject_id, actor_label, client_ip, network_zone, detail, created_at}` |

---

## 5. Hub URL Candidate Discovery & Pairing Invariants

`BuildHubURLCandidates(CandidateOptions)` ranks reachable IPv4 hub origins deterministically by `(Rank, Interface, URL)`:

- `RankExplicit = 0`: Operator-configured `public_url` (always first; `SecureContext = true` if `https` on a DNS hostname).
- `RankTailscale = 1`: `100.64.0.0/10` on a Tailscale interface (`tailscale*`, `utun*`).
- `RankLAN = 2`: RFC 1918 address on a physical interface.
- `RankCGNAT = 3`: `100.64.0.0/10` on a non-Tailscale interface (annotated `"疑似运营商 CGNAT"`).
- `RankOther = 4`: Other routable unicast IPv4.
- `RankVirtual = 6`: Container/VM/bridge interfaces (`docker*`, `br-*`, `veth*`, `virbr*`, `vboxnet*`, `vmnet*`, `cni*`, `flannel*`, `podman*`, `lxcbr*`, `lxdbr*`, `vEthernet*`) — visible in `HostStatus.URLCandidates` and `PairingInfo.URLCandidates` with `InPairingURI = false`, NEVER placed into `PairingPayload.URLs`.
- `RankLoopback = 7`: Loopback listener only (when bound to loopback, non-loopback NICs are not enumerated).
- **Frozen `PairingPayload` Invariant**: `yunshu-sync://v2?data=...` strictly keeps the 7-field JSON schema (`v`, `hub_id`, `hub_name`, `urls`, `cert_fp`, `web_enabled`, `issued_at`) with at most `MaxPairingURLCandidates = 4` URLs. `url_candidates` is host-side metadata only and MUST NOT be added to `PairingPayload`.

---

## 6. Remote Login v3 Protocol

> **Breaking Security Rule (M1+)**: `POST /v1/vault/pair` MUST reject plaintext `password` fields by default (`403 YUNSHU_WEB_DISABLED`) unless the server is explicitly started with `--allow-legacy-plaintext-login=true` (default `false`).

### 6.1 Method A — Trusted Device Approval (Device Flow, Default Preferred)

Allows a new browser or headless CLI to sign in without ever entering the vault master password.

1. **`POST /v1/auth/device-login/start`** (unauthenticated, strict IP rate limit via `RequestRateLimiter`):
   - Request: `{ "device_name": "Chrome on iPad", "platform": "web", "client_device_id"?: "...", "requested_scope"?: "full" }`
   - Response (`201 Created`):
     ```json
     {
       "request_id": "dlr_...",
       "user_code": "482-917",
       "poll_secret": "<one-time 32-byte base64url secret>",
       "qr_uri": "yunshu-approve://v3?request_id=dlr_...&code=482-917",
       "expires_in": 120,
       "expires_at": "2026-12-17T23:02:00+08:00"
     }
     ```
   - Server stores `HashToken(poll_secret)` in `device_login_requests` (`status = 'pending'`, TTL 120s) and broadcasts `device_login_requested` via SSE to active owner `device_session` clients.
2. **`GET /v1/auth/device-login/{id}/poll`** (authenticated by `X-Yunshu-Poll-Secret: <poll_secret>` header; optional `?wait=20s` long-poll; optional `?set_cookie=1` when `web_enabled=true`):
   - While pending: `200 { "status": "pending", "expires_at": "..." }`.
   - When rejected or expired: `200 { "status": "rejected" | "expired" }`.
   - When approved: **atomically** transitions `status = 'consumed'`, destroys `poll_secret_hash` usability (second poll MUST fail with `401 YUNSHU_AUTH_INVALID`), mints/returns `PairResponse` (`auth_method = 'device_approve'`), and sets session cookies if requested.
3. **`GET /v1/auth/device-login/pending`** (requires active `device_session`):
   - Returns `{ "requests": [...] }` of unexpired `pending` requests (excluding `poll_secret_hash`).
4. **`POST /v1/auth/device-login/{id}/decide`** (requires active `device_session`; non-`device_session` principals rejected with `401`/`403`):
   - Request: `{ "decision": "approve" | "reject", "user_code": "482-917", "passkey_assertion"?: { ... } }`
   - On `approve`: MUST verify `user_code` in constant time (anti-phishing protection against blind tap); if policy mandates Passkey step-up, verifies `passkey_assertion`; records `decided_by_device_id` / `decided_by_session_id`, marks `approved`, logs a `security_events` row, and wakes any waiting poller.

### 6.2 Method B — Zero-Plaintext Challenge-Response

1. **`POST /v1/auth/challenge`** (unauthenticated, IP rate-limited):
   - Response (`200 OK`):
     ```json
     {
       "challenge_id": "chg_...",
       "nonce": "<32-byte random base64url>",
       "hub_id": "hub_...",
       "kdf_salt": "<base64url>",
       "kdf_params": { "memory_kib": 65536, "iterations": 3, "parallelism": 4, "key_len": 32 },
       "separate_e2ee": false,
       "allow_passkey": true,
       "allow_device_login": true,
       "expires_in": 90,
       "expires_at": "2026-12-17T23:01:30+08:00"
     }
     ```
   - Stored in `login_challenges` (`TTL = 90s`, single-use `consumed_at`). Replaying an expired or consumed `nonce` MUST fail with `401 YUNSHU_AUTH_INVALID`.
2. **Client-Side Key Derivation (Byte-for-Byte Go ↔ Browser Parity)**:
   - `masterKey = Argon2id(passwordBytes, kdfSaltBytes, iterations, memoryKiB, parallelism, 32)` (RFC 9106).
   - `authKey = HKDF-SHA256(ikm=masterKey, salt=kdfSaltBytes, info="yunshu-vault-auth-v2", len=32)`.
   - `kek = HKDF-SHA256(ikm=masterKey, salt=kdfSaltBytes, info="yunshu-e2ee-kek-v2", len=32)` (never leaves client).
   - `auth_proof_hmac = Base64URL(HMAC-SHA256(key=authKey, msg="yunshu-pair-v3|" + hub_id + "|" + nonce))`.
   - Clients MUST zero intermediate `masterKey` and `authKey` buffers after derivation.
3. **`POST /v1/vault/pair`**:
   - Accepts `{ challenge_id, nonce, auth_proof_hmac, device_name, platform, client_device_id?, pair_code?, wrapped_data_key?, wrapped_key_nonce?, set_cookie? }` (and retains `auth_proof` compatibility for native Go clients when accompanied by a valid challenge or v2 pair flow).
   - Server consumes `login_challenges` atomically (preventing TOCTOU replay), verifies the proof, records `sessions.auth_method = 'proof'`, `client_ip`, `network_zone`, `user_agent`, and emits `security_alert` SSE on new device or new network zone sign-in.

### 6.3 Method C — Passkey / WebAuthn Level 2 (Pure Go)

Implemented with Go standard library crypto (`crypto/ecdsa` P-256 ES256, `crypto/ed25519` EdDSA, `crypto/rsa` RS256) + minimal CBOR/COSE parser (`internal/synchub/webauthn.go`), zero CGO.

- **`POST /v1/auth/passkey/register/begin`** (requires `device_session`): issues `webauthn_challenges(kind='register')` + `PublicKeyCredentialCreationOptions`.
- **`POST /v1/auth/passkey/register/finish`** (requires `device_session`): verifies challenge, origin, `rpIdHash`, attested credential data (COSE key), and persists into `webauthn_credentials`.
- **`POST /v1/auth/passkey/login/begin`** (unauthenticated, rate-limited): issues `webauthn_challenges(kind='login')` + `PublicKeyCredentialRequestOptions`.
- **`POST /v1/auth/passkey/login/finish`**: verifies challenge (single-use), exact origin match, exact `SHA256(rp_id)` match, `UP` (User Present) and `UV` (User Verified) flags, strict `signCount` anti-clone monotonicity (when stored `sign_count > 0` or reported `signCount > 0`, `newSignCount` MUST be `> storedSignCount`), and COSE public-key signature over `authenticatorData || SHA256(clientDataJSON)`. Mints session with `auth_method = 'passkey'` (`Principal.PasskeyUsed = true`).
- **`POST /v1/auth/passkey/step-up/begin`** (requires `device_session`): issues `webauthn_challenges(kind='step_up')` reusable by `POST /v1/approvals/{id}/decide` and `POST /v1/security/emergency-freeze`.
- **`GET /v1/auth/passkeys`** & **`DELETE /v1/auth/passkeys/{cred_id}`** (requires `device_session`): list and revoke registered Passkeys.

### 6.4 Session Management & Cookie/CORS Policy

- **`GET /v1/sessions`** (`device_session`): lists active sessions `{ session_id, device_id, device_name, platform, auth_method, network_zone, client_ip, user_agent, created_at, last_used_at, access_expires_at, refresh_expires_at, current }`.
- **`POST /v1/sessions/{session_id}/revoke`** (`device_session`): revokes a single session.
- **`POST /v1/sessions/revoke-others`** (`device_session`): revokes all active sessions except the caller's current `session_id`.
- **Cookie & Origin Policy (M1)**:
  - HttpOnly `yunshu_session` and `yunshu_refresh` cookies use `SameSite=Lax` (preventing PWA state loss on top-level bookmark/launcher navigation) paired with mandatory `X-Yunshu-CSRF: 1` header on every non-safe (`POST`/`PUT`/`PATCH`/`DELETE`) cookie-authenticated request.
  - Cross-origin deployments explicitly configure `--allowed-origins` allowlist (never `*` with credentials).

---

## 7. MCP Streamable HTTP (`/v1/mcp`)

Implemented by `internal/mcpserver/http_transport.go` and mounted on `synchub` when Host Ledger Mode is active (returns `503 YUNSHU_HOST_LEDGER_REQUIRED` when unmounted).

- **`POST /v1/mcp`**:
  - Body bounded to `4 MiB` (`413 YUNSHU_PAYLOAD_TOO_LARGE`).
  - Accepts JSON-RPC 2.0 requests (`initialize`, `tools/list`, `tools/call`, `resources/list`, `resources/read`, `prompts/list`, `prompts/get`).
  - Session lifecycle tracked via `Mcp-Session-Id` header.
  - **Dynamic Per-Request Auth**: Every request MUST authenticate `Authorization: Bearer <ys_mcp_*|ys_agt_*>` via `agentauth.AuthenticateWithRequest(vaultDir, ...)` with **zero positive-auth caching**. Toggling `KillSwitch=true`, pausing, revoking, or expiring a key MUST reject the very next request immediately (`401`/`403`).
  - Channel isolation: `ys_cli_*`, `yst_*`, `ysg_*`, and `device_session` tokens MUST NOT be accepted as MCP agent keys unless explicitly mapped by server policy (`ys_cli_*` is rejected on MCP with `403`).
  - Passes through optional Security Sentinel `PolicyEvaluator` hook before tool dispatch.
- **`GET /v1/mcp`**: Authenticated SSE stream for server-to-client MCP notifications (requires valid `agent_key` + `Mcp-Session-Id`, keepalive heartbeat, clean context cancellation).
- **`DELETE /v1/mcp`**: Cleanly terminates the `Mcp-Session-Id` session.
- **Transport Modes**:
  - `local_stdio` / `loopback`: preserves existing local behavior.
  - `remote`: preserves strict R-only legacy behavior (zero regression on red-team tests).
  - `remote_scoped`: permits `R` and `D` tools authorized by the authenticated `AgentKeyRecord`; when a `C`-level tool is invoked without a `confirmation_token`, invokes the host `ApprovalHandler.CreatePendingApproval` hook and returns `Envelope` with `state: "awaiting_approval"` / error code `YUNSHU_APPROVAL_PENDING` containing `{ approval_id, expires_at, poll_url, human_confirmation_guidance }`. **NEVER self-issues a `confirmation_token`.**

---

## 8. Remote CLI Protocol (`/v1/cli/exec` & `yunshu login`)

- **CLI Contexts**: Stored in `contexts.json` (`0600`, zero plaintext secrets) mapping named hub profiles (`name`, `hub_url`, `hub_id`, `cert_fp`, `device_id`, `auth_mode`) alongside `"local"`. Tokens reside solely in the OS Keychain via `internal/syncclient`'s `TokenCustody`.
- **Commands**:
  - `yunshu login --hub <URL|yunshu-sync://v2?...> [--method device|password] [--device-name <NAME>]` (default `device` prints 6-digit code + ASCII QR; `password` reads silently from tty and performs Method B challenge-response).
  - `yunshu logout [--all]` · `yunshu whoami [--json]` · `yunshu context list|use <name|local>|remove <name>`.
  - `yunshu auth export-config --remote --hub <URL> --client codex|claude|dsh`.
- **Remote Execution (`POST /v1/cli/exec`)**:
  - Authenticated by `device_session` or `agent_key` (`ys_cli_*` / `ys_agt_*`) + Sentinel evaluation.
  - Executes read/draft domain actions against the attached host ledger without local SQLite or E2EE keys on the remote terminal.
  - C-level commands without a confirmation token create a `remote_approval_requests` voucher (`202 YUNSHU_APPROVAL_PENDING`); passing `--wait` polls `GET /v1/approvals/{id}?wait=25s` until owner approval or timeout and renders the final receipt.

---

## 9. Async C-Level Approval Protocol (`/v1/approvals/*`)

### Financial Safety Invariants (Non-Negotiable)

1. Remote Agents (`agent_key`) can NEVER self-issue `confirmation_token` and can NEVER call `POST /v1/approvals/{id}/decide`.
2. Every approval voucher persists `summary_json` (structured before/after diff + untrusted fields tagged for UI sanitization) and `summary_hash = SHA256(canonical(action | target_id | expected_revision | arguments_json))`.
3. Only an authenticated Owner `device_session` may decide a pending voucher. If `security_policies.require_passkey_for_c_level = 1`, the request MUST include a valid fresh WebAuthn `step_up` assertion (`403 YUNSHU_PASSKEY_REQUIRED` otherwise).
4. Upon approval, the host atomically verifies `summary_hash` & expiration, issues a single-use `confirmation_token` via `app.IssueConfirmationToken(Entrypoint="ui")`, executes the target C-level tool via `mcpserver.ExecuteApprovedTool`, writes hash-chained `audit_events`, persists `audit_id` + `receipt_json`, transitions state to `executed` (or `failed`), and broadcasts `approval_decided` SSE.

### State Machine

`pending` → `approved` → `executed` | `failed`
`pending` → `rejected` | `expired`

### Endpoints

- **`GET /v1/approvals?state=pending|all&limit=50`** (`device_session` only): lists pending and historical approval vouchers.
- **`GET /v1/approvals/{id}?wait=25s`** (`device_session`, OR the **same** `agent_key` whose `agent_key_id` created the voucher): returns current voucher state and final `receipt` / `audit_id` once executed. Long-polls up to 25s until a state transition occurs.
- **`POST /v1/approvals/{id}/decide`** (`device_session` only):
  - Request: `{ "decision": "approve" | "reject", "reason"?: "...", "summary_hash": "<sha256>", "passkey_assertion"?: { ... } }`
  - Response: updated voucher including `state`, `audit_id`, `receipt`, `decided_at`.

---

## 10. Agent Registry, Heartbeat & Routine Engine

### 10.1 Agent Nodes (`/v1/agents/*`)

- **`POST /v1/agents/heartbeat`** (`agent_key` only):
  - Request: `{ "node_id": "nod_...", "hostname": "devbox", "platform": "linux/amd64", "version": "3.0.0", "capabilities": ["mcp", "routine_worker"], "status": "online" | "busy", "current_run_id"?: "..." }`
  - Upserts `agent_nodes`, updates `last_heartbeat_at`, `client_ip`, `network_zone`, and emits `agent_heartbeat` SSE.
  - Nodes without a heartbeat for `> 90s` are automatically reported as `status: "offline"`.
- **`GET /v1/agents/nodes`** (`device_session` only): lists all registered remote agent nodes with live online/offline computed state.

### 10.2 Financial Guard Routines (`/v1/routines/*`)

- **Standard Templates**: `daily_spend_brief` (每日消费简报), `weekly_subscription_alert` (每周订阅续费预警), `anomaly_patrol` (异常消费巡检), `import_auto_draft_categorize` (导入账单自动归类草稿), plus `custom`.
- **Triggers**: standard 5-field Cron (`Asia/Shanghai`), event hooks (`on_import_committed`, `on_large_expense`), or manual (`POST /v1/routines/{id}/run`).
- **Executors**:
  - `builtin`: deterministic in-process execution over `internal/app` producing structured report cards.
  - `remote_agent`: enqueues a `queued` run targeted to `target_agent_key_id`; a remote worker (`yunshu agent worker --hub ...`) claims via `GET /v1/routines/poll` and posts results via `POST /v1/routines/runs/{run_id}/complete`.
- **Endpoints**:
  - `GET /v1/routines`, `POST /v1/routines`, `PATCH /v1/routines/{id}`, `DELETE /v1/routines/{id}` (`device_session`)
  - `POST /v1/routines/{id}/run`, `POST /v1/routines/{id}/pause`, `POST /v1/routines/{id}/resume` (`device_session`)
  - `GET /v1/routines/runs?routine_id=...&limit=50` (`device_session`)
  - `GET /v1/routines/poll?node_id=...&wait=25s` (`agent_key` — claims matching `queued` run atomically)
  - `POST /v1/routines/runs/{run_id}/complete` (`agent_key` that claimed the run — reports `succeeded`/`failed`, `summary_text`, `result_json`, `audit_id`, emits `routine_run_updated` SSE).

---

## 11. Unified Multi-Source Ingress (`/v1/ingress/*`, `/v1/shortcuts/*`, `/v1/automation/tokens`)

- **Token Management (`device_session` only)**:
  - `GET /v1/automation/tokens`, `POST /v1/automation/tokens`, `POST /v1/automation/tokens/{id}/revoke` (alias `/v1/ingress/tokens`).
  - Prefix `yst_`, 32 random bytes base64url (43 chars after prefix), `atk_*` ID, max 20 active tokens per hub, default TTL 180 days (max 365; explicit `0` = never expires), scopes `widgets:read` | `capture:pending` | `capture:confirm` (`capture:confirm` implies `capture:pending`), optional `force_masked`.
- **Quick Capture v1/v2 (`POST /v1/shortcuts/quick-capture`)**:
  - Accepts `device_session` or `yst_` `ingress_token` with `capture:pending` (or `capture:confirm` when `confirm=true`).
  - Strictly validates `idempotency_key` (1–200 visible ASCII chars, `0x21..0x7E`), mutual exclusivity of `text` vs positive `amount_minor`, and `confirm=true` only with structured `amount_minor`.
- **Unified Ingress (`POST /v1/ingress/capture`)**:
  - Accepts `device_session` or `yst_` `ingress_token` with `capture:pending`.
  - Request: `{ "idempotency_key": "...", "source": "ios_shortcut" | "feishu" | "telegram" | "webhook" | "browser_clip", "text"?: "...", "amount_minor"?: 1850, "currency"?: "CNY", "direction"?: "expense", "merchant_name"?: "...", "note"?: "...", "occurred_at"?: "...", "receipt_url"?: "https://..." }`.
  - Always writes as **pending draft** tagged with `source_channel = source`, fetches optional `receipt_url` strictly through SSRF-hardened archival rules (no private/loopback/link-local redirects), and publishes `workspace_changed` SSE.

---

## 12. Security Sentinel & Emergency Freeze (`/v1/security/*`)

Every authenticated call from `agent_key`, `ingress_token`, `guest_pass` (and high-risk `device_session` operations) is evaluated by `Sentinel.Evaluate(principal, req)`:

1. **Network Zone Enforcement**: checks `principal.NetworkZone` against policy `allowed_zones_json` → denies with `403 YUNSHU_NETWORK_POLICY_DENIED`.
2. **RPM Rate Limiting**: per-subject sliding/token-bucket limit (`rpm_limit > 0`) → denies with `429 YUNSHU_QUOTA_EXCEEDED` + `Retry-After`.
3. **Daily Quota**: `Asia/Shanghai` calendar-day counter (`daily_quota > 0`) → denies with `429 YUNSHU_QUOTA_EXCEEDED`.
4. **Consecutive-Failure Auto-Trip**: reaching `auto_trip_failures` consecutive auth/policy/execution failures automatically suspends/trips the subject, records `tripped_at` + `tripped_reason`, persists a `critical` row in `security_events`, and broadcasts `security_alert` SSE.

### Endpoints (`device_session` only)

- **`GET /v1/security/policies`** & **`PUT /v1/security/policies`**: inspect and update global or per-subject Sentinel policies.
- **`GET /v1/security/events?severity=...&limit=100`**: query chronological security audit & alert feed.
- **`POST /v1/security/emergency-freeze`**:
  - Optional mandatory Passkey step-up when `require_passkey_for_freeze = 1` (`403 YUNSHU_PASSKEY_REQUIRED`).
  - Atomically: (1) enables `agentauth` `KillSwitch = true`, (2) revokes all other active `device_session` rows, (3) revokes/suspends all active `guest_passes` and `automation_tokens`, (4) records `critical` `security_events` entry and emits `security_alert` SSE.

---

## 13. Scoped Read-Only Guest Pass (`/v1/guest-passes/*`, `/v1/guest/*`)

- **Owner Management (`device_session` only)**:
  - `POST /v1/guest-passes`: issues `ysg_<43-char base64url>` (returned once; SHA-256 stored), `pass_id` (`gsp_*`), `label`, `profile_id`, `account_ids` allowlist, redaction flags (`redact_merchants`, `redact_notes`, `redact_card_digits`), `expires_at` (required), `max_uses` (0 = unlimited, `> 0` = hard cap), `allowed_zones`.
  - `GET /v1/guest-passes`: redacted list (never returns token or hash).
  - `POST /v1/guest-passes/{id}/revoke`: immediate revocation.
- **Guest Read Projections (`ysg_*` only, strictly `GET`)**:
  - `GET /v1/guest/summary`: scoped financial summary for allowed `profile_id` & `account_ids` with redaction applied.
  - `GET /v1/guest/entries`: paginated read-only ledger entries filtered server-side by `account_ids`; redacted fields replaced with `"[redacted]"` (never omitted into misleading zeros).
  - Every successful read increments `use_count` atomically; if `now >= expires_at`, `status != 'active'`, or (`max_uses > 0 && use_count >= max_uses`), the pass immediately transitions to `expired` and rejects with `401 YUNSHU_GUEST_EXPIRED`.

---

## 14. Canonical `hub.db` SQLite Schema (Idempotent Migrations)

`HubStore.migrate()` in `internal/synchub/store.go` guarantees idempotent creation on both fresh databases and upgraded v2 databases:

1. **Additive `sessions` columns** (verified via `PRAGMA table_info(sessions)` + `ALTER TABLE ADD COLUMN`):
   - `auth_method TEXT NOT NULL DEFAULT 'proof'`
   - `network_zone TEXT NOT NULL DEFAULT 'public'`
   - `client_ip TEXT NOT NULL DEFAULT ''`
   - `user_agent TEXT NOT NULL DEFAULT ''`
2. **Foundation & v3 Tables (`CREATE TABLE IF NOT EXISTS`)**:
   - `automation_tokens` — `yst_` ingress/automation credentials + scopes + device-revoke cascade.
   - `login_challenges` — single-use 90s nonces for zero-plaintext challenge-response.
   - `device_login_requests` — 6-digit user-code Device Flow requests + hashed `poll_secret`.
   - `webauthn_credentials` — registered Passkeys (COSE public key, algorithm, monotonic `sign_count`, RP ID).
   - `webauthn_challenges` — single-use `register` | `login` | `step_up` WebAuthn challenges.
   - `remote_approval_requests` — persistent C-level async approval vouchers + `summary_hash` + execution receipt.
   - `agent_nodes` — registered remote agent hosts, capabilities, and heartbeat timestamps.
   - `agent_routines` — cron/event/manual financial guard routine definitions.
   - `agent_routine_runs` — queued/running/completed routine execution records & audit links.
   - `guest_passes` — `ysg_` scoped read-only guest passes, redaction flags, and usage counters.
   - `security_policies` — global & per-subject Sentinel network zone, quota, RPM, auto-trip, and Passkey step-up rules.
   - `security_events` — immutable security audit and alert log.

---

## 15. Security & Red-Team Verification Invariants

Implementations across M1–M3 MUST include automated positive and negative/red-team tests covering:

1. **Zero-Plaintext & Replay**: `POST /v1/vault/pair` with plaintext `password` returns `403` by default; replaying a consumed/expired `nonce` returns `401`.
2. **Cross-Language KDF Parity**: Go `internal/kdf.Argon2idKey` + `synchub.DeriveFromPassword` and browser `web/src/lib/argon2id.ts` + `remote-auth.ts` produce byte-for-byte identical hex outputs on shared Golden Vectors.
3. **Device Flow Safety**: wrong 6-digit `user_code`, expired request (`> 120s`), second `poll` after consumption, and non-`device_session` caller attempting `/decide` are all rejected.
4. **WebAuthn Red-Team**: mismatched `origin`, mismatched `rpIdHash`, missing UP/UV flags, rolled-back `signCount`, and tampered signature are all rejected.
5. **Principal & MCP Isolation**: `yst_*`, `ys_mcp_*`, `ys_cli_*`, `ys_agt_*`, and `ysg_*` are rejected by `AuthenticateRequest` (`/v1/sync/*`, `/api/rpc/*`); `KillSwitch=true` blocks the very next `/v1/mcp` call with zero caching window; remote Agent cannot approve its own `approval_id`; C-level tools never self-issue `confirmation_token`.
6. **Sentinel & Guest Pass**: disallowed `network_zone` returns `403 YUNSHU_NETWORK_POLICY_DENIED`; quota exhaustion returns `429 YUNSHU_QUOTA_EXCEEDED`; `guest_pass` rejects all writes and out-of-scope accounts, and fails with `401 YUNSHU_GUEST_EXPIRED` immediately upon expiry or hitting `max_uses`.
