package synchub

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// PairingPayload is public discovery metadata. Never include passphrases,
// private keys, or E2E decryption secrets in a pairing URI.
type PairingPayload struct {
	Version     int    `json:"v"`
	HubURL      string `json:"hub_url"`
	HubName     string `json:"hub_name,omitempty"`
	Fingerprint string `json:"fingerprint,omitempty"`
	IssuedAt    string `json:"issued_at,omitempty"`
}

type PairingInfo struct {
	Running bool           `json:"running"`
	URI     string         `json:"uri"`
	Payload PairingPayload `json:"payload"`
}

type HubHealthProbe struct {
	Reachable bool   `json:"reachable"`
	HubURL    string `json:"hub_url"`
	Version   string `json:"version,omitempty"`
	LatencyMS int64  `json:"latency_ms"`
	Error     string `json:"error,omitempty"`
}

func parseHubURL(raw string) (*url.URL, error) {
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Hostname() == "" {
		return nil, errors.New("hub URL must be an HTTP or HTTPS URL with a hostname")
	}
	return u, nil
}

func (p PairingPayload) validate() error {
	if p.Version != 1 {
		return fmt.Errorf("unsupported pairing payload version %d", p.Version)
	}
	u, err := parseHubURL(p.HubURL)
	if err != nil {
		return err
	}
	// These components can carry credentials or decryption keys and would be
	// visible to anyone who scans the pairing code.
	if u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return errors.New("pairing hub URL must omit user information, query parameters, and fragments")
	}
	return nil
}

// EncodePairingURI encodes public hub metadata as an unpadded base64url URI.
func EncodePairingURI(p PairingPayload) (string, error) {
	if p.Version == 0 {
		p.Version = 1
	}
	if err := p.validate(); err != nil {
		return "", err
	}
	b, err := json.Marshal(p)
	if err != nil {
		return "", err
	}
	return "yunshu-sync://v1?data=" + base64.RawURLEncoding.EncodeToString(b), nil
}

// DecodePairingURI parses and validates a v1 hub pairing URI.
func DecodePairingURI(raw string) (PairingPayload, error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Scheme != "yunshu-sync" || u.Host != "v1" {
		return PairingPayload{}, errors.New("expected a yunshu-sync://v1 pairing URI")
	}
	data := u.Query().Get("data")
	if data == "" {
		return PairingPayload{}, errors.New("missing pairing data")
	}
	b, err := base64.RawURLEncoding.DecodeString(data)
	if err != nil {
		return PairingPayload{}, fmt.Errorf("invalid base64url pairing data: %w", err)
	}
	var p PairingPayload
	if err := json.Unmarshal(b, &p); err != nil {
		return PairingPayload{}, fmt.Errorf("invalid pairing JSON: %w", err)
	}
	if err := p.validate(); err != nil {
		return PairingPayload{}, err
	}
	return p, nil
}

// ProbeHubHealth checks the hub's /healthz endpoint and reads its optional version.
func ProbeHubHealth(ctx context.Context, hubURL string) HubHealthProbe {
	return ProbeHubHealthWithClient(ctx, hubURL, nil)
}

// ProbeHubHealthWithClient checks the hub's /healthz endpoint using client
// (defaulting to a 3s direct HTTP client when client is nil).
func ProbeHubHealthWithClient(ctx context.Context, hubURL string, client *http.Client) HubHealthProbe {
	probe := HubHealthProbe{HubURL: strings.TrimRight(strings.TrimSpace(hubURL), "/")}
	u, err := parseHubURL(probe.HubURL)
	if err != nil {
		probe.Error = err.Error()
		return probe
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.JoinPath("healthz").String(), nil)
	if err != nil {
		probe.Error = err.Error()
		return probe
	}
	if client == nil {
		client = &http.Client{Timeout: 3 * time.Second}
	}
	timeout := client.Timeout
	if timeout <= 0 {
		timeout = 3 * time.Second
	}
	ctx, cancel := context.WithTimeout(req.Context(), timeout)
	defer cancel()
	// Measure the request against its deadline, including when the caller
	// supplied a shorter timeout.
	deadline, _ := ctx.Deadline()
	remaining := time.Until(deadline)
	resp, err := client.Do(req.WithContext(ctx))
	probe.LatencyMS = (remaining - time.Until(deadline)).Milliseconds()
	if err != nil {
		probe.Error = err.Error()
		return probe
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		probe.Error = "hub health check returned " + resp.Status
		return probe
	}
	probe.Reachable = true
	var health struct {
		Version string `json:"version"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 64<<10)).Decode(&health); err == nil {
		probe.Version = health.Version
	}
	return probe
}
