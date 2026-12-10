package synchub

import (
	"fmt"
	"net"
	"net/http"
	"sort"
	"strings"
)

var tailscaleCGNAT = net.IPNet{
	IP:   net.IPv4(100, 64, 0, 0),
	Mask: net.CIDRMask(10, 32),
}

// DiscoverLANIPs returns active non-loopback IPv4 addresses sorted deterministically:
// private LAN (RFC 1918) first, then Tailscale CGNAT (100.64.0.0/10), then other unicast IPs.
func DiscoverLANIPs() []net.IP {
	ifaces, err := net.Interfaces()
	if err != nil {
		return nil
	}
	type candidate struct {
		ip   net.IP
		tier int
		str  string
	}
	seen := make(map[string]struct{})
	var list []candidate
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
			tier := 2
			if ip4.IsPrivate() {
				tier = 0
			} else if tailscaleCGNAT.Contains(ip4) {
				tier = 1
			}
			list = append(list, candidate{ip: ip4, tier: tier, str: s})
		}
	}
	sort.Slice(list, func(i, j int) bool {
		if list[i].tier != list[j].tier {
			return list[i].tier < list[j].tier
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
