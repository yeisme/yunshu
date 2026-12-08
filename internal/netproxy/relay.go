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

	if u.RawQuery != "" || u.ForceQuery || u.Fragment != "" {
		return "", nil, errors.New("relay URL must not include query parameters or fragments")
	}

	lowerRawPath := strings.ToLower(u.RawPath)
	if strings.Contains(u.Path, "..") || strings.Contains(u.RawPath, "..") ||
		strings.Contains(u.Path, "//") || strings.Contains(u.RawPath, "//") ||
		strings.Contains(u.Path, "\\") || strings.Contains(u.RawPath, "\\") ||
		strings.Contains(lowerRawPath, "%2f") || strings.Contains(lowerRawPath, "%5c") || strings.Contains(lowerRawPath, "%2e") {
		return "", nil, errors.New("relay URL path contains disallowed sequence")
	}
	if !isAllowedRelayRoute(method, u.Path, u.RawPath) {
		return "", nil, fmt.Errorf("relay URL path %q is outside the allowlist", u.Path)
	}

	if len(req.Body) > MaxRelayRequestBodyBytes {
		return "", nil, fmt.Errorf("relay request body exceeds %d bytes", MaxRelayRequestBodyBytes)
	}

	return method, u, nil
}

func isAllowedRelayRoute(method, path, rawPath string) bool {
	if path == "/v1/sync/state" || strings.HasPrefix(path, "/v1/auth/") {
		return true
	}
	if method == http.MethodGet && path == "/v1/devices" {
		return true
	}
	if method == http.MethodPost && isValidDeviceRevokePath(path, rawPath) {
		return true
	}
	return false
}

func isValidDeviceRevokePath(path, rawPath string) bool {
	rest, ok := strings.CutPrefix(path, "/v1/devices/")
	if !ok {
		return false
	}
	id, ok := strings.CutSuffix(rest, "/revoke")
	if !ok || id == "" {
		return false
	}
	if id == "." || id == ".." || strings.Contains(id, "..") ||
		strings.ContainsAny(id, "/\\ \t\r\n") {
		return false
	}
	if rawPath != "" {
		rawRest, ok := strings.CutPrefix(rawPath, "/v1/devices/")
		if !ok {
			return false
		}
		rawID, ok := strings.CutSuffix(rawRest, "/revoke")
		if !ok || rawID == "" || strings.ContainsAny(rawID, "/\\ \t\r\n") {
			return false
		}
		lower := strings.ToLower(rawID)
		if strings.Contains(lower, "%2f") || strings.Contains(lower, "%5c") || strings.Contains(lower, "%2e") {
			return false
		}
	}
	return true
}
