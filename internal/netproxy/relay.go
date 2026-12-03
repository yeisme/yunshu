package netproxy

import (
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"
)

const (
	// MaxRelayRequestBodyBytes caps RelayRequest.Body at 64 KiB.
	MaxRelayRequestBodyBytes = 64 << 10
	// MaxRelayResponseBodyBytes caps RelayResponse.Body at 512 KiB.
	MaxRelayResponseBodyBytes = 512 << 10
	// DefaultRelayTimeout caps relay execution time.
	DefaultRelayTimeout = 15 * time.Second
)

// ValidateRelayRequest enforces the strict allowlist for WebView-initiated auth/sync-state relays.
func ValidateRelayRequest(req RelayRequest) (string, *url.URL, error) {
	method := strings.ToUpper(strings.TrimSpace(req.Method))
	if method != http.MethodGet && method != http.MethodPost {
		return "", nil, fmt.Errorf("relay method %q is not allowed", req.Method)
	}

	rawURL := strings.TrimSpace(req.URL)
	if rawURL == "" {
		return "", nil, errors.New("relay URL is required")
	}
	u, err := url.Parse(rawURL)
	if err != nil {
		return "", nil, fmt.Errorf("invalid relay URL: %w", err)
	}
	scheme := strings.ToLower(u.Scheme)
	if scheme != "http" && scheme != "https" {
		return "", nil, fmt.Errorf("relay URL scheme %q is not allowed", u.Scheme)
	}
	if u.Hostname() == "" {
		return "", nil, errors.New("relay URL must include a hostname")
	}
	if u.User != nil {
		return "", nil, errors.New("relay URL must not embed credentials")
	}

	if strings.Contains(u.Path, "..") || strings.Contains(u.RawPath, "..") ||
		strings.Contains(u.Path, "//") || strings.Contains(u.RawPath, "//") ||
		strings.Contains(u.Path, "\\") || strings.Contains(u.RawPath, "\\") {
		return "", nil, errors.New("relay URL path contains disallowed sequence")
	}
	if u.Path != "/v1/sync/state" && !strings.HasPrefix(u.Path, "/v1/auth/") {
		return "", nil, fmt.Errorf("relay URL path %q is outside the allowlist", u.Path)
	}

	if len(req.Body) > MaxRelayRequestBodyBytes {
		return "", nil, fmt.Errorf("relay request body exceeds %d bytes", MaxRelayRequestBodyBytes)
	}

	return method, u, nil
}
