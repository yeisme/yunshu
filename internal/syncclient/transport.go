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
	"sort"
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

// Candidate probing budget for roaming-safe selection (design v2 §4.4.5).
const (
	// probeSingleTimeout bounds one candidate's GET /v1/healthz.
	probeSingleTimeout = 3 * time.Second
	// probeGatherWindow is how long ProbeRanked keeps collecting outcomes after
	// the first candidate succeeded, so a slower-but-better-ranked address can
	// still win the selection.
	probeGatherWindow = 800 * time.Millisecond
	// probeOverallTimeout bounds the whole ranked probe round.
	probeOverallTimeout = 6 * time.Second
)

var (
	certFPPattern = regexp.MustCompile(`^sha256:[0-9a-f]{64}$`)

	// ErrHubIDMismatch reports a candidate that answered with a different hub_id
	// than the paired hub. Such a candidate is never selected nor switched to.
	ErrHubIDMismatch = errors.New("syncclient: candidate hub_id does not match the paired hub")
)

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
	return probeHubWithClient(ctx, httpClient, normURL, clock)
}

// probeHubWithClient runs the single-candidate healthz probe on an already built
// HTTP client, so callers that need a custom timeout or transport (ProbeRanked)
// keep TLS pinning and error mapping identical to ProbeHub.
func probeHubWithClient(ctx context.Context, httpClient *http.Client, normURL string, clock func() time.Time) (ProbeResult, error) {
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

// ProbeOptions tunes ProbeRanked. The zero value applies the §4.4.5 budget.
type ProbeOptions struct {
	// ExpectHubID, when non-empty, discards every candidate whose healthz reports
	// a different hub_id (those outcomes carry ErrHubIDMismatch).
	ExpectHubID string
	// SingleTimeout, GatherWindow and OverallTimeout override the defaults when > 0.
	// A negative GatherWindow disables the post-success collection window, which is
	// what the legacy ProbeBestURL wrapper needs.
	SingleTimeout  time.Duration
	GatherWindow   time.Duration
	OverallTimeout time.Duration
}

// ProbeOutcome is one candidate probe result with the metadata used to rank it.
type ProbeOutcome struct {
	Result ProbeResult
	// Rank is netclass.RoamingRank(ClassifyHost(host)) — lower is better.
	Rank int
	// InputIndex is the candidate's position in the caller's URL slice.
	InputIndex int
	// Err is the probe failure, or nil when the candidate answered healthz ok.
	Err error
}

// Reachable reports whether the candidate answered a healthy /v1/healthz.
func (o ProbeOutcome) Reachable() bool {
	return o.Err == nil && o.Result.Reachable
}

// ProbeRanked probes all candidates concurrently and returns every outcome,
// sorted best-first by roaming rank, then latency, then input order. Reachable
// candidates always precede failing ones.
//
// Selection never prefers a merely faster address over a better roaming rank:
// a Tailscale or public address beats a LAN address even when it answers
// slightly later, because the LAN address is unreachable once the device leaves
// home (design v2 §4.4.5).
func ProbeRanked(ctx context.Context, urls []string, certFP string, proxyCfg netproxy.ProxyConfig, clock func() time.Time, opts ProbeOptions) []ProbeOutcome {
	if ctx == nil {
		ctx = context.Background()
	}
	targets, err := normalizeCandidateURLs(urls)
	if err != nil {
		return nil
	}
	single := opts.SingleTimeout
	if single <= 0 {
		single = probeSingleTimeout
	}
	gather := opts.GatherWindow
	if gather == 0 {
		gather = probeGatherWindow
	}
	overall := opts.OverallTimeout
	if overall <= 0 {
		overall = probeOverallTimeout
	}

	overallCtx, cancel := context.WithTimeout(ctx, overall)
	defer cancel()

	ch := make(chan ProbeOutcome, len(targets))
	for idx, target := range targets {
		go func(inputIndex int, rawURL string) {
			out := ProbeOutcome{
				Result:     ProbeResult{URL: rawURL},
				Rank:       hubCandidateRank(rawURL),
				InputIndex: inputIndex,
			}
			probeCtx, probeCancel := context.WithTimeout(overallCtx, single)
			defer probeCancel()
			httpClient, cerr := NewHTTPClient(proxyCfg, certFP, single)
			if cerr != nil {
				out.Err = cerr
				ch <- out
				return
			}
			res, perr := probeHubWithClient(probeCtx, httpClient, rawURL, clock)
			out.Result = res
			switch {
			case perr != nil:
				out.Err = perr
			case !res.Reachable:
				out.Err = errors.New("syncclient: hub candidate unreachable")
			case opts.ExpectHubID != "" && (res.Health == nil || res.Health.HubID != opts.ExpectHubID):
				got := ""
				if res.Health != nil {
					got = res.Health.HubID
				}
				out.Err = fmt.Errorf("%w: got %q, want %q", ErrHubIDMismatch, got, opts.ExpectHubID)
				out.Result.Reachable = false
				out.Result.Error = out.Err.Error()
			}
			ch <- out
		}(idx, target)
	}

	outcomes := make([]ProbeOutcome, 0, len(targets))
	var gatherTimer <-chan time.Time
	remaining := len(targets)
collect:
	for remaining > 0 {
		select {
		case out := <-ch:
			outcomes = append(outcomes, out)
			remaining--
			if gatherTimer == nil && out.Reachable() {
				if gather < 0 {
					// The legacy first-success wrapper does not wait for stragglers.
					break collect
				}
				gatherTimer = time.After(gather)
			}
		case <-gatherTimer:
			break collect
		case <-overallCtx.Done():
			break collect
		}
	}

	sortProbeOutcomes(outcomes)
	return outcomes
}

// ProbeBestURL probes all candidate URLs in parallel and returns the best reachable hub.
// It is a thin compatibility wrapper over ProbeRanked that keeps the historical
// "first success wins, no gather window" behaviour for existing callers.
func ProbeBestURL(ctx context.Context, urls []string, certFP string, proxyCfg netproxy.ProxyConfig, clock func() time.Time) (ProbeResult, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if len(urls) == 0 {
		return ProbeResult{}, fmt.Errorf("%w: no candidate URLs provided", ErrInvalidPairingURI)
	}
	outcomes := ProbeRanked(ctx, urls, certFP, proxyCfg, clock, ProbeOptions{GatherWindow: -1})
	if len(outcomes) == 0 {
		return ProbeResult{}, fmt.Errorf("%w: no valid candidate URLs", ErrInvalidPairingURI)
	}
	if best, ok := bestProbeOutcome(outcomes); ok {
		return best.Result, nil
	}
	last := outcomes[len(outcomes)-1]
	if last.Err != nil {
		return last.Result, last.Err
	}
	return last.Result, errors.New("syncclient: all hub candidate URLs unreachable")
}

// normalizeCandidateURLs validates and de-duplicates candidate hub URLs while
// preserving the caller's order.
func normalizeCandidateURLs(urls []string) ([]string, error) {
	out := make([]string, 0, len(urls))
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
		out = append(out, norm)
	}
	if len(out) == 0 {
		return nil, fmt.Errorf("%w: no valid candidate URLs", ErrInvalidPairingURI)
	}
	return out, nil
}

// bestProbeOutcome returns the best reachable outcome of an already sorted slice.
func bestProbeOutcome(outcomes []ProbeOutcome) (ProbeOutcome, bool) {
	for _, out := range outcomes {
		if out.Reachable() {
			return out, true
		}
	}
	return ProbeOutcome{}, false
}

// sortProbeOutcomes orders outcomes best-first: reachable first, then roaming
// rank, then latency, then the caller's input order.
func sortProbeOutcomes(outcomes []ProbeOutcome) {
	sort.SliceStable(outcomes, func(i, j int) bool {
		a, b := outcomes[i], outcomes[j]
		if a.Reachable() != b.Reachable() {
			return a.Reachable()
		}
		if a.Rank != b.Rank {
			return a.Rank < b.Rank
		}
		if a.Result.LatencyMS != b.Result.LatencyMS {
			return a.Result.LatencyMS < b.Result.LatencyMS
		}
		return a.InputIndex < b.InputIndex
	})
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
