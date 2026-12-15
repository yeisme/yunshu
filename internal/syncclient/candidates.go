package syncclient

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"time"

	"yunshu/internal/netclass"
)

const (
	// failoverThrottle debounces candidate failovers: two attempts are at least
	// 30s apart so a flapping LAN link cannot trigger a probe storm (§4.4.5).
	failoverThrottle = 30 * time.Second
)

// candidateRecord is one persisted hub address of the paired hub.
type candidateRecord struct {
	URL           string
	Kind          string
	Rank          int
	LastOKAt      string
	LastFailAt    string
	FailCount     int64
	LastLatencyMS int64
}

// classifyCandidate maps a hub URL to its netclass kind and roaming rank.
func classifyCandidate(rawURL string) (string, int) {
	parsed, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil || parsed.Hostname() == "" {
		return string(netclass.KindOther), netclass.RoamingRankOther
	}
	// The client has no interface information, so ifaceName stays empty. A
	// 100.64/10 literal is therefore still treated as Tailscale/CGNAT, which is
	// exactly the roaming-safe ordering this package needs.
	kind := netclass.ClassifyHost(parsed.Hostname(), "")
	return string(kind), netclass.RoamingRank(kind)
}

// hubCandidateRank returns the roaming rank used to order probe outcomes.
func hubCandidateRank(rawURL string) int {
	_, rank := classifyCandidate(rawURL)
	return rank
}

// loadCandidates returns every persisted candidate of this profile, ordered by
// roaming rank and then URL so the probe set is deterministic.
func (c *Client) loadCandidates(ctx context.Context) ([]candidateRecord, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	rows := make([]candidateRecord, 0, 4)
	err := c.store.WithTx(ctx, func(tx *sql.Tx) error {
		if err := EnsureSyncSchemaTx(ctx, tx); err != nil {
			return err
		}
		res, qerr := tx.QueryContext(ctx, `
			SELECT url, kind, rank, last_ok_at, last_fail_at, fail_count, last_latency_ms
			FROM sync_hub_candidates
			WHERE profile_id = ?
			ORDER BY rank ASC, url ASC`, c.profileID)
		if qerr != nil {
			return qerr
		}
		defer res.Close()
		for res.Next() {
			var rec candidateRecord
			if serr := res.Scan(&rec.URL, &rec.Kind, &rec.Rank, &rec.LastOKAt, &rec.LastFailAt, &rec.FailCount, &rec.LastLatencyMS); serr != nil {
				return serr
			}
			rows = append(rows, rec)
		}
		return res.Err()
	})
	if err != nil {
		return nil, err
	}
	sort.SliceStable(rows, func(i, j int) bool {
		if rows[i].Rank != rows[j].Rank {
			return rows[i].Rank < rows[j].Rank
		}
		return rows[i].URL < rows[j].URL
	})
	return rows, nil
}

// persistCandidateTx upserts one candidate with its latest probe evidence.
func persistCandidateTx(ctx context.Context, tx *sql.Tx, profileID, rawURL string, reachable bool, latencyMS int64, nowStr string) error {
	kind, rank := classifyCandidate(rawURL)
	if reachable {
		_, err := tx.ExecContext(ctx, `
			INSERT INTO sync_hub_candidates(
				profile_id, url, kind, rank, last_ok_at, last_fail_at, fail_count, last_latency_ms
			) VALUES (?, ?, ?, ?, ?, '', 0, ?)
			ON CONFLICT(profile_id, url) DO UPDATE SET
				kind = excluded.kind,
				rank = excluded.rank,
				last_ok_at = excluded.last_ok_at,
				fail_count = 0,
				last_latency_ms = excluded.last_latency_ms`,
			profileID, rawURL, kind, rank, nowStr, latencyMS)
		return err
	}
	_, err := tx.ExecContext(ctx, `
		INSERT INTO sync_hub_candidates(
			profile_id, url, kind, rank, last_ok_at, last_fail_at, fail_count, last_latency_ms
		) VALUES (?, ?, ?, ?, '', ?, 1, 0)
		ON CONFLICT(profile_id, url) DO UPDATE SET
			kind = excluded.kind,
			rank = excluded.rank,
			last_fail_at = excluded.last_fail_at,
			fail_count = sync_hub_candidates.fail_count + 1`,
		profileID, rawURL, kind, rank, nowStr)
	return err
}

