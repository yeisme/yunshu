package netclass

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

const vectorsPath = "../../testdata/sync/hub_url_vectors.json"

type classifyVector struct {
	Host  string `json:"host"`
	Iface string `json:"iface"`
	Want  string `json:"want"`
}

type pairingRankVector struct {
	Kind           string `json:"kind"`
	Explicit       bool   `json:"explicit"`
	TailscaleIface bool   `json:"tailscale_iface"`
	Want           int    `json:"want"`
}

type roamingRankVector struct {
	Kind string `json:"kind"`
	Want int    `json:"want"`
}

type vectorFile struct {
	Classify    []classifyVector    `json:"classify"`
	PairingRank []pairingRankVector `json:"pairing_rank"`
	RoamingRank []roamingRankVector `json:"roaming_rank"`
}

func loadVectors(t *testing.T) vectorFile {
	t.Helper()
	raw, err := os.ReadFile(filepath.FromSlash(vectorsPath))
	if err != nil {
		t.Fatalf("read %s: %v", vectorsPath, err)
	}
	var file vectorFile
	if err := json.Unmarshal(raw, &file); err != nil {
		t.Fatalf("decode %s: %v", vectorsPath, err)
	}
	if len(file.Classify) == 0 || len(file.PairingRank) == 0 || len(file.RoamingRank) == 0 {
		t.Fatalf("%s must define classify, pairing_rank and roaming_rank vectors", vectorsPath)
	}
	return file
}

func TestNetclassClassifyVectors(t *testing.T) {
	file := loadVectors(t)
	for _, v := range file.Classify {
		v := v
		name := v.Host + "|" + v.Iface
		t.Run(name, func(t *testing.T) {
			got := ClassifyHost(v.Host, v.Iface)
			if string(got) != v.Want {
				t.Fatalf("ClassifyHost(%q, %q) = %q, want %q", v.Host, v.Iface, got, v.Want)
			}
		})
	}
}

func TestNetclassPairingAndRoamingRankVectors(t *testing.T) {
	file := loadVectors(t)
	for _, v := range file.PairingRank {
		v := v
		t.Run("pairing/"+v.Kind, func(t *testing.T) {
			got := PairingRank(Kind(v.Kind), v.Explicit, v.TailscaleIface)
			if got != v.Want {
				t.Fatalf("PairingRank(%q, explicit=%v, tailscaleIface=%v) = %d, want %d",
					v.Kind, v.Explicit, v.TailscaleIface, got, v.Want)
			}
		})
	}
	for _, v := range file.RoamingRank {
		v := v
		t.Run("roaming/"+v.Kind, func(t *testing.T) {
			got := RoamingRank(Kind(v.Kind))
			if got != v.Want {
				t.Fatalf("RoamingRank(%q) = %d, want %d", v.Kind, got, v.Want)
			}
		})
	}
}

// TestNetclassVectorMandatedCases pins the vectors required by
// docs/design-mobile-sync-widgets-v2.md §4.4.1 so Land 6 can depend on them even
// if someone rewrites the JSON file.
func TestNetclassVectorMandatedCases(t *testing.T) {
	file := loadVectors(t)
	found := map[string]string{}
	for _, v := range file.Classify {
		found[v.Host+"|"+v.Iface] = v.Want
	}
	required := map[string]string{
		"192.168.1.5|en0":              "lan",
		"172.17.0.1|docker0":           "lan_virtual",
		"100.101.102.103|utun4":        "tailscale_ip",
		"100.101.102.103|":             "tailscale_ip",
		"mac.tailnet-1234.ts.net|":     "tailscale_dns",
		"yunshu.example.com|":          "public",
		"127.0.0.1|":                   "loopback",
		"8.8.8.8|en0":                  "other",
		"MAC.TAILNET.TS.NET|":          "tailscale_dns",
		"[::1]:8787|":                  "loopback",
		"2001:db8::1|en0":              "other",
		"100.64.0.1|en0":               "tailscale_ip",
		"192.168.64.1|vEthernet (WSL)": "lan_virtual",
	}
	for key, want := range required {
		got, ok := found[key]
		if !ok {
			t.Fatalf("vectors file is missing mandated case %q", key)
		}
		if got != want {
			t.Fatalf("mandated case %q = %q, want %q", key, got, want)
		}
	}
}

func TestNetclassInterfacePredicates(t *testing.T) {
	tailscale := map[string]bool{
		"tailscale0": true,
		"tailscale":  true,
		"tailscale1": true,
		"utun4":      true,
		"utun":       false,
		"en0":        false,
		"":           false,
		"docker0":    false,
	}
	for name, want := range tailscale {
		if got := IsTailscaleInterface(name); got != want {
			t.Fatalf("IsTailscaleInterface(%q) = %v, want %v", name, got, want)
		}
	}

	virtual := map[string]bool{
		"docker0":         true,
		"br-1a2b3c":       true,
		"br0":             false,
		"veth9f8e7d":      true,
		"virbr0":          true,
		"vboxnet0":        true,
		"vmnet1":          true,
		"cni0":            true,
		"flannel.1":       true,
		"podman0":         true,
		"lxcbr0":          true,
		"lxdbr0":          true,
		"vEthernet (WSL)": true,
		"en0":             false,
		"utun4":           false,
		"":                false,
	}
	for name, want := range virtual {
		if got := IsVirtualInterface(name); got != want {
			t.Fatalf("IsVirtualInterface(%q) = %v, want %v", name, got, want)
		}
	}
}

func TestNetclassIsCGNATAndLoopbackPrecedence(t *testing.T) {
	cases := []struct {
		host     string
		wantCG   bool
		wantKind Kind
	}{
		{"100.64.0.0", true, KindTailscaleIP},
		{"100.127.255.255", true, KindTailscaleIP},
		{"100.128.0.0", false, KindOther},
		{"100.63.255.255", false, KindOther},
		{"[100.64.1.5]:8787", true, KindTailscaleIP},
		{"192.168.1.5", false, KindLAN},
	}
	for _, c := range cases {
		if got := IsCGNAT(c.host); got != c.wantCG {
			t.Fatalf("IsCGNAT(%q) = %v, want %v", c.host, got, c.wantCG)
		}
		if got := ClassifyHost(c.host, ""); got != c.wantKind {
			t.Fatalf("ClassifyHost(%q) = %q, want %q", c.host, got, c.wantKind)
		}
	}
	if ClassifyHost("100.64.0.1", "docker0") != KindTailscaleIP {
		t.Fatal("CGNAT addresses must stay tailscale_ip even on virtual interfaces")
	}
	if ClassifyHost("192.168.1.5", "lo0") != KindLAN {
		t.Fatal("loopback detection must use the address, not the interface name")
	}
}

func TestNetclassExplicitPublicURLBeatsClassification(t *testing.T) {
	// An operator may expose the hub through tailscale serve or a reverse proxy
	// on a LAN address; explicit public_url always takes slot 0.
	for _, host := range []string{"https://mac.tailnet.ts.net", "https://yunshu.example.com", "https://192.168.1.5:8787"} {
		kind := ClassifyHost(host, "")
		if got := PairingRank(kind, true, IsTailscaleInterface("en0")); got != RankExplicit {
			t.Fatalf("explicit %q must rank %d, got %d", host, RankExplicit, got)
		}
	}
}
