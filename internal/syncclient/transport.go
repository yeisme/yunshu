package syncclient

import (
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"

	"yunshu/internal/netproxy"
)

const (
	pairingURIPrefix   = "yunshu-sync://v2?"
	defaultHTTPTimeout = 20 * time.Second
	defaultProbeWindow = 5 * time.Second
	maxJSONRespBytes   = 32 << 20
)

var certFPPattern = regexp.MustCompile(`^sha256:[0-9a-f]{64}$`)

// ValidateCertFingerprint validates optional SHA-256 fingerprint format ("sha256:<64 lowercase hex>").
// Returns nil digest when raw is empty.
func ValidateCertFingerprint(raw string) ([]byte, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return nil, nil
	}
	if !certFPPattern.MatchString(trimmed) {
		return nil, fmt.Errorf("%w: cert_fp must match sha256:<64 lowercase hex>", ErrInvalidPairingURI)
	}
	digest, err := hex.DecodeString(strings.TrimPrefix(trimmed, "sha256:"))
	if err != nil || len(digest) != sha256.Size {
		return nil, fmt.Errorf("%w: invalid sha256 hex digest", ErrInvalidPairingURI)
	}
	return digest, nil
}

// CertFingerprintFromDER computes the canonical "sha256:<64 lower hex>" leaf certificate fingerprint.
func CertFingerprintFromDER(der []byte) string {
	sum := sha256.Sum256(der)
	return "sha256:" + hex.EncodeToString(sum[:])
}

// ValidateHubURL validates and normalizes a sync hub base URL per CONTRACT.md §1.2.
func ValidateHubURL(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", fmt.Errorf("%w: hub URL is required", ErrInvalidPairingURI)
	}
	u, err := url.Parse(trimmed)
	if err != nil {
		return "", fmt.Errorf("%w: invalid hub URL %q: %v", ErrInvalidPairingURI, trimmed, err)
	}
	if u.Scheme != "http" && u.Scheme != "https" {
		return "", fmt.Errorf("%w: hub URL scheme must be http or https", ErrInvalidPairingURI)
	}
	if u.Hostname() == "" {
		return "", fmt.Errorf("%w: hub URL hostname is required", ErrInvalidPairingURI)
	}
	if u.User != nil {
		return "", fmt.Errorf("%w: hub URL must not contain userinfo", ErrInvalidPairingURI)
	}
	if u.RawQuery != "" || u.Fragment != "" {
		return "", fmt.Errorf("%w: hub URL must not contain query or fragment", ErrInvalidPairingURI)
	}
	cleanPath := strings.TrimRight(u.Path, "/")
	return u.Scheme + "://" + u.Host + cleanPath, nil
}

// ParsePairingURI decodes and strictly validates a yunshu-sync://v2?data=<base64url> pairing URI.
func ParsePairingURI(raw string) (PairingPayload, error) {
	trimmed := strings.TrimSpace(raw)
	if !strings.HasPrefix(trimmed, pairingURIPrefix) {
		return PairingPayload{}, fmt.Errorf("%w: URI must start with %s", ErrInvalidPairingURI, pairingURIPrefix)
	}
	query, err := url.ParseQuery(strings.TrimPrefix(trimmed, pairingURIPrefix))
	if err != nil {
		return PairingPayload{}, fmt.Errorf("%w: invalid query: %v", ErrInvalidPairingURI, err)
	}
	dataParam := strings.TrimSpace(query.Get("data"))
	if dataParam == "" {
		return PairingPayload{}, fmt.Errorf("%w: missing data parameter", ErrInvalidPairingURI)
	}
	rawJSON, err := base64.RawURLEncoding.DecodeString(dataParam)
	if err != nil {
		return PairingPayload{}, fmt.Errorf("%w: invalid base64url payload: %v", ErrInvalidPairingURI, err)
	}
	var payload PairingPayload
	dec := json.NewDecoder(bytes.NewReader(rawJSON))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&payload); err != nil {
		return PairingPayload{}, fmt.Errorf("%w: invalid pairing JSON: %v", ErrInvalidPairingURI, err)
	}
	if payload.V != 2 {
		return PairingPayload{}, fmt.Errorf("%w: unsupported pairing version %d (want 2)", ErrInvalidPairingURI, payload.V)
	}
	payload.HubID = strings.TrimSpace(payload.HubID)
	if payload.HubID == "" {
		return PairingPayload{}, fmt.Errorf("%w: hub_id is required", ErrInvalidPairingURI)
	}
	payload.HubName = strings.TrimSpace(payload.HubName)
	if len(payload.URLs) == 0 {
		return PairingPayload{}, fmt.Errorf("%w: at least one hub URL is required", ErrInvalidPairingURI)
	}
	normalized := make([]string, 0, len(payload.URLs))
	seen := make(map[string]struct{}, len(payload.URLs))
	for _, candidate := range payload.URLs {
		norm, err := ValidateHubURL(candidate)
		if err != nil {
			return PairingPayload{}, err
		}
		if _, dup := seen[norm]; dup {
			continue
		}
		seen[norm] = struct{}{}
		normalized = append(normalized, norm)
	}
	payload.URLs = normalized
	payload.CertFP = strings.TrimSpace(payload.CertFP)
	if payload.CertFP != "" {
		if _, err := ValidateCertFingerprint(payload.CertFP); err != nil {
			return PairingPayload{}, err
		}
	}
	return payload, nil
}

