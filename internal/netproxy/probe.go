package netproxy

import (
	"context"
	"io"
	"net"
	"net/http"
	"strconv"
	"strings"
	"time"
)

const DefaultProbeTimeout = 5 * time.Second

// ProbeProxy tests targetURL reachability (or active proxy TCP reachability when
// targetURL is empty) against cfg (persisted or ephemeral in-memory) and reports
// route classification ("direct_bypass" | "proxy" | "direct") and latency.
// clock must be non-nil. Redirects are never followed to prevent SSRF bypasses.
func ProbeProxy(ctx context.Context, cfg ProxyConfig, req TestProxyRequest, clock func() time.Time) (ProxyTestResult, error) {
	if clock == nil {
		panic("netproxy: ProbeProxy requires a non-nil clock")
	}
	if ctx == nil {
		ctx = context.Background()
	}

	testCfg := cfg.Clone()
	if reqID := strings.TrimSpace(req.ProfileID); reqID != "" {
		found := false
		for _, p := range testCfg.Profiles {
			if p.ID == reqID {
				found = true
				break
			}
		}
		if !found {
			return ProxyTestResult{}, ErrProfileNotFound
		}
		testCfg.Enabled = true
		testCfg.ActiveProfileID = reqID
	}

	targetURL := strings.TrimSpace(req.TargetURL)
	if targetURL == "" {
		if prof, ok := testCfg.ActiveProfile(); ok && testCfg.Enabled && prof.Type != ProxyTypeDirect {
			validated, err := NormalizeAndValidateProfile(prof)
			if err != nil {
				return ProxyTestResult{
					OK:            false,
					RouteDecision: "proxy",
					TargetHost:    prof.Host,
					ProxySummary:  prof.Summary(),
					Error:         SanitizeError(err, testCfg.Profiles...),
				}, nil
			}
			addr := net.JoinHostPort(validated.Host, strconv.Itoa(validated.Port))
			start := clock()
			dialCtx, cancel := context.WithTimeout(ctx, DefaultProbeTimeout)
			defer cancel()
			conn, dialErr := (&net.Dialer{Timeout: DefaultProbeTimeout}).DialContext(dialCtx, "tcp", addr)
			latency := max(clock().Sub(start).Milliseconds(), 0)
			if dialErr != nil {
				return ProxyTestResult{
					OK:            false,
					RouteDecision: "proxy",
					TargetHost:    validated.Host,
					ProxySummary:  validated.Summary(),
					LatencyMs:     latency,
					Error:         SanitizeError(dialErr, testCfg.Profiles...),
				}, nil
			}
			_ = conn.Close()
			return ProxyTestResult{
				OK:            true,
				RouteDecision: "proxy",
				TargetHost:    validated.Host,
				ProxySummary:  validated.Summary(),
				LatencyMs:     latency,
			}, nil
		}
		return ProxyTestResult{
			OK:            false,
			RouteDecision: "direct",
			Error:         "请配置同步服务器地址或输入测试目标 URL",
		}, nil
	}

	routeDecision, targetHost, proxySummary, _, classifyErr := ClassifyTarget(testCfg, targetURL, req.ForLANHub)
	if classifyErr != nil {
		return ProxyTestResult{
			OK:    false,
			Error: SanitizeError(classifyErr, testCfg.Profiles...),
		}, nil
	}

	tr, trErr := NewHTTPTransport(testCfg, TransportOptions{IsLANHub: req.ForLANHub})
	if trErr != nil {
		return ProxyTestResult{
			OK:            false,
			RouteDecision: routeDecision,
			TargetHost:    targetHost,
			ProxySummary:  proxySummary,
			Error:         SanitizeError(trErr, testCfg.Profiles...),
		}, nil
	}

	client := &http.Client{
		Timeout:   DefaultProbeTimeout,
		Transport: tr,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}

	probeCtx, cancel := context.WithTimeout(ctx, DefaultProbeTimeout)
	defer cancel()
	httpReq, reqErr := http.NewRequestWithContext(probeCtx, http.MethodGet, targetURL, nil)
	if reqErr != nil {
		return ProxyTestResult{
			OK:            false,
			RouteDecision: routeDecision,
			TargetHost:    targetHost,
			ProxySummary:  proxySummary,
			Error:         SanitizeError(reqErr, testCfg.Profiles...),
		}, nil
	}

	start := clock()
	resp, doErr := client.Do(httpReq)
	latency := max(clock().Sub(start).Milliseconds(), 0)
	if doErr != nil {
		return ProxyTestResult{
			OK:            false,
			RouteDecision: routeDecision,
			TargetHost:    targetHost,
			ProxySummary:  proxySummary,
			LatencyMs:     latency,
			Error:         SanitizeError(doErr, testCfg.Profiles...),
		}, nil
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4<<10))

	ok := resp.StatusCode >= 200 && resp.StatusCode < 300
	errMsg := ""
	if resp.StatusCode >= 300 && resp.StatusCode < 400 {
		errMsg = "redirect blocked: HTTP " + resp.Status
	} else if !ok {
		errMsg = "HTTP " + resp.Status
	}
	return ProxyTestResult{
		OK:            ok,
		RouteDecision: routeDecision,
		TargetHost:    targetHost,
		ProxySummary:  proxySummary,
		StatusCode:    resp.StatusCode,
		LatencyMs:     latency,
		Error:         errMsg,
	}, nil
}
