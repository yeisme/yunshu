package netproxy

import (
	"context"
	"io"
	"net"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"
)

const DefaultProbeTimeout = 5 * time.Second

// ProxyProfileProbeResult reports one saved profile's connectivity.
type ProxyProfileProbeResult struct {
	ProfileID string    `json:"profile_id"`
	Name      string    `json:"name"`
	Type      ProxyType `json:"type"`
	Host      string    `json:"host"`
	Port      int       `json:"port"`
	Reachable bool      `json:"reachable"`
	Status    string    `json:"status"`
	LatencyMS int64     `json:"latency_ms"`
	Error     string    `json:"error,omitempty"`
}

// ProbeAllProfiles checks saved profiles in order, with up to six in flight.
// When a target bypasses a proxy, probe that proxy's TCP endpoint instead.
func ProbeAllProfiles(ctx context.Context, cfg ProxyConfig, targetURL string, nowFn func() time.Time) []ProxyProfileProbeResult {
	if nowFn == nil {
		panic("netproxy: ProbeAllProfiles requires a non-nil clock")
	}
	if ctx == nil {
		ctx = context.Background()
	}
	results := make([]ProxyProfileProbeResult, len(cfg.Profiles))
	slots := make(chan struct{}, 6)
	var workers sync.WaitGroup
	for i, p := range cfg.Profiles {
		result := &results[i]
		*result = ProxyProfileProbeResult{ProfileID: p.ID, Name: p.Name, Type: p.Type, Port: p.Port, Status: "unreachable"}
		profile, err := NormalizeAndValidateProfile(p)
		if err != nil || profile.ID == "" {
			result.Error = "代理配置无效，请检查名称、类型、地址和端口"
			continue
		}
		result.Host = profile.Host
		if ctx.Err() != nil {
			result.Error = diagnoseConnection(ctx.Err()).Error()
			continue
		}
		select {
		case slots <- struct{}{}:
		case <-ctx.Done():
			result.Error = diagnoseConnection(ctx.Err()).Error()
			continue
		}
		workers.Go(func() {
			defer func() { <-slots }()
			probeCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
			defer cancel()
			one := cfg
			one.Enabled, one.ActiveProfileID = true, profile.ID
			one.Profiles = []ProxyProfile{profile}
			target := targetURL
			if decision, _, _, _, _ := ClassifyTarget(one, target, false); decision == "direct_bypass" {
				target = ""
			}
			probe := probeTarget(probeCtx, one, target, false, nowFn)
			result.Reachable, result.LatencyMS, result.Error = probe.OK, probe.LatencyMs, probe.Error
			if probe.OK {
				result.Status = "available"
				if cfg.Enabled && profile.ID == cfg.ActiveProfileID {
					result.Status = "connected"
				}
			}
		})
	}
	workers.Wait()
	return results
}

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

	return probeTarget(ctx, testCfg, req.TargetURL, req.ForLANHub, clock), nil
}

func probeTarget(ctx context.Context, testCfg ProxyConfig, targetURL string, forLANHub bool, clock func() time.Time) ProxyTestResult {
	targetURL = strings.TrimSpace(targetURL)
	if targetURL == "" {
		if prof, ok := testCfg.ActiveProfile(); ok && testCfg.Enabled && prof.Type != ProxyTypeDirect {
			validated, err := NormalizeAndValidateProfile(prof)
			if err != nil {
				return ProxyTestResult{
					OK:            false,
					RouteDecision: "proxy",
					Error:         "代理配置无效，请检查名称、类型、地址和端口",
				}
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
					Error:         diagnoseConnection(dialErr).Error(),
				}
			}
			_ = conn.Close()
			return ProxyTestResult{
				OK:            true,
				RouteDecision: "proxy",
				TargetHost:    validated.Host,
				ProxySummary:  validated.Summary(),
				LatencyMs:     latency,
			}
		}
		return ProxyTestResult{
			OK:            false,
			RouteDecision: "direct",
			Error:         "请配置同步服务器地址或输入测试目标 URL",
		}
	}

	routeDecision, targetHost, proxySummary, _, classifyErr := ClassifyTarget(testCfg, targetURL, forLANHub)
	if classifyErr != nil {
		return ProxyTestResult{
			OK:    false,
			Error: SanitizeError(classifyErr, testCfg.Profiles...),
		}
	}

	tr, trErr := NewHTTPTransport(testCfg, TransportOptions{IsLANHub: forLANHub})
	if trErr != nil {
		return ProxyTestResult{
			OK:            false,
			RouteDecision: routeDecision,
			TargetHost:    targetHost,
			Error:         "代理配置无效，请检查名称、类型、地址和端口",
		}
	}
	defer tr.CloseIdleConnections()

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
			Error:         "请输入有效的 HTTP 或 HTTPS 测试地址",
		}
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
			Error:         diagnoseConnection(doErr).Error(),
		}
	}
	defer resp.Body.Close()
	_, readErr := io.Copy(io.Discard, io.LimitReader(resp.Body, 4<<10))

	ok := resp.StatusCode >= 200 && resp.StatusCode < 300
	errMsg := ""
	if resp.StatusCode >= 300 && resp.StatusCode < 400 {
		errMsg = "已阻止重定向：HTTP " + strconv.Itoa(resp.StatusCode)
	} else if !ok {
		errMsg = "HTTP " + strconv.Itoa(resp.StatusCode)
	} else if readErr != nil {
		ok = false
		errMsg = diagnoseConnection(readErr).Error()
	}
	return ProxyTestResult{
		OK:            ok,
		RouteDecision: routeDecision,
		TargetHost:    targetHost,
		ProxySummary:  proxySummary,
		StatusCode:    resp.StatusCode,
		LatencyMs:     latency,
		Error:         errMsg,
	}
}