// EncodePairingURI validates and encodes a PairingPayload into yunshu-sync://v2?data=<base64url>.
func EncodePairingURI(p PairingPayload) (string, error) {
	if p.V == 0 {
		p.V = 2
	}
	if p.V != 2 {
		return "", fmt.Errorf("%w: version must be 2", ErrInvalidPairingURI)
	}
	if strings.TrimSpace(p.HubID) == "" {
		return "", fmt.Errorf("%w: hub_id is required", ErrInvalidPairingURI)
	}
	if len(p.URLs) == 0 {
		return "", fmt.Errorf("%w: urls is required", ErrInvalidPairingURI)
	}
	cleanURLs := make([]string, 0, len(p.URLs))
	for _, u := range p.URLs {
		norm, err := ValidateHubURL(u)
		if err != nil {
			return "", err
		}
		cleanURLs = append(cleanURLs, norm)
	}
	p.URLs = cleanURLs
	if strings.TrimSpace(p.CertFP) != "" {
		if _, err := ValidateCertFingerprint(p.CertFP); err != nil {
			return "", err
		}
	}
	raw, err := json.Marshal(p)
	if err != nil {
		return "", err
	}
	return pairingURIPrefix + "data=" + base64.RawURLEncoding.EncodeToString(raw), nil
}

// NewHTTPClient creates an *http.Client integrated with netproxy (bypassing LAN & Tailscale 100.64.0.0/10)
// and enforcing strict SHA-256 TLS leaf certificate pinning whenever certFP is non-empty.
func NewHTTPClient(proxyCfg netproxy.ProxyConfig, certFP string, timeout time.Duration) (*http.Client, error) {
	// Ensure private LAN + Tailscale CGNAT (100.64.0.0/10) are bypassed unless explicitly disabled.
	cfg := proxyCfg
	if !cfg.Enabled {
		cfg.BypassPrivateLAN = true
	}
	tr, err := netproxy.NewHTTPTransport(cfg, netproxy.TransportOptions{IsLANHub: false})
	if err != nil {
		return nil, fmt.Errorf("syncclient: build proxy transport: %w", err)
	}
	expectedDigest, err := ValidateCertFingerprint(certFP)
	if err != nil {
		return nil, err
	}
	tlsCfg := &tls.Config{
		MinVersion: tls.VersionTLS12,
	}
	if len(expectedDigest) == sha256.Size {
		// Pinning mode for self-signed LAN / Tailscale hub certificates:
		// standard CA chain check is replaced ONLY by exact constant-time SHA-256 leaf cert pinning.
		tlsCfg.InsecureSkipVerify = true
		tlsCfg.VerifyPeerCertificate = func(rawCerts [][]byte, _ [][]*x509.Certificate) error {
			if len(rawCerts) == 0 {
				return fmt.Errorf("%w: peer presented no TLS certificate", ErrCertFingerprintMismatch)
			}
			actual := sha256.Sum256(rawCerts[0])
			if subtle.ConstantTimeCompare(actual[:], expectedDigest) != 1 {
				return fmt.Errorf("%w: got sha256:%s, want %s",
					ErrCertFingerprintMismatch,
					hex.EncodeToString(actual[:]),
					certFP,
				)
			}
			return nil
		}
	}
	tr.TLSClientConfig = tlsCfg
	return &http.Client{
		Transport: tr,
		Timeout:   timeout,
	}, nil
}

