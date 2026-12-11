package synchub

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/url"
	"regexp"
	"strings"
)

const (
	PairingScheme = "yunshu-sync"
	PairingHost   = "v2"
)

var certFPPattern = regexp.MustCompile(`^sha256:[0-9a-f]{64}$`)

// ValidatePairingPayload enforces CONTRACT.md §1.2 validation rules and zero-secret guarantees.
func ValidatePairingPayload(p PairingPayload) error {
	if p.V != 2 {
		return fmt.Errorf("%w: pairing version must be 2", ErrUnsupportedVersion)
	}
	if strings.TrimSpace(p.HubID) == "" {
		return fmt.Errorf("%w: hub_id is required", ErrInvalidArgument)
	}
	if len(p.URLs) == 0 {
		return fmt.Errorf("%w: at least one hub url is required", ErrInvalidArgument)
	}
	for _, rawURL := range p.URLs {
		trimmed := strings.TrimSpace(rawURL)
		if trimmed == "" || trimmed != rawURL {
			return fmt.Errorf("%w: url must not be empty or have surrounding whitespace", ErrInvalidArgument)
		}
		if strings.ContainsAny(trimmed, "?#") {
			return fmt.Errorf("%w: pairing url must not contain query strings or fragments", ErrInvalidArgument)
		}
		u, err := url.Parse(trimmed)
		if err != nil {
			return fmt.Errorf("%w: invalid pairing url %q: %v", ErrInvalidArgument, rawURL, err)
		}
		if u.Scheme != "http" && u.Scheme != "https" {
			return fmt.Errorf("%w: pairing url scheme must be http or https", ErrInvalidArgument)
		}
		if u.User != nil {
			return fmt.Errorf("%w: pairing url must not contain userinfo", ErrInvalidArgument)
		}
		if strings.TrimSpace(u.Hostname()) == "" {
			return fmt.Errorf("%w: pairing url missing hostname", ErrInvalidArgument)
		}
		if u.RawQuery != "" || u.ForceQuery || u.Fragment != "" {
			return fmt.Errorf("%w: pairing url must not contain query or fragment", ErrInvalidArgument)
		}
	}
	if p.CertFP != "" && !certFPPattern.MatchString(p.CertFP) {
		return fmt.Errorf("%w: cert_fp must match sha256:<64-lowercase-hex>", ErrInvalidArgument)
	}
	return nil
}

// EncodePairingURI encodes public PairingPayload as yunshu-sync://v2?data=<base64url>.
func EncodePairingURI(p PairingPayload) (string, error) {
	if p.V == 0 {
		p.V = 2
	}
	if err := ValidatePairingPayload(p); err != nil {
		return "", err
	}
	rawJSON, err := json.Marshal(p)
	if err != nil {
		return "", err
	}
	encoded := base64.RawURLEncoding.EncodeToString(rawJSON)
	return fmt.Sprintf("%s://%s?data=%s", PairingScheme, PairingHost, encoded), nil
}

// DecodePairingURI strictly parses and validates a yunshu-sync://v2?data=... URI.
func DecodePairingURI(raw string) (PairingPayload, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return PairingPayload{}, fmt.Errorf("%w: empty pairing URI", ErrInvalidArgument)
	}
	u, err := url.Parse(trimmed)
	if err != nil {
		return PairingPayload{}, fmt.Errorf("%w: malformed pairing URI: %v", ErrInvalidArgument, err)
	}
	if u.Scheme != PairingScheme || u.Host != PairingHost {
		return PairingPayload{}, fmt.Errorf("%w: invalid pairing URI scheme/version", ErrUnsupportedVersion)
	}
	if u.User != nil || u.Fragment != "" || (u.Path != "" && u.Path != "/") {
		return PairingPayload{}, fmt.Errorf("%w: pairing URI contains forbidden userinfo, path, or fragment", ErrInvalidArgument)
	}
	q := u.Query()
	if len(q) != 1 || q.Get("data") == "" || len(q["data"]) != 1 {
		return PairingPayload{}, fmt.Errorf("%w: pairing URI must contain only the data parameter", ErrInvalidArgument)
	}
	rawJSON, err := base64.RawURLEncoding.DecodeString(q.Get("data"))
	if err != nil {
		return PairingPayload{}, fmt.Errorf("%w: invalid base64url payload", ErrInvalidArgument)
	}
	var payload PairingPayload
	dec := json.NewDecoder(bytes.NewReader(rawJSON))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&payload); err != nil {
		return PairingPayload{}, fmt.Errorf("%w: invalid pairing JSON payload: %v", ErrInvalidArgument, err)
	}
	if dec.More() {
		return PairingPayload{}, fmt.Errorf("%w: trailing data in pairing payload", ErrInvalidArgument)
	}
	if err := ValidatePairingPayload(payload); err != nil {
		return PairingPayload{}, err
	}
	return payload, nil
}
