package synchub

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

type DiscoveredHub struct {
	HubURL      string `json:"hub_url"`
	HostName    string `json:"host_name"`
	IP          string `json:"ip"`
	Port        int    `json:"port"`
	Version     string `json:"version"`
	Fingerprint string `json:"fingerprint"`
	LatencyMS   int64  `json:"latency_ms"`
	NetworkKind string `json:"network_kind"`
	Source      string `json:"source"`
}

type ScanLANRequest struct {
	Subnets   []string `json:"subnets,omitempty"`
	Ports     []int    `json:"ports,omitempty"`
	TimeoutMS int      `json:"timeout_ms,omitempty"`
}

type ScanLANResult struct {
	ScannedHosts  int             `json:"scanned_hosts"`
	ScannedPorts  []int           `json:"scanned_ports"`
	Subnets       []string        `json:"subnets"`
	DurationMS    int64           `json:"duration_ms"`
	Hubs          []DiscoveredHub `json:"hubs"`
	RejectedCIDRs []string        `json:"rejected_cidrs,omitempty"`
}

var cgnatRange = netip.MustParsePrefix("100.64.0.0/10")

func scanNetworkKind(ip netip.Addr) string {
	if ip.Is4() {
		switch {
		case ip.IsPrivate():
			return "lan"
		case ip.IsLoopback():
			return "loopback"
		case cgnatRange.Contains(ip):
			return "tailscale"
		}
	}
	return ""
}

func privateScanPrefix(raw string) (netip.Prefix, error) {
	cidr := strings.TrimSpace(raw)
	if !strings.Contains(cidr, "/") {
		cidr += "/32"
	}
	prefix, err := netip.ParsePrefix(cidr)
	if err != nil || !prefix.Addr().Is4() {
		return netip.Prefix{}, fmt.Errorf("scan target %q must be a literal IPv4 address or CIDR", raw)
	}
	if prefix.Bits() < 24 {
		return netip.Prefix{}, fmt.Errorf("scan target %q exceeds the /24 limit of 256 addresses", raw)
	}
	if scanNetworkKind(prefix.Addr()) == "" {
		return netip.Prefix{}, fmt.Errorf("scan target %q is outside RFC1918, loopback and CGNAT ranges", raw)
	}
	// Each allowed range contains whole /24s, so masking cannot cross its boundary.
	return prefix.Masked(), nil
}

// ValidatePrivateScanCIDR returns the canonical IPv4 network and its network kind.
func ValidatePrivateScanCIDR(cidr string) (*net.IPNet, string, error) {
	prefix, err := privateScanPrefix(cidr)
	if err != nil {
		return nil, "", err
	}
	return &net.IPNet{IP: prefix.Addr().AsSlice(), Mask: net.CIDRMask(prefix.Bits(), 32)}, scanNetworkKind(prefix.Addr()), nil
}

// LocalPrivateSubnets enumerates distinct /24s on active LAN and CGNAT interfaces.
func LocalPrivateSubnets() []string {
	subnets := []string{}
	ifaces, _ := net.Interfaces()
	for _, iface := range ifaces {
		if iface.Flags&net.FlagUp == 0 || iface.Flags&net.FlagLoopback != 0 {
			continue
		}
		addrs, _ := iface.Addrs()
		for _, addr := range addrs {
			network, ok := addr.(*net.IPNet)
			if !ok {
				continue
			}
			ip, _ := netip.AddrFromSlice(network.IP.To4())
			if kind := scanNetworkKind(ip); kind == "lan" || kind == "tailscale" {
				subnets = append(subnets, netip.PrefixFrom(ip, 24).Masked().String())
			}
		}
	}
	slices.Sort(subnets)
	return slices.Compact(subnets)
}

func scanPorts(ports []int) ([]int, error) {
	if len(ports) == 0 {
		return []int{8787}, nil
	}
	if len(ports) > 4 {
		return nil, errors.New("a LAN scan accepts at most four ports")
	}
	unique := []int{}
	for _, port := range ports {
		if port < 1 || port > 65535 {
			return nil, fmt.Errorf("invalid scan port %d", port)
		}
		if !slices.Contains(unique, port) {
			unique = append(unique, port)
		}
	}
	return unique, nil
}

func scanTimeout(ms int) time.Duration {
	if ms == 0 {
		ms = 250
	}
	return time.Duration(max(100, min(2000, ms))) * time.Millisecond
}

