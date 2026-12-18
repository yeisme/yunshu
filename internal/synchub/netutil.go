package synchub

import (
	"fmt"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strings"
)

// HostKind is the classification of a hub connection host or interface address.
type HostKind string

const (
	// HostKindPublic is an explicitly configured public URL whose host is neither
	// RFC 1918 private nor CGNAT.
	HostKindPublic HostKind = "public"
	// HostKindTailscaleDNS is a host ending in .ts.net.
	HostKindTailscaleDNS HostKind = "tailscale_dns"
	// HostKindTailscaleIP is an IPv4 address inside 100.64.0.0/10.
	HostKindTailscaleIP HostKind = "tailscale_ip"
	// HostKindLAN is an RFC 1918 address on a non-virtual interface.
	HostKindLAN HostKind = "lan"
	// HostKindVirtual is an RFC 1918 address on a container, VM, or bridge interface.
	HostKindVirtual HostKind = "lan_virtual"
	// HostKindLoopback is 127.0.0.0/8, ::1, or a localhost hostname.
	HostKindLoopback HostKind = "loopback"
	// HostKindOther is any other unicast address (public IPs, IPv6, unknown hosts).
	HostKindOther HostKind = "other"
)

// Pairing ranks. Lower is better. Ranks above RankOther are never part of the
// pairing URI; they still need a stable value so the UI can sort ignored
// entries deterministically.
const (
	RankExplicit  = 0 // explicit public_url
	RankTailscale = 1 // 100.64/10 on a Tailscale interface
	RankLAN       = 2 // RFC 1918 on a physical interface
	RankCGNAT     = 3 // 100.64/10 on some other interface (carrier CGNAT)
	RankOther     = 4 // other unicast IPv4
	RankFallback  = 5 // unknown kind
	RankVirtual   = 6 // virtual interface, excluded from the pairing URI
	RankLoopback  = 7 // loopback, only when the hub listens on loopback
)

// Roaming ranks used by clients to persist a single best hub URL.
const (
	RoamingRankPublic    = 0
	RoamingRankTailscale = 1
	RoamingRankLAN       = 2
	RoamingRankOther     = 3
	RoamingRankVirtual   = 8
	RoamingRankLoopback  = 9
)

var (
	tailscaleCGNAT = net.IPNet{
		IP:   net.IPv4(100, 64, 0, 0),
		Mask: net.CIDRMask(10, 32),
	}

	// Tailscale IPv6 ULA range: fd7a:115c:a1e0::/48.
	tailscaleIPv6ULA = net.IPNet{
		IP:   net.ParseIP("fd7a:115c:a1e0::"),
		Mask: net.CIDRMask(48, 128),
	}

	tailscaleIfacePattern = regexp.MustCompile(`^(tailscale\d*|utun\d+)$`)

	virtualInterfacePrefixes = []string{
		"docker",
		"br-",
		"veth",
		"virbr",
		"vboxnet",
		"vmnet",
		"cni",
		"flannel",
		"podman",
		"lxcbr",
		"lxdbr",
		"vethernet", // matched lowercased: vEthernet0 (Windows)
	}
)

// IfaceAddr pairs a network interface name with one of its active IPv4 addresses.
type IfaceAddr struct {
	Name string
	IP   net.IP
}

// IsVirtualInterface reports whether name belongs to a container, VM, or
// bridge interface whose addresses are unreachable from mobile/remote clients.
func IsVirtualInterface(name string) bool {
	lower := strings.ToLower(strings.TrimSpace(name))
	if lower == "" {
		return false
	}
	for _, prefix := range virtualInterfacePrefixes {
		if strings.HasPrefix(lower, prefix) {
			return true
		}
	}
	return false
}

// IsTailscaleInterface reports whether name looks like a Tailscale interface
// (tailscale0, tailscale1, utun4).
func IsTailscaleInterface(name string) bool {
	return tailscaleIfacePattern.MatchString(strings.TrimSpace(name))
}

// ClassifyHost classifies host, which may be an IPv4/IPv6 literal, a hostname,
// or a host with an optional port ("[::1]:8787"). ifaceName may be empty when
// the caller has no interface information.
func ClassifyHost(host, ifaceName string) HostKind {
	h := normalizeHost(host)
	if h == "" {
		return HostKindOther
	}
	if ip := net.ParseIP(h); ip != nil {
		if ip4 := ip.To4(); ip4 != nil {
			switch {
			case ip4.IsLoopback():
				return HostKindLoopback
			case tailscaleCGNAT.Contains(ip4):
				return HostKindTailscaleIP
			case ip4.IsPrivate():
				if IsVirtualInterface(ifaceName) {
					return HostKindVirtual
				}
				return HostKindLAN
			default:
				return HostKindOther
			}
		}
		if ip.IsLoopback() {
			return HostKindLoopback
		}
		return HostKindOther
	}
	if h == "localhost" || strings.HasSuffix(h, ".localhost") {
		return HostKindLoopback
	}
	if h == "ts.net" || strings.HasSuffix(h, ".ts.net") {
		return HostKindTailscaleDNS
	}
	return HostKindPublic
}

