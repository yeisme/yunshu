package synchub

import (
	"encoding/base64"
	"encoding/json"
	"strings"
	"testing"
)

func TestPairingURIRoundtripAndQRRendering(t *testing.T) {
	p := PairingPayload{
		V:          2,
		HubID:      "hub_0123456789abcdef",
		HubName:    "MacBook Pro · 云枢",
		URLs:       []string{"https://192.168.1.10:8787", "https://100.64.1.5:8787"},
		CertFP:     "sha256:" + strings.Repeat("a", 64),
		WebEnabled: true,
		IssuedAt:   "2026-12-10T09:00:00+08:00",
	}

	uri, err := EncodePairingURI(p)
	if err != nil {
		t.Fatalf("EncodePairingURI: %v", err)
	}
	if !strings.HasPrefix(uri, "yunshu-sync://v2?data=") {
		t.Fatalf("unexpected pairing URI prefix: %s", uri)
	}

	decoded, err := DecodePairingURI(uri)
	if err != nil {
		t.Fatalf("DecodePairingURI: %v", err)
	}
	if decoded.V != 2 || decoded.HubID != p.HubID || decoded.HubName != p.HubName || !decoded.WebEnabled || decoded.CertFP != p.CertFP {
		t.Fatalf("decoded mismatch: %+v", decoded)
	}
	if len(decoded.URLs) != 2 || decoded.URLs[0] != p.URLs[0] || decoded.URLs[1] != p.URLs[1] {
		t.Fatalf("decoded URLs mismatch: %+v", decoded.URLs)
	}

	// Verify QR matrix structural invariants (size = 17 + 4*v, 7x7 finder patterns at 3 corners, timing patterns, dark module).
	matrix, err := EncodeQRMatrix(uri)
	if err != nil {
		t.Fatalf("EncodeQRMatrix: %v", err)
	}
	n := len(matrix)
	if n < 21 || (n-17)%4 != 0 {
		t.Fatalf("invalid QR matrix dimension %d", n)
	}
	for _, row := range matrix {
		if len(row) != n {
			t.Fatalf("non-square QR matrix: row len %d != %d", len(row), n)
		}
	}
	assertFinderAt := func(r0, c0 int) {
		t.Helper()
		for dr := 0; dr < 7; dr++ {
			for dc := 0; dc < 7; dc++ {
				want := dr == 0 || dr == 6 || dc == 0 || dc == 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4)
				if matrix[r0+dr][c0+dc] != want {
					t.Fatalf("finder mismatch at (%d,%d)+(%d,%d): got %v want %v", r0, c0, dr, dc, matrix[r0+dr][c0+dc], want)
				}
			}
		}
	}
	assertFinderAt(0, 0)
	assertFinderAt(0, n-7)
	assertFinderAt(n-7, 0)
	if !matrix[n-8][8] {
		t.Fatalf("dark module at (%d, 8) must be true", n-8)
	}

	svg, err := RenderQRSVG(uri)
	if err != nil {
		t.Fatalf("RenderQRSVG: %v", err)
	}
	if !strings.HasPrefix(svg, "<svg ") || !strings.Contains(svg, "<path d=\"M") || !strings.HasSuffix(svg, "</svg>") {
		t.Fatalf("invalid SVG QR output: %s", svg)
	}

	ascii, err := RenderQRASCII(uri)
	if err != nil {
		t.Fatalf("RenderQRASCII: %v", err)
	}
	if !strings.ContainsAny(ascii, "█▀▄") {
		t.Fatalf("expected UTF-8 half-block QR glyphs, got %q", ascii)
	}

	// Test Version 1..15 range with small and large payloads.
	for _, sample := range []string{"hello", strings.Repeat("A", 300)} {
		m, err := EncodeQRMatrix(sample)
		if err != nil || len(m) < 21 {
			t.Fatalf("EncodeQRMatrix(%d bytes) failed: len=%d err=%v", len(sample), len(m), err)
		}
	}
}

func TestPairingURINegativeValidation(t *testing.T) {
	valid := PairingPayload{
		V:        2,
		HubID:    "hub_abc",
		HubName:  "Test",
		URLs:     []string{"https://192.168.1.5:8787"},
		IssuedAt: "2026-12-10T09:00:00+08:00",
	}

	makeURI := func(raw any) string {
		b, _ := json.Marshal(raw)
		return "yunshu-sync://v2?data=" + base64.RawURLEncoding.EncodeToString(b)
	}

	cases := []struct {
		name string
		uri  string
	}{
		{"userinfo_in_url", func() string {
			p := valid
			p.URLs = []string{"http://user:pass@192.168.1.5:8787"}
			return makeURI(p)
		}()},
		{"query_in_url", func() string {
			p := valid
			p.URLs = []string{"https://192.168.1.5:8787?token=secret"}
			return makeURI(p)
		}()},
		{"fragment_in_url", func() string {
			p := valid
			p.URLs = []string{"https://192.168.1.5:8787#frag"}
			return makeURI(p)
		}()},
		{"bad_cert_fp", func() string {
			p := valid
			p.CertFP = "sha256:NOTHEX"
			return makeURI(p)
		}()},
		{"unsupported_v1", func() string {
			p := valid
			p.V = 1
			return makeURI(p)
		}()},
		{"unsupported_v3", func() string {
			p := valid
			p.V = 3
			return makeURI(p)
		}()},
		{"missing_hub_id", func() string {
			p := valid
			p.HubID = ""
			return makeURI(p)
		}()},
		{"empty_urls", func() string {
			p := valid
			p.URLs = nil
			return makeURI(p)
		}()},
		{"unknown_json_field", makeURI(map[string]any{
			"v": 2, "hub_id": "hub_1", "urls": []string{"https://127.0.0.1:8787"}, "secret_token": "leak",
		})},
		{"wrong_scheme", "http://v2?data=e30"},
		{"fragment_on_outer_uri", makeURI(valid) + "#leak"},
		{"extra_query_param", makeURI(valid) + "&token=123"},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := DecodePairingURI(tc.uri); err == nil {
				t.Fatalf("expected DecodePairingURI to reject %s (%s)", tc.name, tc.uri)
			}
		})
	}

	if _, err := EncodePairingURI(PairingPayload{V: 2, HubID: "h", URLs: []string{"https://user:pw@host:8787"}}); err == nil {
		t.Fatal("expected EncodePairingURI to reject userinfo URL")
	}
}
