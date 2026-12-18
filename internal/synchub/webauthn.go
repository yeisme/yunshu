package synchub

import (
	"context"
	"crypto"
	"crypto/ecdh"
	"crypto/ecdsa"
	"crypto/ed25519"
	"crypto/elliptic"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"math/big"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"
)

const (
	// WebAuthnChallengeTTL is the validity window for Passkey register/login/step-up challenges.
	WebAuthnChallengeTTL = 120 * time.Second

	// StepUpTokenTTL is the validity window for a single-use Passkey step-up token.
	StepUpTokenTTL = 60 * time.Second

	// StepUpTokenPrefix identifies single-use step-up tokens issued by /v1/auth/passkey/step-up/finish.
	StepUpTokenPrefix = "ys_sup_"

	stepUpTokenRPIDMarker  = "step_up_token"
	stepUpTokenValuePrefix = "token:"

	// WebAuthn authenticatorData flags (W3C WebAuthn Level 2 §6.1).
	webAuthnFlagUP = 0x01 // User Present
	webAuthnFlagUV = 0x04 // User Verified
	webAuthnFlagBE = 0x08 // Backup Eligible
	webAuthnFlagBS = 0x10 // Backup State
	webAuthnFlagAT = 0x40 // Attested Credential Data included
	webAuthnFlagED = 0x80 // Extension Data included

	// COSE algorithm identifiers (RFC 8152 / IANA COSE Algorithms).
	coseAlgES256 = -7   // ECDSA w/ SHA-256 (P-256)
	coseAlgEdDSA = -8   // EdDSA (Ed25519)
	coseAlgRS256 = -257 // RSASSA-PKCS1-v1_5 w/ SHA-256

	cborMaxDepth = 16
	cborMaxItems = 1024
)

// ---- WebAuthn JSON Wire Types (aligned 1:1 with web/src/lib/remote-auth.ts) ----

type PublicKeyCredentialDescriptorJSON struct {
	Type       string   `json:"type"`
	ID         string   `json:"id"`
	Transports []string `json:"transports,omitempty"`
}

type PublicKeyCredentialRPEntity struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

type PublicKeyCredentialUserEntity struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	DisplayName string `json:"displayName"`
}

type PublicKeyCredentialParameter struct {
	Type string `json:"type"`
	Alg  int    `json:"alg"`
}

type AuthenticatorSelectionCriteria struct {
	ResidentKey      string `json:"residentKey,omitempty"`
	UserVerification string `json:"userVerification,omitempty"`
}

type PublicKeyCredentialCreationOptionsJSON struct {
	RP                     PublicKeyCredentialRPEntity         `json:"rp"`
	User                   PublicKeyCredentialUserEntity       `json:"user"`
	Challenge              string                              `json:"challenge"`
	PubKeyCredParams       []PublicKeyCredentialParameter      `json:"pubKeyCredParams"`
	Timeout                int                                 `json:"timeout,omitempty"`
	ExcludeCredentials     []PublicKeyCredentialDescriptorJSON `json:"excludeCredentials,omitempty"`
	AuthenticatorSelection *AuthenticatorSelectionCriteria     `json:"authenticatorSelection,omitempty"`
	Attestation            string                              `json:"attestation,omitempty"`
}

type PublicKeyCredentialRequestOptionsJSON struct {
	Challenge        string                              `json:"challenge"`
	Timeout          int                                 `json:"timeout,omitempty"`
	RPID             string                              `json:"rpId,omitempty"`
	AllowCredentials []PublicKeyCredentialDescriptorJSON `json:"allowCredentials,omitempty"`
	UserVerification string                              `json:"userVerification,omitempty"`
}

type PasskeyAttestationResponsePayload struct {
	ClientDataJSON     string   `json:"clientDataJSON"`
	AttestationObject  string   `json:"attestationObject"`
	Transports         []string `json:"transports,omitempty"`
	AuthenticatorData  string   `json:"authenticatorData,omitempty"`
	PublicKey          string   `json:"publicKey,omitempty"`
	PublicKeyAlgorithm *int     `json:"publicKeyAlgorithm,omitempty"`
}

type PasskeyAttestationPayload struct {
	ID                      string                            `json:"id"`
	RawID                   string                            `json:"rawId"`
	Type                    string                            `json:"type"`
	AuthenticatorAttachment string                            `json:"authenticatorAttachment,omitempty"`
	Response                PasskeyAttestationResponsePayload `json:"response"`
}

type PasskeyAssertionResponsePayload struct {
	ClientDataJSON    string `json:"clientDataJSON"`
	AuthenticatorData string `json:"authenticatorData"`
	Signature         string `json:"signature"`
	UserHandle        string `json:"userHandle,omitempty"`
}

type PasskeyAssertionPayload struct {
	ID                      string                          `json:"id"`
	RawID                   string                          `json:"rawId"`
	Type                    string                          `json:"type"`
	AuthenticatorAttachment string                          `json:"authenticatorAttachment,omitempty"`
	Response                PasskeyAssertionResponsePayload `json:"response"`
}

type PasskeyRecord struct {
	CredentialID string   `json:"credential_id"`
	Label        string   `json:"label"`
	AAGUID       string   `json:"aaguid,omitempty"`
	Transports   []string `json:"transports,omitempty"`
	SignCount    uint32   `json:"sign_count"`
	CreatedAt    string   `json:"created_at"`
	LastUsedAt   string   `json:"last_used_at,omitempty"`
}

type PasskeyRegisterBeginRequest struct {
	Label string `json:"label,omitempty"`
}

type PasskeyRegisterBeginResponse struct {
	ChallengeID string                                 `json:"challenge_id"`
	PublicKey   PublicKeyCredentialCreationOptionsJSON `json:"publicKey"`
	ExpiresAt   string                                 `json:"expires_at"`
}

type PasskeyRegisterFinishRequest struct {
	ChallengeID string                    `json:"challenge_id"`
	Label       string                    `json:"label,omitempty"`
	Credential  PasskeyAttestationPayload `json:"credential"`
}

type PasskeyLoginBeginRequest struct {
	Purpose string `json:"purpose,omitempty"`
}

type PasskeyLoginBeginResponse struct {
	ChallengeID string                                `json:"challenge_id"`
	PublicKey   PublicKeyCredentialRequestOptionsJSON `json:"publicKey"`
	ExpiresAt   string                                `json:"expires_at"`
}

type PasskeyLoginFinishRequest struct {
	ChallengeID    string                  `json:"challenge_id"`
	Credential     PasskeyAssertionPayload `json:"credential"`
	DeviceName     string                  `json:"device_name,omitempty"`
	Platform       string                  `json:"platform,omitempty"`
	ClientDeviceID string                  `json:"client_device_id,omitempty"`
	SetCookie      bool                    `json:"set_cookie,omitempty"`
}

type PasskeyStepUpFinishRequest struct {
	ChallengeID string                  `json:"challenge_id"`
	Credential  PasskeyAssertionPayload `json:"credential"`
}

type PasskeyStepUpFinishResponse struct {
	OK           bool   `json:"ok"`
	StepUpToken  string `json:"step_up_token"`
	CredentialID string `json:"credential_id"`
	ExpiresIn    int    `json:"expires_in"`
	ExpiresAt    string `json:"expires_at"`
}

type ListPasskeysResponse struct {
	Passkeys []PasskeyRecord `json:"passkeys"`
}

type DeletePasskeyResponse struct {
	OK           bool   `json:"ok"`
	CredentialID string `json:"credential_id"`
}

// ---- Bounded Pure-Go CBOR Decoder (RFC 8949 subset for WebAuthn / COSE) ----