// IsCGNAT reports whether host is a bare IPv4 literal inside 100.64.0.0/10.
func IsCGNAT(host string) bool {
	h := normalizeHost(host)
	ip := net.ParseIP(h)
	if ip == nil {
		return false
	}
	ip4 := ip.To4()
	return ip4 != nil && tailscaleCGNAT.Contains(ip4)
}

// PairingRank orders hub-side candidates for the pairing URI. Lower is better;
// candidates with a rank above RankOther are excluded from the URI.
func PairingRank(k HostKind, explicit bool, tailscaleIface bool) int {
	if explicit {
		return RankExplicit
	}
	switch k {
	case HostKindPublic, HostKindTailscaleDNS:
		return RankExplicit
	case HostKindTailscaleIP:
		if tailscaleIface {
			return RankTailscale
		}
		return RankCGNAT
	case HostKindLAN:
		return RankLAN
	case HostKindOther:
		return RankOther
	case HostKindVirtual:
		return RankVirtual
	case HostKindLoopback:
		return RankLoopback
	default:
		return RankFallback
	}
}

// RoamingRank orders candidates on the client for roaming-safe persistence.
func RoamingRank(k HostKind) int {
	switch k {
	case HostKindPublic, HostKindTailscaleDNS:
		return RoamingRankPublic
	case HostKindTailscaleIP:
		return RoamingRankTailscale
	case HostKindLAN:
		return RoamingRankLAN
	case HostKindOther:
		return RoamingRankOther
	case HostKindVirtual:
		return RoamingRankVirtual
	case HostKindLoopback:
		return RoamingRankLoopback
	default:
		return RoamingRankOther
	}
}

// ClassifyNetworkZone classifies a client IP string (or host:port) into one of
// the four canonical security network zones: "loopback", "lan", "tailscale", or
// "public". Empty or unparseable inputs fail closed to "public".
func ClassifyNetworkZone(ip string) string {
	h := normalizeHost(ip)
	if h == "" {
		return NetworkZonePublic
	}
	if h == "localhost" || strings.HasSuffix(h, ".localhost") {
		return NetworkZoneLoopback
	}
	parsed := net.ParseIP(h)
	if parsed == nil {
		return NetworkZonePublic
	}
	if ip4 := parsed.To4(); ip4 != nil {
		switch {
		case ip4.IsLoopback():
			return NetworkZoneLoopback
		case tailscaleCGNAT.Contains(ip4):
			return NetworkZoneTailscale
		case ip4.IsPrivate():
			return NetworkZoneLAN
		default:
			return NetworkZonePublic
		}
	}
	switch {
	case parsed.IsLoopback():
		return NetworkZoneLoopback
	case tailscaleIPv6ULA.Contains(parsed):
		return NetworkZoneTailscale
	case parsed.IsPrivate():
		return NetworkZoneLAN
	default:
		return NetworkZonePublic
	}
}

func normalizeHost(host string) string {
	h := strings.TrimSpace(host)
	if h == "" {
		return ""
	}
	if strings.Contains(h, "://") {
		if u, err := url.Parse(h); err == nil && u.Host != "" {
			h = u.Host
		}
	}
	if hostPart, _, err := net.SplitHostPort(h); err == nil {
		h = hostPart
	} else {
		h = strings.TrimPrefix(h, "[")
		h = strings.TrimSuffix(h, "]")
	}
	if idx := strings.Index(h, "%"); idx >= 0 { // IPv6 zone
		h = h[:idx]
	}
	h = strings.TrimSuffix(h, ".")
	return strings.ToLower(h)
}

// DiscoverInterfaceAddrs enumerates active IPv4 interface addresses.
// Interfaces that are down, loopback, link-local, or multicast are skipped,
// and IPv6 is never returned. Addresses are deduplicated by IP in first-seen
// interface order.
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
// PairingRank: Tailscale interface addresses first, then plain LAN, then
// suspected carrier CGNAT, then other unicast IPs, and virtual interface
// addresses last.
func DiscoverLANIPs() []net.IP {
	type candidate struct {
		ip    net.IP
		iface string
		rank  int
		str   string
	}
	list := make([]candidate, 0, 8)
	for _, ia := range DiscoverInterfaceAddrs() {
		kind := ClassifyHost(ia.IP.String(), ia.Name)
		rank := PairingRank(kind, false, IsTailscaleInterface(ia.Name))
		list = append(list, candidate{ip: ia.IP, iface: ia.Name, rank: rank, str: ia.IP.String()})
	}
	sort.SliceStable(list, func(i, j int) bool {
		if list[i].rank != list[j].rank {
			return list[i].rank < list[j].rank
		}
		if list[i].iface != list[j].iface {
			return list[i].iface < list[j].iface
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
