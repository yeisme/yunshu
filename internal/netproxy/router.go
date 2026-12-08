package netproxy

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"syscall"
	"time"

	xproxy "golang.org/x/net/proxy"
)

var cgnatCIDR = mustParseCIDR("100.64.0.0/10")

func mustParseCIDR(s string) *net.IPNet {
	_, n, err := net.ParseCIDR(s)
	if err != nil {
		panic(err)
	}
	return n
}

// IsPrivateOrLinkLocalIP reports whether ip belongs to loopback, RFC1918/ULA private,
// link-local, unspecified, or CGNAT (100.64.0.0/10, e.g. Tailscale/overlay) ranges.
func IsPrivateOrLinkLocalIP(ip net.IP) bool {
	if ip == nil {
		return false
	}
	if ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() || ip.IsUnspecified() {
		return true
	}
	if cgnatCIDR.Contains(ip) {
		return true
	}
	return false
}

func normalizeTargetHost(raw string) string {
	h := strings.TrimSpace(raw)
	if h == "" {
		return ""
	}
	if host, _, err := net.SplitHostPort(h); err == nil {
		h = host
	}
	if strings.HasPrefix(h, "[") && strings.HasSuffix(h, "]") {
		h = strings.TrimSuffix(strings.TrimPrefix(h, "["), "]")
	}
	h = strings.ToLower(strings.TrimSpace(h))
	h = strings.TrimRight(h, ".")
	return h
}

func parseHostIP(normHost string) net.IP {
	if normHost == "" {
		return nil
	}
	// Strip IPv6 zone identifier (e.g. fe80::1%en0) if present.
	if idx := strings.IndexByte(normHost, '%'); idx > 0 {
		normHost = normHost[:idx]
	}
	return net.ParseIP(normHost)
}

func matchIPRange(ip net.IP, rule string) bool {
	startStr, endStr, ok := strings.Cut(rule, "-")
	if !ok {
		return false
	}
	startIP := net.ParseIP(strings.TrimSpace(startStr))
	endIP := net.ParseIP(strings.TrimSpace(endStr))
	if startIP == nil || endIP == nil {
		return false
	}
	if s4, e4, i4 := startIP.To4(), endIP.To4(), ip.To4(); s4 != nil && e4 != nil && i4 != nil {
		return bytes.Compare(i4, s4) >= 0 && bytes.Compare(i4, e4) <= 0
	}
	s16, e16, i16 := startIP.To16(), endIP.To16(), ip.To16()
	if s16 == nil || e16 == nil || i16 == nil {
		return false
	}
	return bytes.Compare(i16, s16) >= 0 && bytes.Compare(i16, e16) <= 0
}

// NormalizeBypassHosts trims, validates, and deduplicates user-supplied bypass host rules.
func NormalizeBypassHosts(hosts []string) ([]string, error) {
	if len(hosts) == 0 {
		return []string{}, nil
	}
	out := make([]string, 0, len(hosts))
	seen := make(map[string]struct{}, len(hosts))
	for _, raw := range hosts {
		rule := strings.TrimSpace(raw)
		if rule == "" {
			continue
		}
		if strings.Contains(rule, "://") {
			return nil, fmt.Errorf("bypass rule %q must not include a URL scheme", rule)
		}
		if strings.ContainsAny(rule, " \t\r\n?#@\\") {
			return nil, fmt.Errorf("bypass rule %q contains invalid characters", rule)
		}
		if strings.Contains(rule, "/") {
			if _, _, err := net.ParseCIDR(rule); err != nil {
				return nil, fmt.Errorf("invalid bypass CIDR %q: %w", rule, err)
			}
		} else if strings.Contains(rule, "-") && matchIPRangePrefixCheck(rule) {
			startStr, endStr, _ := strings.Cut(rule, "-")
			if net.ParseIP(strings.TrimSpace(startStr)) == nil || net.ParseIP(strings.TrimSpace(endStr)) == nil {
				return nil, fmt.Errorf("invalid bypass IP range %q", rule)
			}
		} else if strings.HasPrefix(rule, "*.") {
			suffix := strings.TrimSpace(strings.TrimPrefix(rule, "*."))
			if suffix == "" || strings.Contains(suffix, "*") || strings.Contains(suffix, "/") {
				return nil, fmt.Errorf("invalid wildcard bypass rule %q", rule)
			}
		} else if strings.Contains(rule, "*") {
			return nil, fmt.Errorf("wildcard bypass rule %q must use *.domain form", rule)
		}

		canonical := strings.ToLower(rule)
		if _, dup := seen[canonical]; dup {
			continue
		}
		seen[canonical] = struct{}{}
		out = append(out, canonical)
	}
	return out, nil
}

