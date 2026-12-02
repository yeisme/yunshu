package importsvc

import (
	"bytes"
	"encoding/base64"
	"image"
	"image/color"
	"image/png"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestParseReceiptTextLines(t *testing.T) {
	t.Run("chinese receipt with discount prefers actual paid and exact minor", func(t *testing.T) {
		lines := []string{
			"欢迎光临",
			"盒马鲜生（上海世纪大道店）",
			"订单号：HM20261128001",
			"2026年11月28日 18:45:12",
			"澳洲肥牛卷 x2  ¥68.00",
			"有机蔬菜      ¥32.00",
			"合计          ¥100.00",
			"优惠          -¥11.15",
			"实付          ￥88.85",
			"谢谢惠顾",
		}
		res := ParseReceiptTextLines(lines)
		if !res.Supported || res.Engine != "apple-vision" {
			t.Fatalf("unexpected engine metadata: %+v", res)
		}
		if res.AmountMinor == nil || *res.AmountMinor != 8885 {
			t.Fatalf("amount_minor = %v, want 8885", res.AmountMinor)
		}
		if res.Currency != "CNY" {
			t.Fatalf("currency = %q, want CNY", res.Currency)
		}
		if res.MerchantName != "盒马鲜生（上海世纪大道店）" {
			t.Fatalf("merchant = %q", res.MerchantName)
		}
		if res.OccurredDate != "2026-11-28" {
			t.Fatalf("occurred_date = %q, want 2026-11-28", res.OccurredDate)
		}
		if len(res.Warnings) != 0 {
			t.Fatalf("unexpected warnings: %+v", res.Warnings)
		}
	})

	t.Run("english us receipt with comma grouping and subtotal vs total", func(t *testing.T) {
		lines := []string{
			"RECEIPT",
			"Apple Fifth Avenue",
			"Date: 11/28/2026",
			"Subtotal $1,150.00",
			"Tax $84.50",
			"Total $1,234.50",
		}
		res := ParseReceiptTextLines(lines)
		if res.AmountMinor == nil || *res.AmountMinor != 123450 {
			t.Fatalf("amount_minor = %v, want 123450", res.AmountMinor)
		}
		if res.Currency != "USD" {
			t.Fatalf("currency = %q, want USD", res.Currency)
		}
		if res.MerchantName != "Apple Fifth Avenue" {
			t.Fatalf("merchant = %q", res.MerchantName)
		}
		if res.OccurredDate != "2026-11-28" {
			t.Fatalf("occurred_date = %q", res.OccurredDate)
		}
	})

	t.Run("two-column split total label and euro amount", func(t *testing.T) {
		lines := []string{
			"Boulangerie Paris",
			"2026/11/05",
			"Total",
			"€19.95",
		}
		res := ParseReceiptTextLines(lines)
		if res.AmountMinor == nil || *res.AmountMinor != 1995 || res.Currency != "EUR" || res.OccurredDate != "2026-11-05" {
			t.Fatalf("unexpected split-line result: %+v", res)
		}
	})

	t.Run("gbp hkd and zero-decimal jpy", func(t *testing.T) {
		gbp := ParseReceiptTextLines([]string{"Pret A Manger", "2026-11-20", "Amount Due £12.34"})
		if gbp.AmountMinor == nil || *gbp.AmountMinor != 1234 || gbp.Currency != "GBP" {
			t.Fatalf("gbp mismatch: %+v", gbp)
		}

		hkd := ParseReceiptTextLines([]string{"Tai Hing", "2026-11-20", "Total HK$128.50"})
		if hkd.AmountMinor == nil || *hkd.AmountMinor != 12850 || hkd.Currency != "HKD" {
			t.Fatalf("hkd mismatch: %+v", hkd)
		}

		jpy := ParseReceiptTextLines([]string{"Lawson Tokyo", "2026-11-20", "合計 JP¥1,280"})
		if jpy.AmountMinor == nil || *jpy.AmountMinor != 1280 || jpy.Currency != "JPY" {
			t.Fatalf("jpy mismatch: %+v", jpy)
		}
	})

	t.Run("ambiguous currency and missing fields", func(t *testing.T) {
		ambig := ParseReceiptTextLines([]string{"Corner Cafe", "Total 45.00"})
		if ambig.AmountMinor == nil || *ambig.AmountMinor != 4500 || ambig.Currency != "" {
			t.Fatalf("ambig mismatch: %+v", ambig)
		}
		if len(ambig.Warnings) < 2 {
			t.Fatalf("expected missing currency/date warnings, got %+v", ambig.Warnings)
		}

		invalidDate := ParseReceiptTextLines([]string{"2026-02-30", "123456789"})
		if invalidDate.OccurredDate != "" || invalidDate.AmountMinor != nil {
			t.Fatalf("invalid date/id should not match: %+v", invalidDate)
		}

		empty := ParseReceiptTextLines([]string{"   ", "\n"})
		if empty.AmountMinor != nil || len(empty.Warnings) == 0 {
			t.Fatalf("empty lines mismatch: %+v", empty)
		}
	})
}

func TestParseDecimalToMinorZeroFloatPrecision(t *testing.T) {
	cases := []struct {
		raw      string
		currency string
		want     int64
		ok       bool
	}{
		{"88.85", "CNY", 8885, true},
		{"1,234.50", "USD", 123450, true},
		{"0.01", "CNY", 1, true},
		{"19.9", "EUR", 1990, true},
		{"1,280", "JPY", 1280, true},
		{"1280.00", "JPY", 1280, true},
		{"12.50", "JPY", 0, false},
		{"12.345", "CNY", 0, false},
		{"", "CNY", 0, false},
		{"abc", "CNY", 0, false},
	}
	for _, tc := range cases {
		got, ok := parseDecimalToMinor(tc.raw, tc.currency)
		if ok != tc.ok || (ok && got != tc.want) {
			t.Fatalf("parseDecimalToMinor(%q, %q) = (%d, %v), want (%d, %v)", tc.raw, tc.currency, got, ok, tc.want, tc.ok)
		}
	}
}

func TestRecognizeReceiptNegativeInputs(t *testing.T) {
	imp := NewImporter(nil)

	if res, err := imp.RecognizeReceiptBase64("!!!not-base64!!!"); runtime.GOOS == "darwin" {
		if err == nil {
			t.Fatalf("expected error for invalid base64, got %+v", res)
		}
	}
	if res, err := imp.RecognizeReceiptBase64("data:text/plain;base64," + base64.StdEncoding.EncodeToString([]byte("hello"))); runtime.GOOS == "darwin" {
		if err == nil {
			t.Fatalf("expected error for non-image data URL, got %+v", res)
		}
	}
	if res, err := imp.RecognizeReceiptBase64(base64.StdEncoding.EncodeToString([]byte("not a png file"))); runtime.GOOS == "darwin" {
		if err == nil {
			t.Fatalf("expected error for non-image bytes, got %+v", res)
		}
	}
	if _, err := imp.RecognizeReceiptFile(filepath.Join(t.TempDir(), "missing.png")); runtime.GOOS == "darwin" {
		if err == nil {
			t.Fatal("expected error for missing file")
		}
	}
}

// 5x7 crisp bitmap font glyphs for macOS Vision runtime PNG test.
var receiptGlyphs = map[rune][7]string{
	' ': {"00000", "00000", "00000", "00000", "00000", "00000", "00000"},
	'.': {"00000", "00000", "00000", "00000", "00000", "01100", "01100"},
	'-': {"00000", "00000", "00000", "11111", "00000", "00000", "00000"},
	'$': {"00100", "01111", "10100", "01110", "00101", "11110", "00100"},
	'0': {"01110", "10001", "10011", "10101", "11001", "10001", "01110"},
	'1': {"00100", "01100", "00100", "00100", "00100", "00100", "01110"},
	'2': {"01110", "10001", "00001", "00110", "01000", "10000", "11111"},
	'3': {"11110", "00001", "00001", "01110", "00001", "00001", "11110"},
	'4': {"00010", "00110", "01010", "10010", "11111", "00010", "00010"},
	'5': {"11111", "10000", "11110", "00001", "00001", "10001", "01110"},
	'6': {"01110", "10000", "10000", "11110", "10001", "10001", "01110"},
	'7': {"11111", "00001", "00010", "00100", "01000", "01000", "01000"},
	'8': {"01110", "10001", "10001", "01110", "10001", "10001", "01110"},
	'9': {"01110", "10001", "10001", "01111", "00001", "00001", "01110"},
	'A': {"01110", "10001", "10001", "11111", "10001", "10001", "10001"},
	'B': {"11110", "10001", "10001", "11110", "10001", "10001", "11110"},
	'C': {"01110", "10001", "10000", "10000", "10000", "10001", "01110"},
	'D': {"11110", "10001", "10001", "10001", "10001", "10001", "11110"},
	'E': {"11111", "10000", "10000", "11110", "10000", "10000", "11111"},
	'F': {"11111", "10000", "10000", "11110", "10000", "10000", "10000"},
	'I': {"01110", "00100", "00100", "00100", "00100", "00100", "01110"},
	'L': {"10000", "10000", "10000", "10000", "10000", "10000", "11111"},
	'O': {"01110", "10001", "10001", "10001", "10001", "10001", "01110"},
	'S': {"01111", "10000", "10000", "01110", "00001", "00001", "11110"},
	'T': {"11111", "00100", "00100", "00100", "00100", "00100", "00100"},
	'U': {"10001", "10001", "10001", "10001", "10001", "10001", "01110"},
}

func renderReceiptPNG(lines []string) ([]byte, error) {
	const scale = 6
	const charW = 6 * scale
	const lineH = 12 * scale
	const pad = 48

	maxCols := 0
	for _, l := range lines {
		if len(l) > maxCols {
			maxCols = len(l)
		}
	}
	w := pad*2 + maxCols*charW
	h := pad*2 + len(lines)*lineH
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	white := color.RGBA{255, 255, 255, 255}
	black := color.RGBA{0, 0, 0, 255}
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			img.SetRGBA(x, y, white)
		}
	}

	for li, line := range lines {
		y0 := pad + li*lineH
		for ci, ch := range line {
			glyph, ok := receiptGlyphs[ch]
			if !ok {
				continue
			}
			x0 := pad + ci*charW
			for gy, row := range glyph {
				for gx, px := range row {
					if px != '1' {
						continue
					}
					for sy := 0; sy < scale; sy++ {
						for sx := 0; sx < scale; sx++ {
							img.SetRGBA(x0+gx*scale+sx, y0+gy*scale+sy, black)
						}
					}
				}
			}
		}
	}

	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