func cborDecodeOne(data []byte, depth int) (any, int, error) {
	if depth > cborMaxDepth {
		return nil, 0, errors.New("cbor nesting depth exceeded")
	}
	if len(data) == 0 {
		return nil, 0, errors.New("unexpected end of cbor input")
	}

	ib := data[0]
	major := ib >> 5
	ai := ib & 0x1f
	pos := 1

	readArg := func() (uint64, error) {
		switch {
		case ai < 24:
			return uint64(ai), nil
		case ai == 24:
			if len(data) < pos+1 {
				return 0, errors.New("truncated cbor 1-byte argument")
			}
			v := uint64(data[pos])
			pos++
			return v, nil
		case ai == 25:
			if len(data) < pos+2 {
				return 0, errors.New("truncated cbor 2-byte argument")
			}
			v := uint64(binary.BigEndian.Uint16(data[pos : pos+2]))
			pos += 2
			return v, nil
		case ai == 26:
			if len(data) < pos+4 {
				return 0, errors.New("truncated cbor 4-byte argument")
			}
			v := uint64(binary.BigEndian.Uint32(data[pos : pos+4]))
			pos += 4
			return v, nil
		case ai == 27:
			if len(data) < pos+8 {
				return 0, errors.New("truncated cbor 8-byte argument")
			}
			v := binary.BigEndian.Uint64(data[pos : pos+8])
			pos += 8
			return v, nil
		default:
			return 0, fmt.Errorf("unsupported cbor additional info %d", ai)
		}
	}

	switch major {
	case 0: // unsigned integer
		v, err := readArg()
		if err != nil {
			return nil, 0, err
		}
		if v > math.MaxInt64 {
			return v, pos, nil
		}
		return int64(v), pos, nil

	case 1: // negative integer: -1 - arg
		v, err := readArg()
		if err != nil {
			return nil, 0, err
		}
		if v > math.MaxInt64 {
			return nil, 0, errors.New("cbor negative integer overflow")
		}
		return -1 - int64(v), pos, nil

	case 2: // byte string
		n, err := readArg()
		if err != nil {
			return nil, 0, err
		}
		if n > uint64(len(data)-pos) {
			return nil, 0, errors.New("cbor byte string exceeds buffer")
		}
		out := make([]byte, int(n))
		copy(out, data[pos:pos+int(n)])
		pos += int(n)
		return out, pos, nil

	case 3: // UTF-8 text string
		n, err := readArg()
		if err != nil {
			return nil, 0, err
		}
		if n > uint64(len(data)-pos) {
			return nil, 0, errors.New("cbor text string exceeds buffer")
		}
		s := string(data[pos : pos+int(n)])
		pos += int(n)
		return s, pos, nil

	case 4: // array
		n, err := readArg()
		if err != nil {
			return nil, 0, err
		}
		if n > cborMaxItems || n > uint64(len(data)-pos) {
			return nil, 0, errors.New("cbor array length out of bounds")
		}
		arr := make([]any, 0, int(n))
		for i := uint64(0); i < n; i++ {
			elem, used, err := cborDecodeOne(data[pos:], depth+1)
			if err != nil {
				return nil, 0, err
			}
			pos += used
			arr = append(arr, elem)
		}
		return arr, pos, nil

	case 5: // map
		n, err := readArg()
		if err != nil {
			return nil, 0, err
		}
		if n > cborMaxItems || n*2 > uint64(len(data)-pos) {
			return nil, 0, errors.New("cbor map length out of bounds")
		}
		m := make(map[any]any, int(n))
		for i := uint64(0); i < n; i++ {
			k, kUsed, err := cborDecodeOne(data[pos:], depth+1)
			if err != nil {
				return nil, 0, err
			}
			pos += kUsed
			v, vUsed, err := cborDecodeOne(data[pos:], depth+1)
			if err != nil {
				return nil, 0, err
			}
			pos += vUsed
			switch kt := k.(type) {
			case string, int64, uint64, bool:
				m[kt] = v
			default:
				return nil, 0, errors.New("unsupported cbor map key type")
			}
		}
		return m, pos, nil

	case 6: // semantic tag: skip tag number, return wrapped value
		if _, err := readArg(); err != nil {
			return nil, 0, err
		}
		inner, used, err := cborDecodeOne(data[pos:], depth+1)
		if err != nil {
			return nil, 0, err
		}
		return inner, pos + used, nil

	case 7: // simple values and floats
		switch ai {
		case 20:
			return false, pos, nil
		case 21:
			return true, pos, nil
		case 22, 23:
			return nil, pos, nil
		case 24:
			if len(data) < pos+1 {
				return nil, 0, errors.New("truncated cbor simple value")
			}
			return data[pos], pos + 1, nil
		case 25: // float16
			if len(data) < pos+2 {
				return nil, 0, errors.New("truncated cbor float16")
			}
			return binary.BigEndian.Uint16(data[pos : pos+2]), pos + 2, nil
		case 26: // float32
			if len(data) < pos+4 {
				return nil, 0, errors.New("truncated cbor float32")
			}
			return math.Float32frombits(binary.BigEndian.Uint32(data[pos : pos+4])), pos + 4, nil
		case 27: // float64
			if len(data) < pos+8 {
				return nil, 0, errors.New("truncated cbor float64")
			}
			return math.Float64frombits(binary.BigEndian.Uint64(data[pos : pos+8])), pos + 8, nil
		default:
			return nil, 0, fmt.Errorf("unsupported cbor simple/float info %d", ai)
		}
	default:
		return nil, 0, errors.New("invalid cbor major type")
	}
}

func cborDecodeExact(data []byte) (any, error) {
	val, used, err := cborDecodeOne(data, 0)
	if err != nil {
		return nil, err
	}
	if used != len(data) {
		return nil, errors.New("trailing bytes after cbor object")
	}
	return val, nil
}

// ---- COSE Public Key Parsing & Signature Verification ----

type parsedCOSEKey struct {
	Alg int
	Pub crypto.PublicKey
}

func parseCOSEPublicKey(raw []byte) (parsedCOSEKey, error) {
	val, err := cborDecodeExact(raw)
	if err != nil {
		return parsedCOSEKey{}, fmt.Errorf("invalid COSE key CBOR: %w", err)
	}
	m, ok := val.(map[any]any)
	if !ok {
		return parsedCOSEKey{}, errors.New("COSE key must be a CBOR map")
	}

	kty, ok := m[int64(1)].(int64)
	if !ok {
		return parsedCOSEKey{}, errors.New("COSE key missing kty")
	}
	alg, ok := m[int64(3)].(int64)
	if !ok {
		return parsedCOSEKey{}, errors.New("COSE key missing alg")
	}

	switch {
	case kty == 2 && alg == coseAlgES256:
		crv, ok := m[int64(-1)].(int64)
		if !ok || crv != 1 { // P-256
			return parsedCOSEKey{}, errors.New("unsupported EC2 curve")
		}
		xBytes, okX := m[int64(-2)].([]byte)
		yBytes, okY := m[int64(-3)].([]byte)
		if !okX || !okY || len(xBytes) != 32 || len(yBytes) != 32 {
			return parsedCOSEKey{}, errors.New("invalid P-256 coordinate length")
		}
		// Validate point is strictly on P-256 via stdlib crypto/ecdh.
		uncompressed := make([]byte, 65)
		uncompressed[0] = 0x04
		copy(uncompressed[1:33], xBytes)
		copy(uncompressed[33:65], yBytes)
		if _, err := ecdh.P256().NewPublicKey(uncompressed); err != nil {
			return parsedCOSEKey{}, fmt.Errorf("invalid P-256 public key point: %w", err)
		}
		pub := &ecdsa.PublicKey{
			Curve: elliptic.P256(),
			X:     new(big.Int).SetBytes(xBytes),
			Y:     new(big.Int).SetBytes(yBytes),
		}
		return parsedCOSEKey{Alg: coseAlgES256, Pub: pub}, nil

	case kty == 1 && alg == coseAlgEdDSA:
		crv, ok := m[int64(-1)].(int64)
		if !ok || crv != 6 { // Ed25519
			return parsedCOSEKey{}, errors.New("unsupported OKP curve")
		}
		xBytes, ok := m[int64(-2)].([]byte)
		if !ok || len(xBytes) != ed25519.PublicKeySize {
			return parsedCOSEKey{}, errors.New("invalid Ed25519 public key length")
		}
		pub := make(ed25519.PublicKey, ed25519.PublicKeySize)
		copy(pub, xBytes)
		return parsedCOSEKey{Alg: coseAlgEdDSA, Pub: pub}, nil

	case kty == 3 && alg == coseAlgRS256:
		nBytes, okN := m[int64(-1)].([]byte)
		eBytes, okE := m[int64(-2)].([]byte)
		if !okN || !okE || len(nBytes) < 256 || len(nBytes) > 1024 || len(eBytes) == 0 || len(eBytes) > 8 {
			return parsedCOSEKey{}, errors.New("invalid RSA public key parameters")
		}
		n := new(big.Int).SetBytes(nBytes)
		eBig := new(big.Int).SetBytes(eBytes)
		if !eBig.IsInt64() {
			return parsedCOSEKey{}, errors.New("invalid RSA exponent")
		}
		eVal := eBig.Int64()
		if eVal < 3 || eVal > math.MaxInt32 || eVal%2 == 0 {
			return parsedCOSEKey{}, errors.New("invalid RSA exponent")
		}
		pub := &rsa.PublicKey{N: n, E: int(eVal)}
		return parsedCOSEKey{Alg: coseAlgRS256, Pub: pub}, nil

	default:
		return parsedCOSEKey{}, fmt.Errorf("unsupported COSE key kty=%d alg=%d", kty, alg)
	}
}

