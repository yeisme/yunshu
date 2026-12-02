package importsvc

import (
	"archive/zip"
	"bytes"
	"encoding/base64"
	"path/filepath"
	"strings"
	"testing"

	_ "modernc.org/sqlite"

	"yunshu/internal/store"
)

func buildTestXLSX(t *testing.T, files map[string]string) []byte {
	t.Helper()
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	for name, content := range files {
		w, err := zw.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := w.Write([]byte(content)); err != nil {
			t.Fatal(err)
		}
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func TestXLSXToCSVWeChatAndCellTypes(t *testing.T) {
	sharedStringsXML := `<?xml version="1.0" encoding="UTF-8"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="14" uniqueCount="14">
  <si><t>微信支付账单明细</t></si>
  <si><t>交易时间</t></si>
  <si><t>交易类型</t></si>
  <si><t>交易对方</t></si>
  <si><t>商品</t></si>
  <si><t>收/支</t></si>
  <si><t>金额(元)</t></si>
  <si><t>支付方式</t></si>
  <si><t>当前状态</t></si>
  <si><t>交易单号</t></si>
  <si><t>2026-11-28 12:30:00</t></si>
  <si><r><t xml:space="preserve">瑞幸 </t></r><r><t>咖啡</t></r><rPh sb="0" eb="2"><t>ruixing</t></rPh></si>
  <si><t>支出</t></si>
  <si><t>零钱</t></si>
</sst>`

	workbookXML := `<?xml version="1.0" encoding="UTF-8"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"
          xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="账单明细" sheetId="1" r:id="rId1"/>
  </sheets>
</workbook>`

	relsXML := `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="/xl/worksheets/sheet2.xml"/>
</Relationships>`

	sheetXML := `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1"><c r="A1" t="s"><v>0</v></c></row>
    <row r="2">
      <c r="A2" t="s"><v>1</v></c>
      <c r="B2" t="s"><v>2</v></c>
      <c r="C2" t="s"><v>3</v></c>
      <c r="D2" t="s"><v>4</v></c>
      <c r="E2" t="s"><v>5</v></c>
      <c r="F2" t="s"><v>6</v></c>
      <c r="G2" t="s"><v>7</v></c>
      <c r="H2" t="s"><v>8</v></c>
      <c r="I2" t="s"><v>9</v></c>
    </row>
    <row r="3">
      <c r="A3" t="s"><v>10</v></c>
      <c r="B3" t="inlineStr"><is><t>商户消费</t></is></c>
      <c r="C3" t="s"><v>11</v></c>
      <c r="D3" t="str"><v>生椰拿铁</v></c>
      <c r="E3" t="s"><v>12</v></c>
      <c r="F3"><v>19.50</v></c>
      <c r="G3" t="s"><v>13</v></c>
      <c r="H3" t="inlineStr"><is><t>支付成功</t></is></c>
      <c r="I3" t="str"><v>wx_xlsx_001</v></c>
    </row>
  </sheetData>
</worksheet>`

	xlsxBytes := buildTestXLSX(t, map[string]string{
		"xl/sharedStrings.xml":       sharedStringsXML,
		"xl/workbook.xml":            workbookXML,
		"xl/_rels/workbook.xml.rels": relsXML,
		"xl/worksheets/sheet2.xml":   sheetXML,
	})

	dbPath := filepath.Join(t.TempDir(), "yunshu.db")
	s, err := store.OpenStore(dbPath)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = s.Close() })

	imp := NewImporter(s)
	b64 := base64.StdEncoding.EncodeToString(xlsxBytes)
	det, err := imp.DetectBase64Spreadsheet("微信支付账单.xlsx", "data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,"+b64)
	if err != nil {
		t.Fatalf("DetectBase64Spreadsheet failed: %v", err)
	}
	if det.Template != "wechat" || det.SkippedLines != 1 {
		t.Fatalf("unexpected detection: %+v", det)
	}

	imp.ConfigureMapping(det.SuggestedMapping)
	preview, err := imp.PreviewCSV(det.CleanedCSV)
	if err != nil {
		t.Fatalf("PreviewCSV failed: %v", err)
	}
	if len(preview.Drafts) != 1 || len(preview.Failures) != 0 {
		t.Fatalf("preview = %+v", preview)
	}
	d := preview.Drafts[0].Entry
	if d.AmountMinor != 1950 || d.Direction != "expense" || d.Currency != "CNY" {
		t.Fatalf("unexpected draft entry: %+v", d)
	}
	if d.MerchantName == nil || *d.MerchantName != "瑞幸 咖啡" {
		t.Fatalf("merchant = %v, want '瑞幸 咖啡' (phonetic rPh skipped, xml:space preserved)", d.MerchantName)
	}

	res, err := imp.CommitImport(preview)
	if err != nil || res.Imported != 1 {
		t.Fatalf("CommitImport = %+v err=%v", res, err)
	}
}

