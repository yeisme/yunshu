package desktop

import (
	"bytes"
	"encoding/base64"
	"fmt"
	"image/png"
	"runtime"
	"strings"
	"testing"

	"yunshu/internal/app"
)

func TestAnnualReviewDatasetSwitch(t *testing.T) {
	svc, rt, _ := newTestService(t, openTestStore(t))
	real, err := svc.AnnualReview(2026)
	if err != nil || real.ActiveMonths != 0 || len(real.MonthlySeries) != 12 {
		t.Fatalf("real report: %+v, %v", real, err)
	}
	rt.setDataset(DatasetDemo)
	rt.setStore(nil, nil)
	demo, err := svc.AnnualReview(2026)
	if err != nil || len(demo.MonthlySeries) != 12 || demo.ActiveMonths != 11 || demo.TotalIncomeMinor <= 0 || demo.TotalExpenseMinor <= 0 || len(demo.TopMerchants) != 10 || len(demo.TopCategories) != 10 || !strings.Contains(demo.Markdown, "演示账本") {
		t.Fatalf("demo report: %+v, %v", demo, err)
	}
	if _, err := svc.AnnualReview(10000); err == nil {
		t.Fatal("invalid demo year accepted")
	}
}

func TestExportAnnualReviewPNG(t *testing.T) {
	if runtime.GOOS != "darwin" {
		t.Skip("the offline PNG rasterizer requires macOS")
	}
	svc, rt, _ := newTestService(t, openTestStore(t))
	rt.setClock(testAsOf.AddDate(3, 0, 0))
	light, err := svc.ExportAnnualReviewPNG(0, "")
	if err != nil {
		t.Fatal(err)
	}
	requireAnnualReviewPNG(t, light, 2029, "light")
	dark, err := svc.ExportAnnualReviewPNG(2029, "  DaRk  ")
	if err != nil {
		t.Fatal(err)
	}
	requireAnnualReviewPNG(t, dark, 2029, "dark")
	if light.DataBase64 == dark.DataBase64 {
		t.Error("light and dark themes produced the same image")
	}

	rt.setDataset(DatasetDemo)
	rt.setStore(nil, nil)
	demo, err := svc.ExportAnnualReviewPNG(2026, "light")
	if err != nil {
		t.Fatal(err)
	}
	requireAnnualReviewPNG(t, demo, 2026, "light")
	if demo.Height <= light.Height {
		t.Error("expected the demo category rows to make the chart taller than the empty real report")
	}
}

func requireAnnualReviewPNG(t *testing.T, got AnnualReviewPNGExport, year int, theme string) {
	t.Helper()
	wantFile := fmt.Sprintf("yunshu-annual-review-%d-%s.png", year, theme)
	if got.Year != year || got.Theme != theme || got.Filename != wantFile || got.MimeType != "image/png" {
		t.Fatalf("unexpected export metadata: year=%d theme=%q filename=%q MIME=%q", got.Year, got.Theme, got.Filename, got.MimeType)
	}
	data, err := base64.StdEncoding.DecodeString(got.DataBase64)
	if err != nil {
		t.Fatal(err)
	}
	if got.ByteSize != len(data) || len(data) <= 1000 || !bytes.HasPrefix(data, []byte("\x89PNG\r\n\x1a\n")) {
		t.Fatalf("invalid PNG: byte_size=%d, decoded bytes=%d", got.ByteSize, len(data))
	}
	img, err := png.Decode(bytes.NewReader(data))
	if err != nil {
		t.Fatal(err)
	}
	if got.Width <= 0 || got.Height <= 0 || got.Width != img.Bounds().Dx() || got.Height != img.Bounds().Dy() {
		t.Fatalf("export dimensions %dx%d do not match PNG bounds %v", got.Width, got.Height, img.Bounds())
	}
}

func TestExportAnnualReviewPNGInvalidArguments(t *testing.T) {
	svc, rt, _ := newTestService(t, nil)
	for _, dataset := range []string{DatasetReal, DatasetDemo} {
		rt.setDataset(dataset)
		for _, tc := range []struct {
			year  int
			theme string
		}{{1999, "light"}, {2101, "dark"}, {2026, "sepia"}} {
			t.Run(fmt.Sprintf("%s/%d/%s", dataset, tc.year, tc.theme), func(t *testing.T) {
				_, err := svc.ExportAnnualReviewPNG(tc.year, tc.theme)
				requireAppError(t, err, app.CodeInvalidArgument, false, "")
			})
		}
	}
}