func verifyCOSESignature(key parsedCOSEKey, authData, clientDataHash, sig []byte) bool {
	if len(sig) == 0 || len(authData) < 37 || len(clientDataHash) != sha256.Size {
		return false
	}
	signed := make([]byte, len(authData)+len(clientDataHash))
	copy(signed, authData)
	copy(signed[len(authData):], clientDataHash)

	switch key.Alg {
	case coseAlgES256:
		pub, ok := key.Pub.(*ecdsa.PublicKey)
		if !ok {
			return false
		}
		digest := sha256.Sum256(signed)
		return ecdsa.VerifyASN1(pub, digest[:], sig)

	case coseAlgEdDSA:
		pub, ok := key.Pub.(ed25519.PublicKey)
		if !ok {
			return false
		}
		return ed25519.Verify(pub, signed, sig)

	case coseAlgRS256:
		pub, ok := key.Pub.(*rsa.PublicKey)
		if !ok {
			return false
		}
		digest := sha256.Sum256(signed)
		return rsa.VerifyPKCS1v15(pub, crypto.SHA256, digest[:], sig) == nil

	default:
		return false
	}
}

// ---- WebAuthn Binary & ClientData Parsing ----

type webAuthnClientData struct {
	Type        string `json:"type"`
	Challenge   string `json:"challenge"`
	Origin      string `json:"origin"`
	CrossOrigin bool   `json:"crossOrigin,omitempty"`
}

type parsedAuthenticatorData struct {
	RPIDHash     [32]byte
	Flags        byte
	SignCount    uint32
	AAGUID       string
	CredentialID []byte
	COSEKeyBytes []byte
}

func decodeBase64URLFlexible(encoded string) ([]byte, error) {
	s := strings.TrimSpace(encoded)
	if s == "" {
		return nil, errors.New("empty base64url value")
	}
	s = strings.TrimRight(s, "=")
	return base64.RawURLEncoding.DecodeString(s)
}

func formatAAGUID(raw []byte) string {
	if len(raw) != 16 {
		return ""
	}
	h := hex.EncodeToString(raw)
	return h[0:8] + "-" + h[8:12] + "-" + h[12:16] + "-" + h[16:20] + "-" + h[20:32]
}

func parseAuthenticatorData(raw []byte, expectAttested bool) (parsedAuthenticatorData, error) {
	if len(raw) < 37 {
		return parsedAuthenticatorData{}, errors.New("authenticatorData too short")
	}
	var out parsedAuthenticatorData
	copy(out.RPIDHash[:], raw[0:32])
	out.Flags = raw[32]
	out.SignCount = binary.BigEndian.Uint32(raw[33:37])

	pos := 37
	hasAT := out.Flags&webAuthnFlagAT != 0
	hasED := out.Flags&webAuthnFlagED != 0

	if expectAttested {
		if !hasAT {
			return parsedAuthenticatorData{}, errors.New("missing AT flag in attestation authenticatorData")
		}
		if len(raw) < pos+18 {
			return parsedAuthenticatorData{}, errors.New("truncated attested credential data")
		}
		out.AAGUID = formatAAGUID(raw[pos : pos+16])
		pos += 16
		credIDLen := int(binary.BigEndian.Uint16(raw[pos : pos+2]))
		pos += 2
		if credIDLen < 1 || credIDLen > 1023 || len(raw) < pos+credIDLen {
			return parsedAuthenticatorData{}, errors.New("invalid credentialId length")
		}
		out.CredentialID = make([]byte, credIDLen)
		copy(out.CredentialID, raw[pos:pos+credIDLen])
		pos += credIDLen

		_, coseUsed, err := cborDecodeOne(raw[pos:], 0)
		if err != nil {
			return parsedAuthenticatorData{}, fmt.Errorf("invalid COSE public key CBOR: %w", err)
		}
		out.COSEKeyBytes = make([]byte, coseUsed)
		copy(out.COSEKeyBytes, raw[pos:pos+coseUsed])
		pos += coseUsed
	} else if hasAT {
		return parsedAuthenticatorData{}, errors.New("unexpected AT flag in assertion authenticatorData")
	}

	if hasED {
		if pos >= len(raw) {
			return parsedAuthenticatorData{}, errors.New("ED flag set without extension data")
		}
		extVal, extUsed, err := cborDecodeOne(raw[pos:], 0)
		if err != nil {
			return parsedAuthenticatorData{}, fmt.Errorf("invalid authenticatorData extensions: %w", err)
		}
		if _, ok := extVal.(map[any]any); !ok {
			return parsedAuthenticatorData{}, errors.New("authenticatorData extensions must be a CBOR map")
		}
		pos += extUsed
	}
	if pos != len(raw) {
		return parsedAuthenticatorData{}, errors.New("unexpected trailing bytes in authenticatorData")
	}
	return out, nil
}

func verifyWebAuthnClientData(rawB64, expectedType, expectedChallenge, expectedOrigin, expectedRPID string, extraAllowedOrigins []string) ([]byte, error) {
	rawBytes, err := decodeBase64URLFlexible(rawB64)
	if err != nil {
		return nil, ErrAuthInvalid
	}
	var cd webAuthnClientData
	if err := json.Unmarshal(rawBytes, &cd); err != nil {
		return nil, ErrAuthInvalid
	}
	if cd.CrossOrigin {
		return nil, ErrAuthInvalid
	}
	if cd.Type != expectedType {
		return nil, ErrAuthInvalid
	}
	gotChallenge := strings.TrimRight(strings.TrimSpace(cd.Challenge), "=")
	wantChallenge := strings.TrimRight(strings.TrimSpace(expectedChallenge), "=")
	if len(gotChallenge) == 0 || subtle.ConstantTimeCompare([]byte(gotChallenge), []byte(wantChallenge)) != 1 {
		return nil, ErrAuthInvalid
	}

	gotOrigin, ok := normalizeOriginString(cd.Origin)
	if !ok {
		return nil, ErrAuthInvalid
	}
	originMatched := false
	if len(extraAllowedOrigins) > 0 {
		for _, allowed := range extraAllowedOrigins {
			if normAllowed, okA := normalizeOriginString(allowed); okA && subtle.ConstantTimeCompare([]byte(gotOrigin), []byte(normAllowed)) == 1 {
				originMatched = true
				break
			}
		}
	} else if expectedOrigin != "" {
		if normExp, okExp := normalizeOriginString(expectedOrigin); okExp && subtle.ConstantTimeCompare([]byte(gotOrigin), []byte(normExp)) == 1 {
			originMatched = true
		}
	}
	if !originMatched {
		return nil, ErrAuthInvalid
	}
	if expectedRPID != "" {
		u, uerr := url.Parse(gotOrigin)
		if uerr != nil || !originMatchesRPID(u.Hostname(), expectedRPID) {
			return nil, ErrAuthInvalid
		}
	}
	return rawBytes, nil
}

func normalizeOriginString(raw string) (string, bool) {
	s := strings.TrimSpace(raw)
	if s == "" || s == "*" {
		return "", false
	}
	u, err := url.Parse(s)
	if err != nil {
		return "", false
	}
	scheme := strings.ToLower(u.Scheme)
	if (scheme != "http" && scheme != "https") || u.Host == "" || u.Path != "" || u.RawQuery != "" || u.Fragment != "" || u.User != nil {
		return "", false
	}
	return scheme + "://" + strings.ToLower(u.Host), true
}