func TestXLSXToCSVSparseColumnsAndBooleans(t *testing.T) {
	sheetXML := `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1">
      <c r="A1" t="inlineStr"><is><t>colA</t></is></c>
      <c r="C1" t="inlineStr"><is><t>colC</t></is></c>
      <c r="AA1" t="b"><v>1</v></c>
    </row>
    <row r="2">
      <c r="A2" t="b"><v>0</v></c>
    </row>
  </sheetData>
</worksheet>`

	xlsxBytes := buildTestXLSX(t, map[string]string{
		"xl/worksheets/sheet1.xml": sheetXML,
	})
	csvText, err := XLSXToCSV(xlsxBytes)
	if err != nil {
		t.Fatalf("XLSXToCSV failed: %v", err)
	}
	lines := strings.Split(csvText, "\n")
	if len(lines) != 2 {
		t.Fatalf("expected 2 lines, got %d: %q", len(lines), csvText)
	}
	row1 := strings.Split(lines[0], ",")
	if len(row1) != 27 || row1[0] != "colA" || row1[1] != "" || row1[2] != "colC" || row1[26] != "TRUE" {
		t.Fatalf("sparse AA1 row mismatch (len=%d): %q", len(row1), lines[0])
	}
	row2 := strings.Split(lines[1], ",")
	if len(row2) != 27 || row2[0] != "FALSE" {
		t.Fatalf("row2 boolean/padding mismatch: %q", lines[1])
	}
}

func TestXLSXNegativeCasesAndZipBomb(t *testing.T) {
	if _, err := XLSXToCSV(nil); err == nil {
		t.Fatal("expected error for empty xlsx")
	}
	if _, err := XLSXToCSV([]byte("not a zip archive")); err == nil {
		t.Fatal("expected error for corrupt zip")
	}

	missingSheet := buildTestXLSX(t, map[string]string{
		"xl/workbook.xml": `<workbook/>`,
	})
	if _, err := XLSXToCSV(missingSheet); err == nil {
		t.Fatal("expected error for missing worksheet")
	}

	oobShared := buildTestXLSX(t, map[string]string{
		"xl/sharedStrings.xml":     `<sst><si><t>only0</t></si></sst>`,
		"xl/worksheets/sheet1.xml": `<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>99</v></c></row></sheetData></worksheet>`,
	})
	if _, err := XLSXToCSV(oobShared); err == nil {
		t.Fatal("expected error for out-of-bounds shared string index")
	}

	// Construct a >25MB decompressed sheet XML to verify zip-bomb guard.
	var bomb bytes.Buffer
	bomb.WriteString(`<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>`)
	chunk := bytes.Repeat([]byte("A"), 1<<20)
	for i := 0; i < 26; i++ {
		bomb.Write(chunk)
	}
	bomb.WriteString(`</t></is></c></row></sheetData></worksheet>`)
	bombZip := buildTestXLSX(t, map[string]string{
		"xl/worksheets/sheet1.xml": bomb.String(),
	})
	if _, err := XLSXToCSV(bombZip); err == nil || !strings.Contains(err.Error(), "decompressed limit") {
		t.Fatalf("expected zip-bomb limit error, got %v", err)
	}

	imp := NewImporter(nil)
	if _, err := imp.DetectBase64Spreadsheet("legacy.xls", base64.StdEncoding.EncodeToString([]byte("legacy xls"))); err == nil {
		t.Fatal("expected error for legacy .xls binary extension")
	}
	csvB64 := base64.StdEncoding.EncodeToString([]byte("date,amount,merchant\n2026-11-20,18.00,Coffee\n"))
	det, err := imp.DetectBase64Spreadsheet("plain.csv", csvB64)
	if err != nil || det.Template != "generic" {
		t.Fatalf("DetectBase64Spreadsheet csv failed: %+v err=%v", det, err)
	}
}
