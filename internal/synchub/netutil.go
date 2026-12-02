package synchub

import (
	"net"
	"sort"
	"strings"
)

// DefaultListenAddr is the default LAN bind address for the embedded E2E sync hub.
const DefaultListenAddr = "0.0.0.0:8787"

// ResolveListenAddr normalizes addr and falls back to DefaultListenAddr when empty.
func ResolveListenAddr(addr string) string {
	trimmed := strings.TrimSpace(addr)
	if trimmed == "" {
		return DefaultListenAddr
	}
	return trimmed
}

// EnumerateReachableURLs computes the HTTP base URLs clients on this machine or LAN/Tailscale
// can use to reach a hub bound to boundAddr.
func EnumerateReachableURLs(boundAddr string) []string {
	boundAddr = strings.TrimSpace(boundAddr)
	if boundAddr == "" {
		return []string{}
	}
	host, port, err := net.SplitHostPort(boundAddr)
	if err != nil || port == "" {
		return []string{}
	}

	// If bound to a specific non-wildcard address (e.g. 127.0.0.1:0 in tests), report only it.
	if host != "" && host != "0.0.0.0" && host != "::" {
		return []string{"http://" + net.JoinHostPort(host, port)}
	}

	urls := []string{"http://" + net.JoinHostPort("127.0.0.1", port)}
	seen := map[string]struct{}{
		"127.0.0.1": {},
	}

	var lanIPs []string
	ifaces, err := net.Interfaces()
	if err == nil {
		for _, iface := range ifaces {
			if iface.Flags&net.FlagUp == 0 || iface.Flags&net.FlagLoopback != 0 {
				continue
			}
			addrs, err := iface.Addrs()
			if err != nil {
				continue
			}
			for _, a := range addrs {
				var ip net.IP
				switch v := a.(type) {
				case *net.IPNet:
					ip = v.IP
				case *net.IPAddr:
					ip = v.IP
				}
				ip4 := ip.To4()
				if ip4 == nil || ip4.IsLoopback() || ip4.IsLinkLocalUnicast() || ip4.IsLinkLocalMulticast() || ip4.IsMulticast() || ip4.IsUnspecified() {
					continue
				}
				s := ip4.String()
				if _, dup := seen[s]; dup {
					continue
				}
				seen[s] = struct{}{}
				lanIPs = append(lanIPs, s)
			}
		}
	}

	sort.Slice(lanIPs, func(i, j int) bool {
		pi := ipPriority(lanIPs[i])
		pj := ipPriority(lanIPs[j])
		if pi != pj {
			return pi < pj
		}
		return lanIPs[i] < lanIPs[j]
	})

	for _, ip := range lanIPs {
		urls = append(urls, "http://"+net.JoinHostPort(ip, port))
	}
	return urls
}

func ipPriority(ipStr string) int {
	ip := net.ParseIP(ipStr).To4()
	if ip == nil {
		return 99
	}
	switch {
	case ip[0] == 192 && ip[1] == 168:
		return 1 // typical home/office Wi-Fi LAN
	case ip[0] == 10:
		return 2 // corporate/router LAN
	case ip[0] == 172 && ip[1] >= 16 && ip[1] <= 31:
		return 3 // private LAN
	case ip[0] == 100 && ip[1] >= 64 && ip[1] <= 127:
		return 4 // Tailscale / CGNAT
	default:
		return 5
	}
}