func originMatchesRPID(originHost, rpID string) bool {
	h := strings.ToLower(strings.TrimSuffix(strings.TrimSpace(originHost), "."))
	r := strings.ToLower(strings.TrimSuffix(strings.TrimSpace(rpID), "."))
	if h == "" || r == "" {
		return false
	}
	if h == r {
		return true
	}
	// IP addresses cannot have subdomains.
	if net.ParseIP(r) != nil {
		return false
	}
	return strings.HasSuffix(h, "."+r)
}

func (h *Handler) resolveWebAuthnOriginAndRPID(r *http.Request) (origin string, rpID string) {
	reqScheme := "http"
	if r.TLS != nil || strings.EqualFold(strings.TrimSpace(r.Header.Get("X-Forwarded-Proto")), "https") {
		reqScheme = "https"
	}
	host := strings.ToLower(strings.TrimSpace(r.Host))
	hostOnly := host
	if hp, _, err := net.SplitHostPort(host); err == nil {
		hostOnly = strings.Trim(hp, "[]")
	} else {
		hostOnly = strings.Trim(host, "[]")
	}

	reqOrigin := ""
	if norm, ok := normalizeOriginString(r.Header.Get("Origin")); ok {
		reqOrigin = norm
	}

	if h.webAuthnRPID != "" {
		rpID = strings.ToLower(strings.TrimSpace(h.webAuthnRPID))
	} else if reqOrigin != "" {
		if u, err := url.Parse(reqOrigin); err == nil && u.Hostname() != "" {
			rpID = strings.ToLower(u.Hostname())
		}
	}
	if rpID == "" {
		rpID = hostOnly
	}
	if rpID == "" {
		rpID = "localhost"
	}

	allowed := h.effectiveWebAuthnOrigins()
	if len(allowed) > 0 {
		if reqOrigin != "" {
			for _, a := range allowed {
				if reqOrigin == a {
					origin = reqOrigin
					break
				}
			}
		}
		if origin == "" {
			origin = allowed[0]
		}
		return origin, rpID
	}

	if reqOrigin != "" {
		if u, err := url.Parse(reqOrigin); err == nil && originMatchesRPID(u.Hostname(), rpID) {
			origin = reqOrigin
		}
	}
	if origin == "" {
		if host != "" {
			origin = reqScheme + "://" + host
		} else {
			origin = reqScheme + "://" + rpID
		}
	}
	return origin, rpID
}

// ---- HubStore WebAuthn Persistence & Verification Methods ----

type webAuthnChallengeRow struct {
	ChallengeID string
	Challenge   string
	Kind        string
	RPID        string
	Origin      string
	DeviceID    string
	SessionID   string
	ClientIP    string
	ExpiresAt   string
	ConsumedAt  string
}

type webAuthnCredentialRow struct {
	CredentialID  string
	DeviceID      string
	Label         string
	RPID          string
	PublicKeyCOSE []byte
	COSEAlg       int
	SignCount     uint32
	AAGUID        string
	Transports    []string
	Status        string
	CreatedAt     string
	LastUsedAt    string
}

// CreateWebAuthnChallenge creates a single-use challenge in webauthn_challenges (TTL 120s).
func (s *HubStore) CreateWebAuthnChallenge(ctx context.Context, kind, rpID, origin, deviceID, sessionID, clientIP string) (webAuthnChallengeRow, error) {
	if kind != "register" && kind != "login" && kind != "step_up" {
		return webAuthnChallengeRow{}, fmt.Errorf("%w: invalid webauthn challenge kind", ErrInvalidArgument)
	}
	prefix := "pkc_"
	if kind == "login" {
		prefix = "pkl_"
	} else if kind == "step_up" {
		prefix = "pks_"
	}
	challengeID, err := RandomPrefixedID(prefix)
	if err != nil {
		return webAuthnChallengeRow{}, err
	}
	challenge, err := RandomToken(32)
	if err != nil {
		return webAuthnChallengeRow{}, err
	}
	now := s.nowShanghai()
	nowStr := now.Format(time.RFC3339)
	expStr := now.Add(WebAuthnChallengeTTL).Format(time.RFC3339)

	if _, err := s.db.ExecContext(ctx, `
		INSERT INTO webauthn_challenges (
			challenge_id, challenge, kind, rp_id, origin, device_id, session_id, client_ip, expires_at, consumed_at, created_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?)`,
		challengeID, challenge, kind, rpID, origin, deviceID, sessionID, strings.TrimSpace(clientIP), expStr, nowStr,
	); err != nil {
		return webAuthnChallengeRow{}, err
	}

	return webAuthnChallengeRow{
		ChallengeID: challengeID,
		Challenge:   challenge,
		Kind:        kind,
		RPID:        rpID,
		Origin:      origin,
		DeviceID:    deviceID,
		SessionID:   sessionID,
		ClientIP:    strings.TrimSpace(clientIP),
		ExpiresAt:   expStr,
	}, nil
}

func (s *HubStore) consumeWebAuthnChallengeTx(ctx context.Context, tx *sql.Tx, kind, challengeID, challengeValue, requireSessionID string) (webAuthnChallengeRow, error) {
	now := s.nowShanghai()
	nowStr := now.Format(time.RFC3339)

	var row webAuthnChallengeRow
	var err error
	if strings.TrimSpace(challengeID) != "" {
		err = tx.QueryRowContext(ctx, `
			SELECT challenge_id, challenge, kind, rp_id, origin, device_id, session_id, client_ip, expires_at, consumed_at
			FROM webauthn_challenges
			WHERE challenge_id = ? AND kind = ? AND rp_id != ?`,
			strings.TrimSpace(challengeID), kind, stepUpTokenRPIDMarker,
		).Scan(
			&row.ChallengeID, &row.Challenge, &row.Kind, &row.RPID, &row.Origin,
			&row.DeviceID, &row.SessionID, &row.ClientIP, &row.ExpiresAt, &row.ConsumedAt,
		)
	} else if strings.TrimSpace(challengeValue) != "" {
		err = tx.QueryRowContext(ctx, `
			SELECT challenge_id, challenge, kind, rp_id, origin, device_id, session_id, client_ip, expires_at, consumed_at
			FROM webauthn_challenges
			WHERE challenge = ? AND kind = ? AND rp_id != ?`,
			strings.TrimRight(strings.TrimSpace(challengeValue), "="), kind, stepUpTokenRPIDMarker,
		).Scan(
			&row.ChallengeID, &row.Challenge, &row.Kind, &row.RPID, &row.Origin,
			&row.DeviceID, &row.SessionID, &row.ClientIP, &row.ExpiresAt, &row.ConsumedAt,
		)
	} else {
		return webAuthnChallengeRow{}, ErrAuthInvalid
	}
	if errors.Is(err, sql.ErrNoRows) {
		return webAuthnChallengeRow{}, ErrAuthInvalid
	}
	if err != nil {
		return webAuthnChallengeRow{}, err
	}
	if row.ConsumedAt != "" {
		return webAuthnChallengeRow{}, ErrAuthInvalid
	}
	if requireSessionID != "" && row.SessionID != requireSessionID {
		return webAuthnChallengeRow{}, ErrAuthInvalid
	}
	expTime, perr := time.Parse(time.RFC3339, row.ExpiresAt)
	if perr != nil || !now.Before(expTime) {
		return webAuthnChallengeRow{}, ErrAuthInvalid
	}

	res, err := tx.ExecContext(ctx, `
		UPDATE webauthn_challenges
		SET consumed_at = ?
		WHERE challenge_id = ? AND consumed_at = ''`,
		nowStr, row.ChallengeID,
	)
	if err != nil {
		return webAuthnChallengeRow{}, err
	}
	if n, _ := res.RowsAffected(); n != 1 {
		return webAuthnChallengeRow{}, ErrAuthInvalid
	}
	row.ConsumedAt = nowStr
	return row, nil
}

