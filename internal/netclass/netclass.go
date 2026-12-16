// Package netclass classifies hub host addresses and ranks connection
// candidates for pairing and roaming selection.
//
// It is a pure-function package: it never touches global state, clocks, or the
// network, so both internal/synchub (hub side) and internal/syncclient (client
// side) can share exactly one ranking policy. See
// docs/design-mobile-sync-widgets-v2.md §4.4.1.
package netclass

import (
	"net"
	"net/url"
	"regexp"
	"strings"
)

// Kind is the classification of a hub address.
type Kind string

const (
	// KindPublic is an explicitly configured public URL whose host is neither
	// RFC 1918 private nor CGNAT.
	KindPublic Kind = "public"
	// KindTailscaleDNS is a host ending in .ts.net.
	KindTailscaleDNS Kind = "tailscale_dns"
	// KindTailscaleIP is an IPv4 address inside 100.64.0.0/10.
	KindTailscaleIP Kind = "tailscale_ip"
	// KindLAN is an RFC 1918 address on a non-virtual interface.
	KindLAN Kind = "lan"
	// KindVirtual is an RFC 1918 address on a virtual interface (docker0, br-*,
	// veth*, virbr*, vboxnet*, vmnet*, cni*, flannel*, podman*, lxcbr*,
	// lxdbr*, vEthernet*). These are unreachable from phones and are excluded
	// from pairing URIs.
	KindVirtual Kind = "lan_virtual"
	// KindLoopback is 127.0.0.0/8, ::1, or a localhost hostname.
	KindLoopback Kind = "loopback"
	// KindOther is any other unicast address (public IPs, IPv6, unknown hosts).
	KindOther Kind = "other"
)

// Pairing ranks. Lower is better. Ranks above RankOther are never part of the
// pairing URI; they still need a stable value so the UI can sort "ignored"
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

// Roaming ranks used by the client to persist a single best hub URL.
const (
	RoamingRankPublic    = 0
	RoamingRankTailscale = 1
	RoamingRankLAN       = 2
	RoamingRankOther     = 3
	RoamingRankVirtual   = 8
	RoamingRankLoopback  = 9
)

var (
	cgnatNet = &net.IPNet{IP: net.IPv4(100, 64, 0, 0), Mask: net.CIDRMask(10, 32)}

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

// IsVirtualInterface reports whether name belongs to a container, VM, or
// bridge interface whose addresses are unreachable from a phone.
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
// the caller has no interface information (client side).
func ClassifyHost(host, ifaceName string) Kind {
	h := normalizeHost(host)
	if h == "" {
		return KindOther
	}
	if ip := net.ParseIP(h); ip != nil {
		if ip4 := ip.To4(); ip4 != nil {
			switch {
			case ip4.IsLoopback():
				return KindLoopback
			case cgnatNet.Contains(ip4):
				return KindTailscaleIP
			case ip4.IsPrivate():
				if IsVirtualInterface(ifaceName) {
					return KindVirtual
				}
				return KindLAN
			default:
				return KindOther
			}
		}
		// IPv6: loopback only, everything else stays unclassified. IPv6 is never
		// emitted as a hub candidate (§4.4.1).
		if ip.IsLoopback() {
			return KindLoopback
		}
		return KindOther
	}
	if h == "localhost" || strings.HasSuffix(h, ".localhost") {
		return KindLoopback
	}
	if h == "ts.net" || strings.HasSuffix(h, ".ts.net") {
		return KindTailscaleDNS
	}
	return KindPublic
}

// IsCGNAT reports whether host is a bare IPv4 literal inside 100.64.0.0/10.
func IsCGNAT(host string) bool {
	h := normalizeHost(host)
	ip := net.ParseIP(h)
	if ip == nil {
		return false
	}
	ip4 := ip.To4()
	return ip4 != nil && cgnatNet.Contains(ip4)
}

// PairingRank orders hub-side candidates for the pairing URI. Lower is better;
// candidates with a rank above RankOther are excluded from the URI.
//
// explicit marks an operator-configured public_url, which always wins the first
// slot regardless of how its host is classified. tailscaleIface marks a
// 100.64/10 address that sits on a Tailscale interface: without that evidence
// it is probably carrier-grade NAT and ranks below LAN.
func PairingRank(k Kind, explicit bool, tailscaleIface bool) int {
	if explicit {
		return RankExplicit
	}
	switch k {
	case KindPublic, KindTailscaleDNS:
		return RankExplicit
	case KindTailscaleIP:
		if tailscaleIface {
			return RankTailscale
		}
		return RankCGNAT
	case KindLAN:
		return RankLAN
	case KindOther:
		return RankOther
	case KindVirtual:
		return RankVirtual
	case KindLoopback:
		return RankLoopback
	default:
		return RankFallback
	}
}

// RoamingRank orders candidates on the client for roaming-safe persistence:
// public and Tailscale DNS first, then Tailscale IP, then LAN, then anything
// else. Virtual and loopback addresses are last-resort only.
func RoamingRank(k Kind) int {
	switch k {
	case KindPublic, KindTailscaleDNS:
		return RoamingRankPublic
	case KindTailscaleIP:
		return RoamingRankTailscale
	case KindLAN:
		return RoamingRankLAN
	case KindOther:
		return RoamingRankOther
	case KindVirtual:
		return RoamingRankVirtual
	case KindLoopback:
		return RoamingRankLoopback
	default:
		return RoamingRankOther
	}
}

// normalizeHost turns any accepted host form into a lowercase bare host.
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