func TestAppleVisionOCRRuntimeOnDarwin(t *testing.T) {
	if runtime.GOOS != "darwin" {
		t.Skip("Apple Vision OCR runtime test requires macOS")
	}
	if _, err := os.Stat("/usr/bin/swiftc"); err != nil {
		if _, err2 := os.Stat("/usr/bin/swift"); err2 != nil {
			t.Skip("Swift toolchain unavailable")
		}
	}

	pngBytes, err := renderReceiptPNG([]string{
		"BLUE CAFE",
		"2026-11-28",
		"TOTAL USD 42.50",
	})
	if err != nil {
		t.Fatal(err)
	}

	imp := NewImporter(nil)
	dataURL := "data:image/png;base64," + base64.StdEncoding.EncodeToString(pngBytes)
	res, err := imp.RecognizeReceiptBase64(dataURL)
	if err != nil {
		t.Fatalf("RecognizeReceiptBase64 failed: %v", err)
	}
	if !res.Supported || res.Engine != "apple-vision" {
		t.Fatalf("unexpected Vision engine result: %+v", res)
	}
	if len(res.Lines) == 0 || !strings.Contains(strings.ToUpper(res.RawText), "42.50") {
		t.Fatalf("Vision did not recognize expected receipt text: %+v", res)
	}
	if res.AmountMinor == nil || *res.AmountMinor != 4250 {
		t.Fatalf("amount_minor = %v, want 4250 (raw=%q lines=%v)", res.AmountMinor, res.RawText, res.Lines)
	}
	if res.Currency != "USD" {
		t.Fatalf("currency = %q, want USD (raw=%q)", res.Currency, res.RawText)
	}
	if res.OccurredDate != "2026-11-28" {
		t.Fatalf("occurred_date = %q, want 2026-11-28 (raw=%q)", res.OccurredDate, res.RawText)
	}
}
