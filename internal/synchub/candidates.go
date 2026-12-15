package synchub

import (
	"fmt"
	"net"
	"net/url"
	"sort"
	"strconv"
	"strings"

	"yunshu/internal/netclass"
)

// MaxPairingURLCandidates caps how many addresses fit in a pairing URI / QR
// code (design doc §4.4.2). Anything beyond this stays visible in
// HostStatus.URLCandidates but never enters the URI.
const MaxPairingURLCandidates = 4

// IfaceEnumerator enumerates local IPv4 interface addresses. It is injectable so
// tests can model Tailscale, plain LAN, virtual, and IPv6-only hosts without
// touching the real machine.
type IfaceEnumerator func() []IfaceAddr

// CandidateOptions describes one hub listen configuration for candidate
// discovery. All fields are plain values so the builder stays a pure function
// once Ifaces is injected.
type CandidateOptions struct {
	Scheme     string // "http" or "https"; anything else falls back to http
	Port       int    // 0/negative falls back to 8787
	PublicURL  string // explicit operator-provided public_url (always rank 0)
	BoundAddr  string // live listener address, e.g. "127.0.0.1:54321"
	ListenAddr string // configured listen address, e.g. ":8787"
	Ifaces     IfaceEnumerator
}

// BuildHubURLCandidates returns every distinct hub connection URL with its
// classification, rank, and pairing-URI eligibility, ordered by
// (Rank, Interface, URL).
//
// Rules (§4.4.2):
//   - an explicit public_url always takes rank 0;
//   - a listener bound to loopback exposes only the loopback origin (plus any
//     explicit public_url, e.g. behind `tailscale serve`);
//   - virtual interface addresses stay visible with InPairingURI=false;
//   - only IPv4 addresses are ever emitted.
func BuildHubURLCandidates(opts CandidateOptions) []HubURLCandidate {
	scheme := "http"
	if strings.EqualFold(strings.TrimSpace(opts.Scheme), "https") {
		scheme = "https"
	}
	port := opts.Port
	if port <= 0 {
		port = 8787
	}
	enumerate := opts.Ifaces
	if enumerate == nil {
		enumerate = DiscoverInterfaceAddrs
	}

	var out []HubURLCandidate
	index := make(map[string]int, 8)
	add := func(c HubURLCandidate) {
		if c.URL == "" {
			return
		}
		if i, ok := index[c.URL]; ok {
			if c.Rank < out[i].Rank {
				out[i] = c
			}
			return
		}
		index[c.URL] = len(out)
		out = append(out, c)
	}

	if pub := strings.TrimSpace(opts.PublicURL); pub != "" {
		add(newURLCandidate(pub, "", true))
	}

	host, listenPort, hasHost := resolveListenHostPort(opts.BoundAddr, opts.ListenAddr, port)
	if hasHost && isLoopbackHost(host) {
		add(newURLCandidate(fmt.Sprintf("%s://%s", scheme, net.JoinHostPort(host, strconv.Itoa(listenPort))), "", false))
	} else {
		for _, ia := range enumerate() {
			if ia.IP == nil {
				continue
			}
			ip4 := ia.IP.To4()
			if ip4 == nil { // IPv6 never becomes a candidate
				continue
			}
			add(newURLCandidate(fmt.Sprintf("%s://%s", scheme, net.JoinHostPort(ip4.String(), strconv.Itoa(listenPort))), ia.Name, false))
		}
	}
	if len(out) == 0 {
		add(newURLCandidate(fmt.Sprintf("%s://127.0.0.1:%d", scheme, port), "", false))
	}

	sortHubCandidates(out)
	return out
}

// PairingURLs projects candidates into the ordered `urls` array of the pairing
// payload: only InPairingURI entries, best rank first, at most
// MaxPairingURLCandidates.
func PairingURLs(candidates []HubURLCandidate) []string {
	sorted := make([]HubURLCandidate, len(candidates))
	copy(sorted, candidates)
	sortHubCandidates(sorted)
	urls := make([]string, 0, MaxPairingURLCandidates)
	for _, c := range sorted {
		if !c.InPairingURI {
			continue
		}
		urls = append(urls, c.URL)
		if len(urls) == MaxPairingURLCandidates {
			break
		}
	}
	return urls
}

func sortHubCandidates(candidates []HubURLCandidate) {
	sort.SliceStable(candidates, func(i, j int) bool {
		if candidates[i].Rank != candidates[j].Rank {
			return candidates[i].Rank < candidates[j].Rank
		}
		if candidates[i].Interface != candidates[j].Interface {
			return candidates[i].Interface < candidates[j].Interface
		}
		return candidates[i].URL < candidates[j].URL
	})
}

func newURLCandidate(rawURL, iface string, explicit bool) HubURLCandidate {
	normalized := normalizeCandidateURL(rawURL)
	host := candidateHost(normalized)
	kind := netclass.ClassifyHost(host, iface)
	rank := netclass.PairingRank(kind, explicit, netclass.IsTailscaleInterface(iface))
	secure := isSecureContextURL(normalized)
	candidate := HubURLCandidate{
		URL:           normalized,
		Kind:          string(kind),
		Interface:     iface,
		Rank:          rank,
		InPairingURI:  kind != netclass.KindVirtual,
		SecureContext: secure,
	}
	if rank <= netclass.RankCGNAT {
		candidate.RecommendedFor = []string{"native"}
		if secure {
			candidate.RecommendedFor = append(candidate.RecommendedFor, "pwa")
		}
	}
	switch {
	case kind == netclass.KindVirtual:
		candidate.Note = "虚拟网卡，已从二维码中排除"
	case rank == netclass.RankCGNAT:
		candidate.Note = "疑似运营商 CGNAT"
	}
	return candidate
}

func normalizeCandidateURL(raw string) string {
	return strings.TrimRight(strings.TrimSpace(raw), "/")
}

func candidateHost(rawURL string) string {
	u, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil || u.Host == "" {
		return strings.Trim(strings.TrimSpace(rawURL), "[]")
	}
	return u.Hostname()
}

// isSecureContextURL reports whether the URL is https on a non-bare-IP host,
// which is what makes the browser treat a PWA as a secure context.
func isSecureContextURL(rawURL string) bool {
	u, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil || !strings.EqualFold(u.Scheme, "https") {
		return false
	}
	host := u.Hostname()
	if host == "" {
		return false
	}
	return net.ParseIP(host) == nil
}

func resolveListenHostPort(boundAddr, listenAddr string, fallbackPort int) (string, int, bool) {
	for _, addr := range []string{boundAddr, listenAddr} {
		addr = strings.TrimSpace(addr)
		if addr == "" {
			continue
		}
		host, portStr, err := net.SplitHostPort(addr)
		if err != nil {
			continue
		}
		port := fallbackPort
		if p, perr := strconv.Atoi(portStr); perr == nil && p > 0 {
			port = p
		}
		host = strings.Trim(host, "[]")
		return host, port, host != ""
	}
	return "", fallbackPort, false
}

func isLoopbackHost(host string) bool {
	h := strings.TrimSpace(host)
	if h == "" {
		return false
	}
	if strings.EqualFold(h, "localhost") {
		return true
	}
	ip := net.ParseIP(strings.Trim(h, "[]"))
	return ip != nil && ip.IsLoopback()
}