// persistCandidatesTx records the freshly probed candidate set together with its
// probe evidence, including the selected address.
//
// Addresses that disappeared from the pairing URI are intentionally left in
// place: this
// repository forbids physical deletes outside audited ledger paths, and a stale
// address is harmless because every failover probe still requires the paired
// hub_id and the pinned TLS leaf certificate (§4.4.5).
func (c *Client) persistCandidatesTx(ctx context.Context, tx *sql.Tx, outcomes []ProbeOutcome, nowStr string) error {
	for _, out := range outcomes {
		if strings.TrimSpace(out.Result.URL) == "" {
			continue
		}
		if out.Reachable() {
			if err := persistCandidateTx(ctx, tx, c.profileID, out.Result.URL, true, out.Result.LatencyMS, nowStr); err != nil {
				return err
			}
			continue
		}
		if err := persistCandidateTx(ctx, tx, c.profileID, out.Result.URL, false, 0, nowStr); err != nil {
			return err
		}
	}
	return nil
}

// beginFailoverWindow reports whether a new failover attempt is allowed under
// the 30s throttle, and records the attempt when it is.
func (c *Client) beginFailoverWindow() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	now := c.clock()
	if !c.failoverAt.IsZero() && now.Sub(c.failoverAt) < failoverThrottle {
		return false
	}
	c.failoverAt = now
	return true
}

// failover selects the best healthy candidate of the paired hub and persists it
// as the new sync_state.hub_url. The second return value reports whether the
// active address actually changed, so callers retry the failed request exactly
// once.
//
// Safety rules (§4.4.5): only a healthy candidate answering the same hub_id and
// presenting the pinned TLS leaf certificate may be selected; anything else is
// left untouched and the original transport error is surfaced to the caller.
func (c *Client) failover(ctx context.Context, state localSyncState) (localSyncState, bool) {
	if ctx == nil {
		ctx = context.Background()
	}
	if state.HubID == "" || state.HubURL == "" {
		return state, false
	}
	if !c.beginFailoverWindow() {
		return state, false
	}
	candidates, err := c.loadCandidates(ctx)
	if err != nil {
		return state, false
	}
	current := c.hubURLForState(state)
	targets := make([]string, 0, len(candidates))
	for _, cand := range candidates {
		if cand.URL == state.HubURL || cand.URL == current {
			continue
		}
		targets = append(targets, cand.URL)
	}
	if len(targets) == 0 {
		return state, false
	}

	outcomes := ProbeRanked(ctx, targets, state.CertFP, c.currentProxyConfig(), c.clock, ProbeOptions{
		ExpectHubID: state.HubID,
	})
	best, ok := bestProbeOutcome(outcomes)
	if ok {
		for _, out := range outcomes {
			// A mismatched hub_id or an unpinned certificate is a security event:
			// never switch to that candidate.
			if errors.Is(out.Err, ErrCertFingerprintMismatch) || errors.Is(out.Err, ErrHubIDMismatch) {
				return state, false
			}
		}
		if best.Result.URL == current {
			return state, false
		}
	}

	nowStr := c.nowShanghai().Format(time.RFC3339)
	if werr := c.store.WithTx(ctx, func(tx *sql.Tx) error {
		if err := EnsureSyncSchemaTx(ctx, tx); err != nil {
			return err
		}
		for _, out := range outcomes {
			if strings.TrimSpace(out.Result.URL) == "" {
				continue
			}
			if perr := persistCandidateTx(ctx, tx, c.profileID, out.Result.URL, out.Reachable(), out.Result.LatencyMS, nowStr); perr != nil {
				return perr
			}
		}
		if !ok {
			// Record why the active address stopped working, then bail out.
			return persistCandidateTx(ctx, tx, c.profileID, state.HubURL, false, 0, nowStr)
		}
		if _, uerr := tx.ExecContext(ctx, `UPDATE sync_state SET hub_url = ? WHERE profile_id = ?`, best.Result.URL, c.profileID); uerr != nil {
			return uerr
		}
		return persistCandidateTx(ctx, tx, c.profileID, state.HubURL, false, 0, nowStr)
	}); werr != nil {
		return state, false
	}
	if !ok {
		return state, false
	}

	c.setActiveHubURL(state.HubID, best.Result.URL)
	switched := state
	switched.HubURL = best.Result.URL
	return switched, true
}

