package synchub

import (
	"fmt"
	"net"
	"net/http"
	"sort"
	"strings"

	"yunshu/internal/netclass"
)

// IfaceAddr pairs a network interface name with one of its active IPv4 addresses.
type IfaceAddr struct {
	Name string
	IP   net.IP
}

// DiscoverInterfaceAddrs enumerates active IPv4 interface addresses
// (design doc §4.4.3). Interfaces that are down, loopback, link-local, or
// multicast are skipped, and IPv6 is never returned. Addresses are deduplicated
// by IP in first-seen interface order; callers that need priority ordering use
// HubCandidates/PairingURLs.
func DiscoverInterfaceAddrs() []IfaceAddr {
	ifaces, err := net.Interfaces()
	if err != nil {
		return nil
	}
	seen := make(map[string]struct{})
	var out []IfaceAddr
	for _, iface := range ifaces {
		if iface.Flags&net.FlagUp == 0 || iface.Flags&net.FlagLoopback != 0 {
			continue
		}
		addrs, err := iface.Addrs()
		if err != nil {
			continue
		}
		for _, addr := range addrs {
			var ip net.IP
			switch v := addr.(type) {
			case *net.IPNet:
				ip = v.IP
			case *net.IPAddr:
				ip = v.IP
			}
			ip4 := ip.To4()
			if ip4 == nil || ip4.IsLoopback() || ip4.IsLinkLocalUnicast() || ip4.IsMulticast() || ip4.IsUnspecified() {
				continue
			}
			s := ip4.String()
			if _, ok := seen[s]; ok {
				continue
			}
			seen[s] = struct{}{}
			out = append(out, IfaceAddr{Name: iface.Name, IP: ip4})
		}
	}
	return out
}

// DiscoverLANIPs returns active non-loopback IPv4 addresses ordered by
// netclass.PairingRank: Tailscale interface addresses first, then plain LAN,
// then suspected carrier CGNAT, then everything else, and virtual interface
// addresses last. The signature is frozen for compatibility (it also feeds the
// TLS SAN list, which must stay complete).
func DiscoverLANIPs() []net.IP {
	type candidate struct {
		ip   net.IP
		rank int
		str  string
	}
	list := make([]candidate, 0, 8)
	for _, ia := range DiscoverInterfaceAddrs() {
		kind := netclass.ClassifyHost(ia.IP.String(), ia.Name)
		rank := netclass.PairingRank(kind, false, netclass.IsTailscaleInterface(ia.Name))
		list = append(list, candidate{ip: ia.IP, rank: rank, str: ia.IP.String()})
	}
	sort.Slice(list, func(i, j int) bool {
		if list[i].rank != list[j].rank {
			return list[i].rank < list[j].rank
		}
		return list[i].str < list[j].str
	})
	out := make([]net.IP, 0, len(list))
	for _, c := range list {
		out = append(out, c.ip)
	}
	return out
}

// DiscoverLANURLs builds scheme://ip:port URLs for reachable LAN + Tailscale addresses.
func DiscoverLANURLs(scheme string, port int) []string {
	if scheme != "http" && scheme != "https" {
		scheme = "http"
	}
	ips := DiscoverLANIPs()
	urls := make([]string, 0, len(ips))
	for _, ip := range ips {
		if port > 0 {
			urls = append(urls, fmt.Sprintf("%s://%s:%d", scheme, ip.String(), port))
		} else {
			urls = append(urls, fmt.Sprintf("%s://%s", scheme, ip.String()))
		}
	}
	return urls
}

// ClientIP extracts the remote IP address without port for audit and rate-limiting.
func ClientIP(r *http.Request) string {
	if r == nil {
		return ""
	}
	if xff := strings.TrimSpace(r.Header.Get("X-Forwarded-For")); xff != "" {
		first, _, _ := strings.Cut(xff, ",")
		if ip := net.ParseIP(strings.TrimSpace(first)); ip != nil {
			return ip.String()
		}
	}
	if xri := strings.TrimSpace(r.Header.Get("X-Real-IP")); xri != "" {
		if ip := net.ParseIP(xri); ip != nil {
			return ip.String()
		}
	}
	host, _, err := net.SplitHostPort(strings.TrimSpace(r.RemoteAddr))
	if err == nil {
		if ip := net.ParseIP(host); ip != nil {
			return ip.String()
		}
		return host
	}
	return strings.TrimSpace(r.RemoteAddr)
}