func matchIPRangePrefixCheck(rule string) bool {
	startStr, endStr, ok := strings.Cut(rule, "-")
	if !ok {
		return false
	}
	// Only treat as IP range attempt if both sides look like IPs (contain '.' or ':') and contain no letters other than hex.
	return net.ParseIP(strings.TrimSpace(startStr)) != nil || net.ParseIP(strings.TrimSpace(endStr)) != nil
}

// MatchBypassHost evaluates whether host should bypass the configured proxy.
// It checks private LAN rules when bypassPrivateLAN is true and user-supplied bypassHosts
// (exact hosts, *.domain wildcards, CIDRs, and IP ranges).
func MatchBypassHost(host string, bypassHosts []string, bypassPrivateLAN bool) (bool, string) {
	norm := normalizeTargetHost(host)
	if norm == "" {
		return false, ""
	}
	ip := parseHostIP(norm)

	if bypassPrivateLAN {
		if norm == "localhost" || strings.HasSuffix(norm, ".localhost") {
			return true, "localhost"
		}
		if strings.HasSuffix(norm, ".local") {
			return true, "mdns_local"
		}
		if strings.HasSuffix(norm, ".internal") {
			return true, "internal_domain"
		}
		if strings.HasSuffix(norm, ".lan") {
			return true, "lan_domain"
		}
		if ip != nil && IsPrivateOrLinkLocalIP(ip) {
			return true, "private_ip"
		}
		if ip == nil && !strings.Contains(norm, ".") && !strings.Contains(norm, ":") {
			return true, "single_label_host"
		}
	}

	for _, rawRule := range bypassHosts {
		rule := strings.ToLower(strings.TrimSpace(rawRule))
		if rule == "" {
			continue
		}
		if _, ipNet, err := net.ParseCIDR(rule); err == nil {
			if ip != nil && ipNet.Contains(ip) {
				return true, "bypass_cidr:" + rule
			}
			continue
		}
		if ip != nil && matchIPRange(ip, rule) {
			return true, "bypass_range:" + rule
		}
		if strings.HasPrefix(rule, "*.") {
			suffix := strings.TrimRight(strings.TrimPrefix(rule, "*."), ".")
			if suffix != "" && strings.HasSuffix(norm, "."+suffix) {
				return true, "bypass_wildcard:" + rule
			}
			continue
		}
		if strings.HasPrefix(rule, ".") {
			suffix := strings.TrimRight(strings.TrimPrefix(rule, "."), ".")
			if suffix != "" && strings.HasSuffix(norm, "."+suffix) {
				return true, "bypass_wildcard:" + rule
			}
			continue
		}
		if norm == normalizeTargetHost(rule) {
			return true, "bypass_host:" + rule
		}
	}

	return false, ""
}

// ClassifyTarget resolves how cfg routes targetURL ("direct_bypass", "proxy", or "direct")
// along with the normalized target host and credential-free proxy summary.
func ClassifyTarget(cfg ProxyConfig, targetURL string, forLANHub bool) (routeDecision, targetHost, proxySummary string, activeProfile *ProxyProfile, err error) {
	u, parseErr := url.Parse(strings.TrimSpace(targetURL))
	if parseErr != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Hostname() == "" {
		return "", "", "", nil, errors.New("请输入有效的 HTTP 或 HTTPS 测试地址")
	}
	targetHost = normalizeTargetHost(u.Host)
	if targetHost == "" {
		targetHost = normalizeTargetHost(u.Hostname())
	}

	if forLANHub && !cfg.ProxyForLANHub {
		return "direct_bypass", targetHost, "", nil, nil
	}
	if !cfg.Enabled {
		return "direct", targetHost, "", nil, nil
	}
	prof, ok := cfg.ActiveProfile()
	if !ok {
		return "direct", targetHost, "", nil, nil
	}
	summary := prof.Summary()
	if prof.Type == ProxyTypeDirect {
		return "direct", targetHost, summary, &prof, nil
	}
	if matched, _ := MatchBypassHost(u.Host, cfg.BypassHosts, cfg.BypassPrivateLAN); matched {
		return "direct_bypass", targetHost, summary, &prof, nil
	}
	return "proxy", targetHost, summary, &prof, nil
}