// isTransportError reports whether err is a transport-layer failure that may be
// answered by another candidate address. HTTP 4xx/5xx envelopes, certificate
// pinning failures and hub identity mismatches are deliberately excluded: they
// are not address problems (§4.4.5).
func isTransportError(err error) bool {
	if err == nil {
		return false
	}
	var apiErr *APIError
	if errors.As(err, &apiErr) {
		return false
	}
	if errors.Is(err, ErrCertFingerprintMismatch) || errors.Is(err, ErrHubIDMismatch) {
		return false
	}
	if errors.Is(err, ErrDeviceRevoked) || errors.Is(err, ErrAuthInvalid) || errors.Is(err, ErrAuthLocked) {
		return false
	}
	if errors.Is(err, context.Canceled) {
		return false
	}
	var dnsErr *net.DNSError
	if errors.As(err, &dnsErr) {
		return true
	}
	// *net.OpError, *url.Error and http timeouts all satisfy net.Error, which
	// covers refused connections, unreachable hosts and HTTP client timeouts.
	var netErr net.Error
	if errors.As(err, &netErr) {
		return true
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return true
	}
	if errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) || errors.Is(err, net.ErrClosed) {
		return true
	}
	return false
}

// rebuildRequestForHub rewrites a request that was built for oldBase onto newBase
// so it can be retried against the freshly selected candidate address.
func rebuildRequestForHub(req *http.Request, oldBase, newBase string) (*http.Request, error) {
	if req == nil || req.URL == nil {
		return nil, errors.New("syncclient: nil request")
	}
	oldURL, err := url.Parse(oldBase)
	if err != nil {
		return nil, err
	}
	newURL, err := url.Parse(newBase)
	if err != nil {
		return nil, err
	}
	relPath := strings.TrimPrefix(req.URL.Path, strings.TrimRight(oldURL.Path, "/"))
	retry := req.Clone(req.Context())
	u := *req.URL
	u.Scheme = newURL.Scheme
	u.Host = newURL.Host
	u.Path = strings.TrimRight(newURL.Path, "/") + relPath
	retry.URL = &u
	retry.Host = ""
	if req.Body != nil && req.GetBody != nil {
		body, berr := req.GetBody()
		if berr != nil {
			return nil, berr
		}
		retry.Body = body
	}
	return retry, nil
}

// failoverTransport answers a transport-layer failure of any request (JSON RPC,
// pull or blob) by selecting another candidate of the same hub and retrying the
// request exactly once. Installing it on every client built by
// httpClientForState is what makes blob and pull paths failover-aware without
// duplicating retry logic in each caller (§4.4.5).
type failoverTransport struct {
	client *Client
	state  localSyncState
	base   http.RoundTripper
}

func (t *failoverTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	resp, err := t.base.RoundTrip(req)
	if err == nil || !isTransportError(err) {
		return resp, err
	}
	nextState, switched := t.client.failover(req.Context(), t.state)
	if !switched {
		return nil, err
	}
	retry, rerr := rebuildRequestForHub(req, t.client.hubURLForState(t.state), nextState.HubURL)
	if rerr != nil {
		return nil, err
	}
	return t.base.RoundTrip(retry)
}

// CloseIdleConnections forwards to the wrapped transport so callers that recycle
// idle connections keep working.
func (t *failoverTransport) CloseIdleConnections() {
	if closer, ok := t.base.(interface{ CloseIdleConnections() }); ok {
		closer.CloseIdleConnections()
	}
}

// String keeps diagnostics readable.
func (t *failoverTransport) String() string {
	return fmt.Sprintf("failoverTransport(%s)", t.state.HubID)
}