// ListPasskeys returns all active registered WebAuthn credentials without exposing raw key bytes.
func (s *HubStore) ListPasskeys(ctx context.Context) ([]PasskeyRecord, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT credential_id, label, aaguid, transports_json, sign_count, created_at, last_used_at
		FROM webauthn_credentials
		WHERE status = 'active'
		ORDER BY created_at DESC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]PasskeyRecord, 0, 4)
	for rows.Next() {
		var rec PasskeyRecord
		var transportsJSON string
		var signCount int64
		if err := rows.Scan(&rec.CredentialID, &rec.Label, &rec.AAGUID, &transportsJSON, &signCount, &rec.CreatedAt, &rec.LastUsedAt); err != nil {
			return nil, err
		}
		if signCount > 0 {
			rec.SignCount = uint32(signCount)
		}
		if transportsJSON != "" {
			_ = json.Unmarshal([]byte(transportsJSON), &rec.Transports)
		}
		out = append(out, rec)
	}
	return out, rows.Err()
}

func (s *HubStore) listActiveCredentialDescriptors(ctx context.Context, rpID string) ([]PublicKeyCredentialDescriptorJSON, error) {
	var rows *sql.Rows
	var err error
	if rpID != "" {
		rows, err = s.db.QueryContext(ctx, `
			SELECT credential_id, transports_json
			FROM webauthn_credentials
			WHERE status = 'active' AND rp_id = ?
			ORDER BY created_at ASC`, rpID)
	} else {
		rows, err = s.db.QueryContext(ctx, `
			SELECT credential_id, transports_json
			FROM webauthn_credentials
			WHERE status = 'active'
			ORDER BY created_at ASC`)
	}
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]PublicKeyCredentialDescriptorJSON, 0)
	for rows.Next() {
		var id, transportsJSON string
		if err := rows.Scan(&id, &transportsJSON); err != nil {
			return nil, err
		}
		var transports []string
		if transportsJSON != "" {
			_ = json.Unmarshal([]byte(transportsJSON), &transports)
		}
		out = append(out, PublicKeyCredentialDescriptorJSON{
			Type:       "public-key",
			ID:         id,
			Transports: transports,
		})
	}
	return out, rows.Err()
}

// DeletePasskey revokes an active Passkey credential by credential_id.
func (s *HubStore) DeletePasskey(ctx context.Context, credentialID string) error {
	cid := strings.TrimSpace(credentialID)
	if cid == "" {
		return fmt.Errorf("%w: credential_id is required", ErrInvalidArgument)
	}
	nowStr := s.nowShanghai().Format(time.RFC3339)
	res, err := s.db.ExecContext(ctx, `
		UPDATE webauthn_credentials
		SET status = 'revoked', revoked_at = ?
		WHERE credential_id = ? AND status = 'active'`,
		nowStr, cid,
	)
	if err != nil {
		return err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return err
	}
	if n == 0 {
		return ErrNotFound
	}
	return nil
}

// consumeWebAuthnChallenge atomically consumes a WebAuthn challenge in its own transaction
// so failed cryptographic assertions cannot probe the same challenge repeatedly.
func (s *HubStore) consumeWebAuthnChallenge(ctx context.Context, kind, challengeID, challengeValue, requireSessionID string) (webAuthnChallengeRow, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return webAuthnChallengeRow{}, err
	}
	defer tx.Rollback()
	row, err := s.consumeWebAuthnChallengeTx(ctx, tx, kind, challengeID, challengeValue, requireSessionID)
	if err != nil {
		return webAuthnChallengeRow{}, err
	}
	if err := tx.Commit(); err != nil {
		return webAuthnChallengeRow{}, err
	}
	return row, nil
}