// NewHTTPTransport builds an *http.Transport honoring cfg and opts.
// Bypass rules evaluate literal IPs, CIDRs, .local/.lan/.internal/localhost/single-label hosts,
// and user bypass_hosts before proxying; direct-dial fallback inspects resolved IPs as well.
func NewHTTPTransport(cfg ProxyConfig, opts TransportOptions) (*http.Transport, error) {
	baseDialer := &net.Dialer{
		Timeout:   10 * time.Second,
		KeepAlive: 30 * time.Second,
	}
	tr := http.DefaultTransport.(*http.Transport).Clone()
	tr.DialContext = baseDialer.DialContext
	tr.TLSHandshakeTimeout = 10 * time.Second
	tr.MaxIdleConns = 16
	tr.MaxIdleConnsPerHost = 4
	tr.IdleConnTimeout = 30 * time.Second

	shouldBypass := func(host string) bool {
		if opts.IsLANHub && !cfg.ProxyForLANHub {
			return true
		}
		matched, _ := MatchBypassHost(host, cfg.BypassHosts, cfg.BypassPrivateLAN)
		return matched
	}

	if !cfg.Enabled {
		tr.Proxy = nil
		return tr, nil
	}

	prof, ok := cfg.ActiveProfile()
	if !ok || prof.Type == ProxyTypeDirect {
		tr.Proxy = nil
		return tr, nil
	}

	validated, err := NormalizeAndValidateProfile(prof)
	if err != nil {
		return nil, errors.New(SanitizeError(err, prof))
	}
	prof = validated

	switch prof.Type {
	case ProxyTypeHTTP, ProxyTypeHTTPS:
		proxyURL := &url.URL{
			Scheme: string(prof.Type),
			Host:   net.JoinHostPort(prof.Host, strconv.Itoa(prof.Port)),
		}
		if prof.Username != "" || prof.Password != "" {
			proxyURL.User = url.UserPassword(prof.Username, prof.Password)
		}
		tr.Proxy = func(req *http.Request) (*url.URL, error) {
			if req == nil || req.URL == nil {
				return nil, nil
			}
			if shouldBypass(req.URL.Host) {
				return nil, nil
			}
			return proxyURL, nil
		}
		return tr, nil

	case ProxyTypeSOCKS5:
		var auth *xproxy.Auth
		if prof.Username != "" || prof.Password != "" {
			auth = &xproxy.Auth{
				User:     prof.Username,
				Password: prof.Password,
			}
		}
		socksDialer, err := xproxy.SOCKS5("tcp", net.JoinHostPort(prof.Host, strconv.Itoa(prof.Port)), auth, baseDialer)
		if err != nil {
			return nil, errors.New(SanitizeError(err, prof))
		}
		xd, ok := socksDialer.(xproxy.ContextDialer)
		if !ok {
			return nil, errors.New("SOCKS5 连接不支持取消")
		}
		tr.Proxy = nil
		tr.DialContext = func(ctx context.Context, network, addr string) (net.Conn, error) {
			if shouldBypass(addr) {
				return baseDialer.DialContext(ctx, network, addr)
			}
			conn, dialErr := xd.DialContext(ctx, network, addr)
			if dialErr != nil {
				return nil, diagnoseConnection(dialErr)
			}
			return conn, nil
		}
		return tr, nil

	default:
		return nil, fmt.Errorf("unsupported proxy type %q", prof.Type)
	}
}

// Only locally generated diagnostics cross the probe API. A peer can include
// arbitrary text in a CONNECT response or an HTTP status line.
type connectionDiagnostic string

func (d connectionDiagnostic) Error() string { return string(d) }

func diagnoseConnection(err error) connectionDiagnostic {
	var known connectionDiagnostic
	var netErr net.Error
	var dnsErr *net.DNSError
	switch {
	case errors.As(err, &known):
		return known
	case errors.Is(err, context.Canceled):
		return "连接已取消"
	case errors.Is(err, context.DeadlineExceeded), errors.As(err, &netErr) && netErr.Timeout():
		return "连接超时，请检查网络后重试"
	case isConnectionRefused(err):
		return "连接被拒绝，请检查地址、端口及服务是否已启动"
	case errors.As(err, &dnsErr):
		return "地址解析失败，请检查主机名"
	case strings.Contains(err.Error(), "authentication method"), strings.Contains(err.Error(), "authentication failed"), strings.Contains(err.Error(), "invalid username/password"):
		return "SOCKS5 认证失败，请检查用户名和密码"
	default:
		return "连接失败，请检查网络及代理设置"
	}
}

func isConnectionRefused(err error) bool {
	if errors.Is(err, syscall.ECONNREFUSED) {
		return true
	}
	var errno syscall.Errno
	if errors.As(err, &errno) && errno == 10061 { // WSAECONNREFUSED on Windows
		return true
	}
	msg := strings.ToLower(err.Error())
	return strings.Contains(msg, "connection refused") || strings.Contains(msg, "actively refused")
}