// ProbeHub checks GET /v1/healthz against a single hub URL with optional TLS fingerprint pinning.
func ProbeHub(ctx context.Context, rawURL, certFP string, proxyCfg netproxy.ProxyConfig, clock func() time.Time) (ProbeResult, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	normURL, err := ValidateHubURL(rawURL)
	if err != nil {
		return ProbeResult{URL: rawURL, Reachable: false, Error: err.Error()}, err
	}
	httpClient, err := NewHTTPClient(proxyCfg, certFP, defaultProbeWindow)
	if err != nil {
		return ProbeResult{URL: normURL, Reachable: false, Error: err.Error()}, err
	}
	var start time.Time
	if clock != nil {
		start = clock()
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, normURL+"/v1/healthz", nil)
	if err != nil {
		return ProbeResult{URL: normURL, Reachable: false, Error: err.Error()}, err
	}
	req.Header.Set("Accept", "application/json")
	resp, err := httpClient.Do(req)
	if err != nil {
		return ProbeResult{URL: normURL, Reachable: false, Error: err.Error()}, err
	}
	defer resp.Body.Close()

	var latencyMS int64
	if clock != nil && !start.IsZero() {
		latencyMS = max(0, clock().Sub(start).Milliseconds())
	}
	body, err := readBoundedBody(resp.Body, maxJSONRespBytes)
	if err != nil {
		return ProbeResult{URL: normURL, Reachable: false, LatencyMS: latencyMS, Error: err.Error()}, err
	}
	if resp.StatusCode != http.StatusOK {
		apiErr := decodeAPIError(resp.StatusCode, body)
		return ProbeResult{URL: normURL, Reachable: false, LatencyMS: latencyMS, Error: apiErr.Error()}, apiErr
	}
	var health HubHealth
	dec := json.NewDecoder(bytes.NewReader(body))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&health); err != nil {
		return ProbeResult{URL: normURL, Reachable: false, LatencyMS: latencyMS, Error: err.Error()}, fmt.Errorf("syncclient: invalid healthz JSON: %w", err)
	}
	if !health.OK {
		err := errors.New("syncclient: hub healthz reported ok=false")
		return ProbeResult{URL: normURL, Reachable: false, LatencyMS: latencyMS, Health: &health, Error: err.Error()}, err
	}
	return ProbeResult{
		URL:       normURL,
		Reachable: true,
		LatencyMS: latencyMS,
		Health:    &health,
	}, nil
}

// ProbeBestURL probes all candidate URLs in parallel and returns the first healthy reachable hub.
func ProbeBestURL(ctx context.Context, urls []string, certFP string, proxyCfg netproxy.ProxyConfig, clock func() time.Time) (ProbeResult, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if len(urls) == 0 {
		return ProbeResult{}, fmt.Errorf("%w: no candidate URLs provided", ErrInvalidPairingURI)
	}
	validURLs := make([]string, 0, len(urls))
	seen := make(map[string]struct{}, len(urls))
	for _, raw := range urls {
		norm, err := ValidateHubURL(raw)
		if err != nil {
			continue
		}
		if _, dup := seen[norm]; dup {
			continue
		}
		seen[norm] = struct{}{}
		validURLs = append(validURLs, norm)
	}
	if len(validURLs) == 0 {
		return ProbeResult{}, fmt.Errorf("%w: no valid candidate URLs", ErrInvalidPairingURI)
	}

	probeCtx, cancel := context.WithCancel(ctx)
	defer cancel()

	type outcome struct {
		res ProbeResult
		err error
	}
	ch := make(chan outcome, len(validURLs))
	for _, target := range validURLs {
		go func(u string) {
			r, err := ProbeHub(probeCtx, u, certFP, proxyCfg, clock)
			ch <- outcome{res: r, err: err}
		}(target)
	}

	var firstErr error
	var lastRes ProbeResult
	for i := 0; i < len(validURLs); i++ {
		out := <-ch
		if out.err == nil && out.res.Reachable {
			cancel()
			return out.res, nil
		}
		lastRes = out.res
		if firstErr == nil {
			firstErr = out.err
		}
	}
	if firstErr == nil {
		firstErr = errors.New("syncclient: all hub candidate URLs unreachable")
	}
	return lastRes, firstErr
}