// RegisterPasskey finishes WebAuthn registration, validating clientDataJSON, attestationObject CBOR,
// rpIdHash, UP/AT flags, and COSE public key (ES256 / EdDSA / RS256), and persists the credential.
func (s *HubStore) RegisterPasskey(ctx context.Context, sessionID, deviceID string, req PasskeyRegisterFinishRequest, allowedOrigins []string) (PasskeyRecord, error) {
	if req.Credential.Type != "public-key" {
		return PasskeyRecord{}, ErrAuthInvalid
	}

	chRow, err := s.consumeWebAuthnChallenge(ctx, "register", req.ChallengeID, "", sessionID)
	if err != nil {
		return PasskeyRecord{}, err
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return PasskeyRecord{}, err
	}
	defer tx.Rollback()

	if _, err := verifyWebAuthnClientData(
		req.Credential.Response.ClientDataJSON,
		"webauthn.create",
		chRow.Challenge,
		chRow.Origin,
		chRow.RPID,
		allowedOrigins,
	); err != nil {
		return PasskeyRecord{}, ErrAuthInvalid
	}

	attObjBytes, err := decodeBase64URLFlexible(req.Credential.Response.AttestationObject)
	if err != nil {
		return PasskeyRecord{}, ErrAuthInvalid
	}
	attVal, err := cborDecodeExact(attObjBytes)
	if err != nil {
		return PasskeyRecord{}, ErrAuthInvalid
	}
	attMap, ok := attVal.(map[any]any)
	if !ok {
		return PasskeyRecord{}, ErrAuthInvalid
	}
	authDataBytes, ok := attMap["authData"].([]byte)
	if !ok {
		return PasskeyRecord{}, ErrAuthInvalid
	}

	ad, err := parseAuthenticatorData(authDataBytes, true)
	if err != nil {
		return PasskeyRecord{}, ErrAuthInvalid
	}

	// Verify rpIdHash == SHA256(rpID)
	expectedRPHash := sha256.Sum256([]byte(chRow.RPID))
	if subtle.ConstantTimeCompare(ad.RPIDHash[:], expectedRPHash[:]) != 1 {
		return PasskeyRecord{}, ErrAuthInvalid
	}
	// Verify User Present (UP) flag is set.
	if ad.Flags&webAuthnFlagUP == 0 {
		return PasskeyRecord{}, ErrAuthInvalid
	}

	// Validate COSE public key (ES256, EdDSA, RS256).
	coseKey, err := parseCOSEPublicKey(ad.COSEKeyBytes)
	if err != nil {
		return PasskeyRecord{}, ErrAuthInvalid
	}

	credIDB64 := base64.RawURLEncoding.EncodeToString(ad.CredentialID)
	if req.Credential.RawID != "" {
		rawIDBytes, decErr := decodeBase64URLFlexible(req.Credential.RawID)
		if decErr != nil || subtle.ConstantTimeCompare(rawIDBytes, ad.CredentialID) != 1 {
			return PasskeyRecord{}, ErrAuthInvalid
		}
	}
	if req.Credential.ID != "" && strings.TrimRight(req.Credential.ID, "=") != credIDB64 {
		return PasskeyRecord{}, ErrAuthInvalid
	}

	var existing int
	if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM webauthn_credentials WHERE credential_id = ?`, credIDB64).Scan(&existing); err != nil {
		return PasskeyRecord{}, err
	}
	if existing > 0 {
		return PasskeyRecord{}, fmt.Errorf("%w: passkey credential already registered", ErrConflict)
	}

	label := strings.TrimSpace(req.Label)
	if label == "" {
		label = "Passkey"
	}
	if len(label) > 64 {
		label = label[:64]
	}

	transports := req.Credential.Response.Transports
	if transports == nil {
		transports = []string{}
	}
	transportsJSON, err := json.Marshal(transports)
	if err != nil {
		transportsJSON = []byte("[]")
	}

	nowStr := s.nowShanghai().Format(time.RFC3339)
	backupEligible := boolToInt(ad.Flags&webAuthnFlagBE != 0)
	backupState := boolToInt(ad.Flags&webAuthnFlagBS != 0)

	if _, err := tx.ExecContext(ctx, `
		INSERT INTO webauthn_credentials (
			credential_id, device_id, label, rp_id, public_key_cose, cose_alg, sign_count,
			aaguid, transports_json, backup_eligible, backup_state, status, created_at, last_used_at, revoked_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, '', '')`,
		credIDB64, deviceID, label, chRow.RPID, ad.COSEKeyBytes, coseKey.Alg, ad.SignCount,
		ad.AAGUID, string(transportsJSON), backupEligible, backupState, nowStr,
	); err != nil {
		return PasskeyRecord{}, err
	}

	if err := tx.Commit(); err != nil {
		return PasskeyRecord{}, err
	}

	return PasskeyRecord{
		CredentialID: credIDB64,
		Label:        label,
		AAGUID:       ad.AAGUID,
		Transports:   transports,
		SignCount:    ad.SignCount,
		CreatedAt:    nowStr,
	}, nil
}

// verifyWebAuthnAssertionTx validates an assertion against an already-consumed challenge
// inside an active transaction and updates sign_count on success.
// Returns (credentialRow, cloneSuspected, err).
func (s *HubStore) verifyWebAuthnAssertionTx(
	ctx context.Context,
	tx *sql.Tx,
	chRow webAuthnChallengeRow,
	cred PasskeyAssertionPayload,
	allowedOrigins []string,
) (webAuthnCredentialRow, bool, error) {
	if cred.Type != "public-key" {
		return webAuthnCredentialRow{}, false, ErrAuthInvalid
	}

	clientDataBytes, err := verifyWebAuthnClientData(
		cred.Response.ClientDataJSON,
		"webauthn.get",
		chRow.Challenge,
		chRow.Origin,
		chRow.RPID,
		allowedOrigins,
	)
	if err != nil {
		return webAuthnCredentialRow{}, false, ErrAuthInvalid
	}

	authDataBytes, err := decodeBase64URLFlexible(cred.Response.AuthenticatorData)
	if err != nil {
		return webAuthnCredentialRow{}, false, ErrAuthInvalid
	}
	ad, err := parseAuthenticatorData(authDataBytes, false)
	if err != nil {
		return webAuthnCredentialRow{}, false, ErrAuthInvalid
	}

	// Verify rpIdHash == SHA256(rpID)
	expectedRPHash := sha256.Sum256([]byte(chRow.RPID))
	if subtle.ConstantTimeCompare(ad.RPIDHash[:], expectedRPHash[:]) != 1 {
		return webAuthnCredentialRow{}, false, ErrAuthInvalid
	}
	// Verify User Present (UP) AND User Verified (UV) flags.
	if ad.Flags&webAuthnFlagUP == 0 || ad.Flags&webAuthnFlagUV == 0 {
		return webAuthnCredentialRow{}, false, ErrAuthInvalid
	}

	sigBytes, err := decodeBase64URLFlexible(cred.Response.Signature)
	if err != nil || len(sigBytes) == 0 {
		return webAuthnCredentialRow{}, false, ErrAuthInvalid
	}

	credID := strings.TrimRight(strings.TrimSpace(cred.ID), "=")
	if credID == "" && cred.RawID != "" {
		if rawID, decErr := decodeBase64URLFlexible(cred.RawID); decErr == nil {
			credID = base64.RawURLEncoding.EncodeToString(rawID)
		}
	}
	if credID == "" {
		return webAuthnCredentialRow{}, false, ErrAuthInvalid
	}

	var stored webAuthnCredentialRow
	var transportsJSON string
	var signCount int64
	err = tx.QueryRowContext(ctx, `
		SELECT credential_id, device_id, label, rp_id, public_key_cose, cose_alg, sign_count, aaguid, transports_json, status, created_at, last_used_at
		FROM webauthn_credentials
		WHERE credential_id = ? AND status = 'active'`, credID).Scan(
		&stored.CredentialID, &stored.DeviceID, &stored.Label, &stored.RPID,
		&stored.PublicKeyCOSE, &stored.COSEAlg, &signCount, &stored.AAGUID,
		&transportsJSON, &stored.Status, &stored.CreatedAt, &stored.LastUsedAt,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return webAuthnCredentialRow{}, false, ErrAuthInvalid
	}
	if err != nil {
		return webAuthnCredentialRow{}, false, err
	}
	if signCount > 0 {
		stored.SignCount = uint32(signCount)
	}
	if stored.RPID != chRow.RPID {
		return webAuthnCredentialRow{}, false, ErrAuthInvalid
	}

	coseKey, err := parseCOSEPublicKey(stored.PublicKeyCOSE)
	if err != nil || coseKey.Alg != stored.COSEAlg {
		return webAuthnCredentialRow{}, false, ErrAuthInvalid
	}

	clientDataHash := sha256.Sum256(clientDataBytes)
	if !verifyCOSESignature(coseKey, authDataBytes, clientDataHash[:], sigBytes) {
		return webAuthnCredentialRow{}, false, ErrAuthInvalid
	}

	// Anti-clone monotonic signCount check (W3C WebAuthn Level 2 §7.2 step 21).
	if stored.SignCount > 0 || ad.SignCount > 0 {
		if ad.SignCount <= stored.SignCount {
			return stored, true, ErrAuthInvalid
		}
	}

	nowStr := s.nowShanghai().Format(time.RFC3339)
	if _, err := tx.ExecContext(ctx, `
		UPDATE webauthn_credentials
		SET sign_count = ?, last_used_at = ?
		WHERE credential_id = ?`,
		ad.SignCount, nowStr, stored.CredentialID,
	); err != nil {
		return webAuthnCredentialRow{}, false, err
	}
	stored.SignCount = ad.SignCount
	stored.LastUsedAt = nowStr
	return stored, false, nil
}

func (s *HubStore) consumeAssertionChallenge(ctx context.Context, kind, challengeID, requireSessionID string, cred PasskeyAssertionPayload) (webAuthnChallengeRow, error) {
	if cred.Type != "public-key" {
		return webAuthnChallengeRow{}, ErrAuthInvalid
	}
	var preChallenge string
	if strings.TrimSpace(challengeID) == "" {
		rawCD, decErr := decodeBase64URLFlexible(cred.Response.ClientDataJSON)
		if decErr != nil {
			return webAuthnChallengeRow{}, ErrAuthInvalid
		}
		var cd webAuthnClientData
		if jErr := json.Unmarshal(rawCD, &cd); jErr != nil || strings.TrimSpace(cd.Challenge) == "" {
			return webAuthnChallengeRow{}, ErrAuthInvalid
		}
		preChallenge = cd.Challenge
	}
	return s.consumeWebAuthnChallenge(ctx, kind, challengeID, preChallenge, requireSessionID)
}

// IssueStepUpToken verifies a step_up WebAuthn assertion for sessionID and mints a
// single-use step_up_token (TTL 60s) persisted in hub.db.
func (s *HubStore) IssueStepUpToken(ctx context.Context, sessionID, deviceID string, req PasskeyStepUpFinishRequest, allowedOrigins []string) (PasskeyStepUpFinishResponse, bool, error) {
	chRow, err := s.consumeAssertionChallenge(ctx, "step_up", req.ChallengeID, sessionID, req.Credential)
	if err != nil {
		return PasskeyStepUpFinishResponse{}, false, err
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return PasskeyStepUpFinishResponse{}, false, err
	}
	defer tx.Rollback()

	cred, cloneSuspected, err := s.verifyWebAuthnAssertionTx(ctx, tx, chRow, req.Credential, allowedOrigins)
	if err != nil {
		return PasskeyStepUpFinishResponse{}, cloneSuspected, err
	}

	tokenID, err := RandomPrefixedID("sup_")
	if err != nil {
		return PasskeyStepUpFinishResponse{}, false, err
	}
	rawSuffix, err := RandomToken(32)
	if err != nil {
		return PasskeyStepUpFinishResponse{}, false, err
	}
	stepUpToken := StepUpTokenPrefix + rawSuffix

	now := s.nowShanghai()
	nowStr := now.Format(time.RFC3339)
	expStr := now.Add(StepUpTokenTTL).Format(time.RFC3339)

	if _, err := tx.ExecContext(ctx, `
		INSERT INTO webauthn_challenges (
			challenge_id, challenge, kind, rp_id, origin, device_id, session_id, client_ip, expires_at, consumed_at, created_at
		) VALUES (?, ?, 'step_up', ?, '', ?, ?, '', ?, '', ?)`,
		tokenID, stepUpTokenValuePrefix+HashToken(stepUpToken), stepUpTokenRPIDMarker, deviceID, sessionID, expStr, nowStr,
	); err != nil {
		return PasskeyStepUpFinishResponse{}, false, err
	}

	if err := tx.Commit(); err != nil {
		return PasskeyStepUpFinishResponse{}, false, err
	}
	return PasskeyStepUpFinishResponse{
		OK:           true,
		StepUpToken:  stepUpToken,
		CredentialID: cred.CredentialID,
		ExpiresIn:    int(StepUpTokenTTL.Seconds()),
		ExpiresAt:    expStr,
	}, false, nil
}

// VerifyStepUpToken validates and atomically consumes a single-use step-up token
// issued for sessionID (usable by M2/M3 C-level approvals and emergency freeze).
func (s *HubStore) VerifyStepUpToken(ctx context.Context, sessionID, token string) error {
	sid := strings.TrimSpace(sessionID)
	tok := strings.TrimSpace(token)
	if sid == "" || !strings.HasPrefix(tok, StepUpTokenPrefix) || len(tok) <= len(StepUpTokenPrefix) {
		return ErrAuthInvalid
	}

	now := s.nowShanghai()
	nowStr := now.Format(time.RFC3339)
	lookup := stepUpTokenValuePrefix + HashToken(tok)

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()

	var id, storedSession, expiresAt, consumedAt string
	err = tx.QueryRowContext(ctx, `
		SELECT challenge_id, session_id, expires_at, consumed_at
		FROM webauthn_challenges
		WHERE challenge = ? AND kind = 'step_up' AND rp_id = ?`,
		lookup, stepUpTokenRPIDMarker,
	).Scan(&id, &storedSession, &expiresAt, &consumedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrAuthInvalid
	}
	if err != nil {
		return err
	}
	if storedSession != sid || consumedAt != "" {
		return ErrAuthInvalid
	}
	expTime, perr := time.Parse(time.RFC3339, expiresAt)
	if perr != nil || !now.Before(expTime) {
		return ErrAuthInvalid
	}

	res, err := tx.ExecContext(ctx, `
		UPDATE webauthn_challenges
		SET consumed_at = ?
		WHERE challenge_id = ? AND consumed_at = ''`,
		nowStr, id,
	)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n != 1 {
		return ErrAuthInvalid
	}
	return tx.Commit()
}

// VerifyPasskeyStepUpAssertion verifies an inline WebAuthn step_up assertion for sessionID
// (consuming the challenge atomically) without issuing an intermediate token.
func (s *HubStore) VerifyPasskeyStepUpAssertion(ctx context.Context, sessionID, challengeID string, assertion PasskeyAssertionPayload, allowedOrigins []string) error {
	chRow, err := s.consumeAssertionChallenge(ctx, "step_up", challengeID, sessionID, assertion)
	if err != nil {
		return err
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()

	if _, _, err := s.verifyWebAuthnAssertionTx(ctx, tx, chRow, assertion, allowedOrigins); err != nil {
		return err
	}
	return tx.Commit()
}

// ---- HTTP Handlers for /v1/auth/passkey/* & /v1/auth/passkeys* ----

func (h *Handler) effectiveWebAuthnOrigins() []string {
	if len(h.webAuthnOrigins) > 0 {
		return h.webAuthnOrigins
	}
	return h.allowedOrigins
}

func (h *Handler) handlePasskeyRegisterBegin(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		WriteError(w, http.StatusMethodNotAllowed, CodeInvalidArgument, "method not allowed")
		return
	}
	p, err := h.AuthenticateRequest(r)
	if err != nil {
		writeAuthError(w, err)
		return
	}
	var req PasskeyRegisterBeginRequest
	if !decodeOptionalStrictJSON(w, r, &req, MaxJSONBodyBytes) {
		return
	}
	meta, err := h.store.GetMeta(r.Context())
	if errors.Is(err, ErrVaultNotInit) {
		WriteError(w, http.StatusServiceUnavailable, CodeInternal, "vault is not initialized")
		return
	}
	if err != nil {
		writeMappedError(w, err)
		return
	}

	origin, rpID := h.resolveWebAuthnOriginAndRPID(r)
	chRow, err := h.store.CreateWebAuthnChallenge(r.Context(), "register", rpID, origin, p.DeviceID, p.SessionID, ClientIP(r))
	if err != nil {
		writeMappedError(w, err)
		return
	}
	exclude, err := h.store.listActiveCredentialDescriptors(r.Context(), rpID)
	if err != nil {
		writeMappedError(w, err)
		return
	}

	WriteJSON(w, http.StatusOK, PasskeyRegisterBeginResponse{
		ChallengeID: chRow.ChallengeID,
		ExpiresAt:   chRow.ExpiresAt,
		PublicKey: PublicKeyCredentialCreationOptionsJSON{
			RP: PublicKeyCredentialRPEntity{
				ID:   rpID,
				Name: meta.HubName,
			},
			User: PublicKeyCredentialUserEntity{
				ID:          base64.RawURLEncoding.EncodeToString([]byte(meta.HubID)),
				Name:        "owner",
				DisplayName: meta.HubName,
			},
			Challenge: chRow.Challenge,
			PubKeyCredParams: []PublicKeyCredentialParameter{
				{Type: "public-key", Alg: coseAlgES256},
				{Type: "public-key", Alg: coseAlgEdDSA},
				{Type: "public-key", Alg: coseAlgRS256},
			},
			Timeout:            int(WebAuthnChallengeTTL.Milliseconds()),
			ExcludeCredentials: exclude,
			AuthenticatorSelection: &AuthenticatorSelectionCriteria{
				ResidentKey:      "preferred",
				UserVerification: "required",
			},
			Attestation: "none",
		},
	})
}

func (h *Handler) handlePasskeyRegisterFinish(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		WriteError(w, http.StatusMethodNotAllowed, CodeInvalidArgument, "method not allowed")
		return
	}
	p, err := h.AuthenticateRequest(r)
	if err != nil {
		writeAuthError(w, err)
		return
	}
	var req PasskeyRegisterFinishRequest
	if !decodeStrictJSON(w, r, &req, MaxJSONBodyBytes) {
		return
	}
	rec, err := h.store.RegisterPasskey(r.Context(), p.SessionID, p.DeviceID, req, h.effectiveWebAuthnOrigins())
	if err != nil {
		writeMappedError(w, err)
		return
	}
	h.recordAndEmitSecurityEvent(r.Context(), "passkey_registered", "info", PrincipalDeviceSession, p.DeviceID, p.ActorLabel, ClientIP(r), map[string]any{
		"credential_id": rec.CredentialID,
		"label":         rec.Label,
	})
	WriteJSON(w, http.StatusOK, rec)
}

func (h *Handler) handlePasskeyLoginBegin(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		WriteError(w, http.StatusMethodNotAllowed, CodeInvalidArgument, "method not allowed")
		return
	}
	ip := ClientIP(r)
	if ok, retryAfter := h.requestLimiter.Allow("passkey_login:" + ip); !ok {
		w.Header().Set("Retry-After", RetryAfterSeconds(retryAfter))
		WriteError(w, http.StatusTooManyRequests, CodeRateLimited, "too many passkey login requests; please retry later")
		return
	}
	var req PasskeyLoginBeginRequest
	if !decodeOptionalStrictJSON(w, r, &req, MaxJSONBodyBytes) {
		return
	}
	if _, err := h.store.GetMeta(r.Context()); errors.Is(err, ErrVaultNotInit) {
		WriteError(w, http.StatusServiceUnavailable, CodeInternal, "vault is not initialized")
		return
	} else if err != nil {
		writeMappedError(w, err)
		return
	}

	origin, rpID := h.resolveWebAuthnOriginAndRPID(r)
	chRow, err := h.store.CreateWebAuthnChallenge(r.Context(), "login", rpID, origin, "", "", ip)
	if err != nil {
		writeMappedError(w, err)
		return
	}
	allow, err := h.store.listActiveCredentialDescriptors(r.Context(), rpID)
	if err != nil {
		writeMappedError(w, err)
		return
	}

	WriteJSON(w, http.StatusOK, PasskeyLoginBeginResponse{
		ChallengeID: chRow.ChallengeID,
		ExpiresAt:   chRow.ExpiresAt,
		PublicKey: PublicKeyCredentialRequestOptionsJSON{
			Challenge:        chRow.Challenge,
			Timeout:          int(WebAuthnChallengeTTL.Milliseconds()),
			RPID:             rpID,
			AllowCredentials: allow,
			UserVerification: "required",
		},
	})
}

func (h *Handler) handlePasskeyLoginFinish(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		WriteError(w, http.StatusMethodNotAllowed, CodeInvalidArgument, "method not allowed")
		return
	}
	ip := ClientIP(r)
	if locked, retryAfter := h.limiter.checkLocked(ip); locked {
		w.Header().Set("Retry-After", RetryAfterSeconds(retryAfter))
		WriteError(w, http.StatusTooManyRequests, CodeAuthLocked, "too many authentication failures; please retry later")
		return
	}
	var req PasskeyLoginFinishRequest
	if !decodeStrictJSON(w, r, &req, MaxJSONBodyBytes) {
		return
	}
	meta, err := h.store.GetMeta(r.Context())
	if errors.Is(err, ErrVaultNotInit) {
		WriteError(w, http.StatusServiceUnavailable, CodeInternal, "vault is not initialized")
		return
	}
	if err != nil {
		writeMappedError(w, err)
		return
	}
	if req.SetCookie && !meta.WebEnabled {
		WriteError(w, http.StatusForbidden, CodeWebDisabled, "web session mode is disabled on this hub")
		return
	}

	chRow, err := h.store.consumeAssertionChallenge(r.Context(), "login", req.ChallengeID, "", req.Credential)
	if err != nil {
		h.limiter.recordFailure(ip)
		writeMappedError(w, err)
		return
	}

	tx, err := h.store.db.BeginTx(r.Context(), nil)
	if err != nil {
		writeMappedError(w, err)
		return
	}
	defer tx.Rollback()

	cred, cloneSuspected, err := h.store.verifyWebAuthnAssertionTx(r.Context(), tx, chRow, req.Credential, h.effectiveWebAuthnOrigins())
	if err != nil {
		_ = tx.Rollback()
		h.limiter.recordFailure(ip)
		if cloneSuspected {
			h.recordAndEmitSecurityEvent(r.Context(), "passkey_clone_suspected", "critical", PrincipalDeviceSession, cred.DeviceID, cred.Label, ip, map[string]any{
				"credential_id": cred.CredentialID,
				"stored_count":  cred.SignCount,
			})
		}
		writeMappedError(w, err)
		return
	}

	devName := strings.TrimSpace(req.DeviceName)
	if devName == "" {
		devName = cred.Label
	}
	platform := strings.TrimSpace(req.Platform)
	if platform == "" {
		platform = "web"
	}
	pairResp, isNewDevice, err := registerDeviceAndSessionTx(r.Context(), tx, h.store, RegisterSessionOptions{
		DeviceName:     devName,
		Platform:       platform,
		ClientDeviceID: req.ClientDeviceID,
		ClientIP:       ip,
		UserAgent:      r.UserAgent(),
		AuthMethod:     "passkey",
	})
	if err != nil {
		writeMappedError(w, err)
		return
	}
	if err := tx.Commit(); err != nil {
		writeMappedError(w, err)
		return
	}

	h.limiter.recordSuccess(ip)
	if isNewDevice {
		h.recordAndEmitSecurityEvent(r.Context(), "device_paired", "info", PrincipalDeviceSession, pairResp.DeviceID, devName, ip, map[string]any{
			"auth_method":   "passkey",
			"credential_id": cred.CredentialID,
			"platform":      platform,
			"session_id":    pairResp.SessionID,
		})
	}
	if req.SetCookie && meta.WebEnabled {
		setSessionCookies(w, r, pairResp.AccessToken, pairResp.RefreshToken, h.store.accessTTL, h.store.refreshTTL)
	}
	WriteJSON(w, http.StatusOK, PairResponseV3{
		PairResponse: pairResp,
		AuthMethod:   "passkey",
		NetworkZone:  ClassifyNetworkZone(ip),
		PasskeyUsed:  true,
	})
}

func (h *Handler) handlePasskeyStepUpBegin(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		WriteError(w, http.StatusMethodNotAllowed, CodeInvalidArgument, "method not allowed")
		return
	}
	p, err := h.AuthenticateRequest(r)
	if err != nil {
		writeAuthError(w, err)
		return
	}
	var unused map[string]any
	if !decodeOptionalStrictJSON(w, r, &unused, MaxJSONBodyBytes) {
		return
	}

	origin, rpID := h.resolveWebAuthnOriginAndRPID(r)
	chRow, err := h.store.CreateWebAuthnChallenge(r.Context(), "step_up", rpID, origin, p.DeviceID, p.SessionID, ClientIP(r))
	if err != nil {
		writeMappedError(w, err)
		return
	}
	allow, err := h.store.listActiveCredentialDescriptors(r.Context(), rpID)
	if err != nil {
		writeMappedError(w, err)
		return
	}

	WriteJSON(w, http.StatusOK, PasskeyLoginBeginResponse{
		ChallengeID: chRow.ChallengeID,
		ExpiresAt:   chRow.ExpiresAt,
		PublicKey: PublicKeyCredentialRequestOptionsJSON{
			Challenge:        chRow.Challenge,
			Timeout:          int(WebAuthnChallengeTTL.Milliseconds()),
			RPID:             rpID,
			AllowCredentials: allow,
			UserVerification: "required",
		},
	})
}

func (h *Handler) handlePasskeyStepUpFinish(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		WriteError(w, http.StatusMethodNotAllowed, CodeInvalidArgument, "method not allowed")
		return
	}
	p, err := h.AuthenticateRequest(r)
	if err != nil {
		writeAuthError(w, err)
		return
	}
	var req PasskeyStepUpFinishRequest
	if !decodeStrictJSON(w, r, &req, MaxJSONBodyBytes) {
		return
	}
	resp, cloneSuspected, err := h.store.IssueStepUpToken(r.Context(), p.SessionID, p.DeviceID, req, h.effectiveWebAuthnOrigins())
	if err != nil {
		if cloneSuspected {
			h.recordAndEmitSecurityEvent(r.Context(), "passkey_clone_suspected", "critical", PrincipalDeviceSession, p.DeviceID, p.ActorLabel, ClientIP(r), map[string]any{
				"context": "step_up",
			})
		}
		writeMappedError(w, err)
		return
	}
	WriteJSON(w, http.StatusOK, resp)
}

func (h *Handler) handleListPasskeys(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		WriteError(w, http.StatusMethodNotAllowed, CodeInvalidArgument, "method not allowed")
		return
	}
	if _, err := h.AuthenticateRequest(r); err != nil {
		writeAuthError(w, err)
		return
	}
	list, err := h.store.ListPasskeys(r.Context())
	if err != nil {
		writeMappedError(w, err)
		return
	}
	WriteJSON(w, http.StatusOK, ListPasskeysResponse{Passkeys: list})
}

func (h *Handler) handleDeletePasskey(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodDelete {
		WriteError(w, http.StatusMethodNotAllowed, CodeInvalidArgument, "method not allowed")
		return
	}
	p, err := h.AuthenticateRequest(r)
	if err != nil {
		writeAuthError(w, err)
		return
	}
	if strings.Contains(r.URL.EscapedPath(), "..") || strings.Contains(strings.ToLower(r.URL.EscapedPath()), "%2f") {
		WriteError(w, http.StatusBadRequest, CodeInvalidArgument, "invalid credential_id")
		return
	}
	credID := strings.TrimPrefix(r.URL.Path, "/v1/auth/passkeys/")
	if !isSafePathSegment(credID) {
		WriteError(w, http.StatusBadRequest, CodeInvalidArgument, "invalid credential_id")
		return
	}
	if err := h.store.DeletePasskey(r.Context(), credID); err != nil {
		writeMappedError(w, err)
		return
	}
	h.recordAndEmitSecurityEvent(r.Context(), "passkey_revoked", "info", PrincipalDeviceSession, p.DeviceID, p.ActorLabel, ClientIP(r), map[string]any{
		"credential_id": credID,
	})
	WriteJSON(w, http.StatusOK, DeletePasskeyResponse{
		OK:           true,
		CredentialID: credID,
	})
}