// scanPrefixes skips rejected targets and collapses overlapping networks so each
// host/port is probed once, without materializing a list of individual hosts.
func scanPrefixes(subnets []string) (allowed []netip.Prefix, rejected []string, err error) {
	var prefixes []netip.Prefix
	for _, subnet := range subnets {
		prefix, invalid := privateScanPrefix(subnet)
		if invalid != nil {
			rejected = append(rejected, subnet)
			err = invalid
			continue
		}
		prefixes = append(prefixes, prefix)
	}
	if len(prefixes) == 0 {
		return nil, rejected, err
	}
	slices.SortFunc(prefixes, func(a, b netip.Prefix) int {
		return cmp.Or(a.Addr().Compare(b.Addr()), cmp.Compare(a.Bits(), b.Bits()))
	})
	for _, p := range prefixes {
		if len(allowed) == 0 || !allowed[len(allowed)-1].Contains(p.Addr()) {
			allowed = append(allowed, p)
		}
	}
	return allowed, rejected, nil
}

func probeLANHub(ctx context.Context, client *http.Client, ip netip.Addr, port int, nowFn func() time.Time) (DiscoveredHub, bool) {
	base := "http://" + net.JoinHostPort(ip.String(), strconv.Itoa(port))
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, base+"/healthz", nil)
	if err != nil {
		return DiscoveredHub{}, false
	}
	start := nowFn()
	resp, err := client.Do(req)
	if err != nil {
		return DiscoveredHub{}, false
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return DiscoveredHub{}, false
	}
	const maxHealthBytes = 64 << 10
	body, err := io.ReadAll(io.LimitReader(resp.Body, maxHealthBytes+1))
	var health struct {
		Status      string `json:"status"`
		Service     string `json:"service"`
		Version     string `json:"version"`
		HostName    string `json:"host_name"`
		Fingerprint string `json:"fingerprint"`
	}
	if err != nil || len(body) > maxHealthBytes || json.Unmarshal(body, &health) != nil ||
		health.Status != "ok" || health.Service != HubServiceName || strings.TrimSpace(health.Version) == "" {
		return DiscoveredHub{}, false
	}
	source := "subnet_scan"
	if ip.IsLoopback() {
		source = "local_probe"
	}
	return DiscoveredHub{
		HubURL: base, IP: ip.String(), Port: port, Version: health.Version,
		HostName: health.HostName, Fingerprint: health.Fingerprint,
		LatencyMS: max(0, nowFn().Sub(start).Milliseconds()), NetworkKind: scanNetworkKind(ip), Source: source,
	}, true
}

// ScanLANHubs probes only allowed literal addresses. Mixed requests report the
// rejected CIDRs alongside the results. An entirely invalid request is an error.
func ScanLANHubs(ctx context.Context, req ScanLANRequest, nowFn func() time.Time) (ScanLANResult, error) {
	result := ScanLANResult{Hubs: []DiscoveredHub{}, Subnets: []string{}}
	if nowFn == nil {
		return result, errors.New("LAN scan requires a clock")
	}
	start := nowFn()
	ports, err := scanPorts(req.Ports)
	if err != nil {
		return result, err
	}
	result.ScannedPorts = ports
	if err := ctx.Err(); err != nil {
		return result, err
	}
	subnets := req.Subnets
	if len(subnets) == 0 {
		subnets = LocalPrivateSubnets()
	}
	prefixes, rejected, err := scanPrefixes(subnets)
	result.RejectedCIDRs = rejected
	if err != nil {
		return result, err
	}
	totalHosts := 0
	for _, p := range prefixes {
		result.Subnets = append(result.Subnets, p.String())
		totalHosts += 1 << (32 - p.Bits())
	}
	// A redirect or ambient HTTP proxy could forward a validated probe off-LAN.
	transport := &http.Transport{MaxResponseHeaderBytes: 64 << 10}
	defer transport.CloseIdleConnections()
	client := &http.Client{
		Transport: transport, Timeout: scanTimeout(req.TimeoutMS),
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	const maxWorkers = 64
	hosts := make(chan netip.Addr)
	var wg sync.WaitGroup
	var mu sync.Mutex
	for range min(maxWorkers, totalHosts) {
		wg.Go(func() {
			for ip := range hosts {
				for _, port := range ports {
					if ctx.Err() != nil {
						return
					}
					if hub, ok := probeLANHub(ctx, client, ip, port, nowFn); ok {
						mu.Lock()
						result.Hubs = append(result.Hubs, hub)
						mu.Unlock()
					}
				}
			}
		})
	}
scan:
	for _, p := range prefixes {
		for ip := p.Addr(); p.Contains(ip); ip = ip.Next() {
			select {
			case <-ctx.Done():
				break scan
			case hosts <- ip:
				result.ScannedHosts++
			}
		}
	}
	close(hosts)
	wg.Wait()
	slices.SortFunc(result.Hubs, func(a, b DiscoveredHub) int {
		return cmp.Or(cmp.Compare(a.LatencyMS, b.LatencyMS), strings.Compare(a.HubURL, b.HubURL))
	})
	result.DurationMS = max(0, nowFn().Sub(start).Milliseconds())
	return result, ctx.Err()
}