func readBoundedBody(r io.Reader, maxBytes int64) ([]byte, error) {
	raw, err := io.ReadAll(io.LimitReader(r, maxBytes+1))
	if err != nil {
		return nil, err
	}
	if int64(len(raw)) > maxBytes {
		return nil, fmt.Errorf("syncclient: response exceeded %d bytes", maxBytes)
	}
	return raw, nil
}

func decodeAPIError(status int, body []byte) *APIError {
	apiErr := &APIError{StatusCode: status}
	var payload struct {
		Error string `json:"error"`
		Code  string `json:"code"`
	}
	if err := json.Unmarshal(body, &payload); err == nil && (payload.Error != "" || payload.Code != "") {
		apiErr.Code = payload.Code
		apiErr.Message = payload.Error
		return apiErr
	}
	msg := strings.TrimSpace(string(body))
	if msg == "" {
		msg = http.StatusText(status)
	}
	apiErr.Message = msg
	return apiErr
}

func doJSONRequest(
	ctx context.Context,
	httpClient *http.Client,
	method, fullURL, bearerToken string,
	reqBody any,
	compress bool,
	respDst any,
) error {
	var bodyReader io.Reader
	var rawPayload []byte
	if reqBody != nil {
		var err error
		rawPayload, err = json.Marshal(reqBody)
		if err != nil {
			return fmt.Errorf("syncclient: marshal request: %w", err)
		}
		if compress {
			var gzBuf bytes.Buffer
			gw := gzip.NewWriter(&gzBuf)
			if _, err := gw.Write(rawPayload); err != nil {
				return err
			}
			if err := gw.Close(); err != nil {
				return err
			}
			bodyReader = bytes.NewReader(gzBuf.Bytes())
		} else {
			bodyReader = bytes.NewReader(rawPayload)
		}
	}

	req, err := http.NewRequestWithContext(ctx, method, fullURL, bodyReader)
	if err != nil {
		return err
	}
	req.Header.Set("Accept", "application/json")
	if reqBody != nil {
		req.Header.Set("Content-Type", "application/json")
		if compress {
			req.Header.Set("Content-Encoding", "gzip")
		}
	}
	if bearerToken != "" {
		req.Header.Set("Authorization", "Bearer "+bearerToken)
	}

	resp, err := httpClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()

	body, err := readBoundedBody(resp.Body, maxJSONRespBytes)
	if err != nil {
		return err
	}

	// If server does not accept gzipped request bodies (415/400), transparently retry uncompressed once.
	if compress && reqBody != nil && (resp.StatusCode == http.StatusUnsupportedMediaType || resp.StatusCode == http.StatusBadRequest) {
		return doJSONRequest(ctx, httpClient, method, fullURL, bearerToken, reqBody, false, respDst)
	}

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return decodeAPIError(resp.StatusCode, body)
	}
	if respDst != nil && len(bytes.TrimSpace(body)) > 0 {
		dec := json.NewDecoder(bytes.NewReader(body))
		dec.DisallowUnknownFields()
		if err := dec.Decode(respDst); err != nil {
			return fmt.Errorf("syncclient: decode response from %s: %w", fullURL, err)
		}
	}
	return nil
}
