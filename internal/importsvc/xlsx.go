package importsvc

import (
	"archive/zip"
	"bytes"
	"encoding/base64"
	"encoding/csv"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"path"
	"strconv"
	"strings"
	"unicode/utf8"
)

const (
	maxXLSXCompressedBytes   = 20 << 20 // 20 MiB
	maxXLSXDecompressedBytes = 25 << 20 // 25 MiB per XML entry (zip-bomb guard)
)

// XLSXToCSV converts the first worksheet of a .xlsx workbook into a UTF-8 RFC 4180 CSV string
// using only Go standard library packages (archive/zip, encoding/xml, encoding/csv).
func XLSXToCSV(data []byte) (string, error) {
	if len(data) == 0 {
		return "", errors.New("xlsx payload is empty")
	}
	if len(data) > maxXLSXCompressedBytes {
		return "", fmt.Errorf("xlsx payload exceeds %d MiB limit", maxXLSXCompressedBytes>>20)
	}

	zr, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		return "", fmt.Errorf("invalid xlsx zip archive: %w", err)
	}

	entries := make(map[string]*zip.File, len(zr.File))
	lowerEntries := make(map[string]*zip.File, len(zr.File))
	for _, f := range zr.File {
		clean := strings.TrimPrefix(path.Clean(strings.ReplaceAll(f.Name, "\\", "/")), "/")
		entries[clean] = f
		lowerEntries[strings.ToLower(clean)] = f
	}

	sharedStrings, err := loadXLSXSharedStrings(entries, lowerEntries)
	if err != nil {
		return "", err
	}

	sheetPath, err := resolveFirstSheetPath(entries, lowerEntries)
	if err != nil {
		return "", err
	}

	sheetBytes, ok, err := readXLSXEntry(entries, lowerEntries, sheetPath, maxXLSXDecompressedBytes)
	if err != nil {
		return "", err
	}
	if !ok {
		return "", fmt.Errorf("missing worksheet %q in xlsx", sheetPath)
	}

	rows, maxCol, err := parseXLSXWorksheet(sheetBytes, sharedStrings)
	if err != nil {
		return "", err
	}
	if len(rows) == 0 || maxCol == 0 {
		return "", errors.New("xlsx worksheet contains no rows")
	}

	var buf bytes.Buffer
	cw := csv.NewWriter(&buf)
	for _, row := range rows {
		record := make([]string, maxCol)
		for colIdx, val := range row {
			if colIdx >= 0 && colIdx < maxCol {
				record[colIdx] = val
			}
		}
		if err := cw.Write(record); err != nil {
			return "", fmt.Errorf("write csv row: %w", err)
		}
	}
	cw.Flush()
	if err := cw.Error(); err != nil {
		return "", fmt.Errorf("flush csv: %w", err)
	}
	return strings.TrimSuffix(buf.String(), "\n"), nil
}

func lookupXLSXEntry(entries, lowerEntries map[string]*zip.File, name string) (*zip.File, bool) {
	clean := strings.TrimPrefix(path.Clean(strings.ReplaceAll(name, "\\", "/")), "/")
	if f, ok := entries[clean]; ok {
		return f, true
	}
	f, ok := lowerEntries[strings.ToLower(clean)]
	return f, ok
}

func readXLSXEntry(entries, lowerEntries map[string]*zip.File, name string, maxBytes int64) ([]byte, bool, error) {
	f, ok := lookupXLSXEntry(entries, lowerEntries, name)
	if !ok {
		return nil, false, nil
	}
	if f.UncompressedSize64 > uint64(maxBytes) {
		return nil, true, fmt.Errorf("xlsx entry %q exceeds %d MiB decompressed limit", name, maxBytes>>20)
	}
	rc, err := f.Open()
	if err != nil {
		return nil, true, fmt.Errorf("open xlsx entry %q: %w", name, err)
	}
	defer rc.Close()

	b, err := io.ReadAll(io.LimitReader(rc, maxBytes+1))
	if err != nil {
		return nil, true, fmt.Errorf("read xlsx entry %q: %w", name, err)
	}
	if int64(len(b)) > maxBytes {
		return nil, true, fmt.Errorf("xlsx entry %q exceeds %d MiB decompressed limit", name, maxBytes>>20)
	}
	return b, true, nil
}

func loadXLSXSharedStrings(entries, lowerEntries map[string]*zip.File) ([]string, error) {
	raw, ok, err := readXLSXEntry(entries, lowerEntries, "xl/sharedStrings.xml", maxXLSXDecompressedBytes)
	if err != nil {
		return nil, err
	}
	if !ok {
		return nil, nil
	}

	dec := xml.NewDecoder(bytes.NewReader(raw))
	var out []string
	var inSI bool
	var inT bool
	var skipDepth int
	var cur strings.Builder

	for {
		tok, err := dec.Token()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, fmt.Errorf("parse sharedStrings.xml: %w", err)
		}
		switch t := tok.(type) {
		case xml.StartElement:
			if skipDepth > 0 {
				skipDepth++
				continue
			}
			switch t.Name.Local {
			case "si":
				inSI = true
				cur.Reset()
			case "rPh", "phoneticPr":
				if inSI {
					skipDepth = 1
				}
			case "t":
				if inSI {
					inT = true
				}
			}
		case xml.CharData:
			if inSI && inT && skipDepth == 0 {
				cur.Write(t)
			}
		case xml.EndElement:
			if skipDepth > 0 {
				skipDepth--
				continue
			}
			switch t.Name.Local {
			case "t":
				inT = false
			case "si":
				if inSI {
					out = append(out, cur.String())
					inSI = false
				}
			}
		}
	}
	return out, nil
}

func resolveFirstSheetPath(entries, lowerEntries map[string]*zip.File) (string, error) {
	wbBytes, wbOK, err := readXLSXEntry(entries, lowerEntries, "xl/workbook.xml", maxXLSXDecompressedBytes)
	if err != nil {
		return "", err
	}
	relsBytes, relsOK, err := readXLSXEntry(entries, lowerEntries, "xl/_rels/workbook.xml.rels", maxXLSXDecompressedBytes)
	if err != nil {
		return "", err
	}

	if wbOK && relsOK {
		firstRID := parseFirstWorkbookSheetRID(wbBytes)
		if firstRID != "" {
			if target := parseWorkbookRelTarget(relsBytes, firstRID); target != "" {
				resolved := normalizeXLSXTargetPath(target)
				if _, exists := lookupXLSXEntry(entries, lowerEntries, resolved); exists {
					return resolved, nil
				}
			}
		}
	}

	if _, exists := lookupXLSXEntry(entries, lowerEntries, "xl/worksheets/sheet1.xml"); exists {
		return "xl/worksheets/sheet1.xml", nil
	}
	return "", errors.New("missing worksheet in xlsx")
}

func parseFirstWorkbookSheetRID(wbBytes []byte) string {
	dec := xml.NewDecoder(bytes.NewReader(wbBytes))
	for {
		tok, err := dec.Token()
		if err != nil {
			return ""
		}
		se, ok := tok.(xml.StartElement)
		if !ok || se.Name.Local != "sheet" {
			continue
		}
		for _, attr := range se.Attr {
			if attr.Name.Local == "id" && attr.Value != "" {
				return attr.Value
			}
		}
		return ""
	}
}

func parseWorkbookRelTarget(relsBytes []byte, rid string) string {
	dec := xml.NewDecoder(bytes.NewReader(relsBytes))
	for {
		tok, err := dec.Token()
		if err != nil {
			return ""
		}
		se, ok := tok.(xml.StartElement)
		if !ok || se.Name.Local != "Relationship" {
			continue
		}
		var id, target string
		for _, attr := range se.Attr {
			switch attr.Name.Local {
			case "Id":
				id = attr.Value
			case "Target":
				target = attr.Value
			}
		}
		if id == rid {
			return target
		}
	}
}

func normalizeXLSXTargetPath(target string) string {
	cleaned := strings.ReplaceAll(strings.TrimSpace(target), "\\", "/")
	if strings.HasPrefix(cleaned, "/") {
		return strings.TrimPrefix(path.Clean(cleaned), "/")
	}
	if strings.HasPrefix(strings.ToLower(cleaned), "xl/") {
		return path.Clean(cleaned)
	}
	return path.Clean("xl/" + cleaned)
}

func parseExcelColIndex(cellRef string) (int, bool) {
	if cellRef == "" {
		return 0, false
	}
	col := 0
	letters := 0
	for i := 0; i < len(cellRef); i++ {
		ch := cellRef[i]
		if ch >= 'a' && ch <= 'z' {
			ch = ch - 'a' + 'A'
		}
		if ch >= 'A' && ch <= 'Z' {
			col = col*26 + int(ch-'A'+1)
			letters++
			continue
		}
		break
	}
	if letters == 0 {
		return 0, false
	}
	return col - 1, true
}

func parseXLSXWorksheet(sheetBytes []byte, sharedStrings []string) ([]map[int]string, int, error) {
	dec := xml.NewDecoder(bytes.NewReader(sheetBytes))
	var rows []map[int]string
	maxCol := 0

	var inRow bool
	var curRow map[int]string
	var seqCol int
	var rowHasValue bool

	var inCell bool
	var cellType string
	var cellCol int
	var inV bool
	var inIS bool
	var inIST bool
	var skipDepth int
	var valBuf strings.Builder

	for {
		tok, err := dec.Token()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, 0, fmt.Errorf("parse worksheet xml: %w", err)
		}

		switch t := tok.(type) {
		case xml.StartElement:
			if skipDepth > 0 {
				skipDepth++
				continue
			}
			switch t.Name.Local {
			case "row":
				inRow = true
				curRow = map[int]string{}
				seqCol = 0
				rowHasValue = false
			case "c":
				if !inRow {
					continue
				}
				inCell = true
				cellType = ""
				var ref string
				for _, attr := range t.Attr {
					switch attr.Name.Local {
					case "t":
						cellType = attr.Value
					case "r":
						ref = attr.Value
					}
				}
				if colIdx, ok := parseExcelColIndex(ref); ok {
					cellCol = colIdx
				} else {
					cellCol = seqCol
				}
				seqCol = cellCol + 1
				valBuf.Reset()
			case "v":
				if inCell {
					inV = true
					valBuf.Reset()
				}
			case "is":
				if inCell {
					inIS = true
					valBuf.Reset()
				}
			case "rPh", "phoneticPr":
				if inIS {
					skipDepth = 1
				}
			case "t":
				if inIS {
					inIST = true
				}
			}

		case xml.CharData:
			if skipDepth > 0 {
				continue
			}
			if (inV || (inIS && inIST)) && inCell {
				valBuf.Write(t)
			}

		case xml.EndElement:
			if skipDepth > 0 {
				skipDepth--
				continue
			}
			switch t.Name.Local {
			case "v":
				inV = false
			case "t":
				inIST = false
			case "is":
				inIS = false
			case "c":
				if !inCell {
					continue
				}
				rawVal := valBuf.String()
				resolved := ""
				switch cellType {
				case "s":
					trimmed := strings.TrimSpace(rawVal)
					if trimmed != "" {
						idx, convErr := strconv.Atoi(trimmed)
						if convErr != nil || idx < 0 || idx >= len(sharedStrings) {
							return nil, 0, fmt.Errorf("invalid shared string index %q", rawVal)
						}
						resolved = sharedStrings[idx]
					}
				case "inlineStr":
					resolved = rawVal
				case "b":
					switch strings.TrimSpace(rawVal) {
					case "1", "true", "TRUE":
						resolved = "TRUE"
					case "0", "false", "FALSE":
						resolved = "FALSE"
					default:
						resolved = rawVal
					}
				default:
					resolved = rawVal
				}
				if resolved != "" {
					curRow[cellCol] = resolved
					rowHasValue = true
					if cellCol+1 > maxCol {
						maxCol = cellCol + 1
					}
				}
				inCell = false
			case "row":
				if inRow && rowHasValue {
					rows = append(rows, curRow)
				}
				inRow = false
				curRow = nil
			}
		}
	}

	return rows, maxCol, nil
}

func decodeBase64Payload(raw string, maxDecodedBytes int) ([]byte, string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return nil, "", NewServiceError(ErrorInvalidArgument, false, "文件数据不能为空")
	}
	mimeType := ""
	b64 := trimmed
	if strings.HasPrefix(strings.ToLower(trimmed), "data:") {
		comma := strings.IndexByte(trimmed, ',')
		if comma < 0 {
			return nil, "", NewServiceError(ErrorInvalidArgument, false, "无效的 Data URL 格式")
		}
		meta := trimmed[5:comma]
		if !strings.Contains(strings.ToLower(meta), ";base64") {
			return nil, "", NewServiceError(ErrorInvalidArgument, false, "仅支持 base64 编码的 Data URL")
		}
		mimeType = strings.ToLower(strings.SplitN(meta, ";", 2)[0])
		b64 = trimmed[comma+1:]
	}

	b64 = strings.Map(func(r rune) rune {
		if r == '\r' || r == '\n' || r == ' ' || r == '\t' {
			return -1
		}
		return r
	}, b64)
	if b64 == "" {
		return nil, "", NewServiceError(ErrorInvalidArgument, false, "base64 数据不能为空")
	}
	if base64.StdEncoding.DecodedLen(len(b64)) > maxDecodedBytes+3 {
		return nil, "", NewServiceError(ErrorInvalidArgument, false, fmt.Sprintf("文件大小不能超过 %d MB", maxDecodedBytes>>20))
	}

	decoded, err := base64.StdEncoding.DecodeString(b64)
	if err != nil {
		decoded, err = base64.RawStdEncoding.DecodeString(strings.TrimRight(b64, "="))
		if err != nil {
			return nil, "", NewServiceError(ErrorInvalidArgument, false, "base64 解码失败")
		}
	}
	if len(decoded) > maxDecodedBytes {
		return nil, "", NewServiceError(ErrorInvalidArgument, false, fmt.Sprintf("文件大小不能超过 %d MB", maxDecodedBytes>>20))
	}
	return decoded, mimeType, nil
}

// ParseXLSXToCSVBase64 decodes a base64-encoded .xlsx workbook (or Data URL) and converts its first sheet to UTF-8 CSV.
func (i *Importer) ParseXLSXToCSVBase64(base64Data string) (string, error) {
	raw, _, err := decodeBase64Payload(base64Data, maxXLSXCompressedBytes)
	if err != nil {
		return "", err
	}
	csvText, err := XLSXToCSV(raw)
	if err != nil {
		return "", NewServiceError(ErrorInvalidArgument, false, err.Error())
	}
	return csvText, nil
}

// DetectBase64Spreadsheet decodes a base64-encoded .xlsx or .csv file, converts .xlsx to CSV if needed,
// and detects the bill/bank template and suggested column mapping.
func (i *Importer) DetectBase64Spreadsheet(name, base64Data string) (CSVDetectionResult, error) {
	raw, _, err := decodeBase64Payload(base64Data, maxXLSXCompressedBytes)
	if err != nil {
		return CSVDetectionResult{}, err
	}
	lowerName := strings.ToLower(strings.TrimSpace(name))
	isZip := len(raw) >= 4 && raw[0] == 'P' && raw[1] == 'K' && raw[2] == 0x03 && raw[3] == 0x04

	var csvText string
	switch {
	case strings.HasSuffix(lowerName, ".xlsx") || isZip:
		converted, convErr := XLSXToCSV(raw)
		if convErr != nil {
			return CSVDetectionResult{}, NewServiceError(ErrorInvalidArgument, false, convErr.Error())
		}
		csvText = converted
	case strings.HasSuffix(lowerName, ".xls"):
		return CSVDetectionResult{}, NewServiceError(ErrorInvalidArgument, false, "暂不支持旧版 .xls 二进制格式，请在 Excel 或 WPS 中另存为 .xlsx 或 .csv 后导入")
	default:
		if !utf8.Valid(raw) {
			return CSVDetectionResult{}, NewServiceError(ErrorInvalidArgument, false, "CSV 文件不是有效的 UTF-8 编码")
		}
		csvText = string(raw)
	}

	det := DetectCSVFormat(csvText)
	if i != nil {
		i.recordAudit(AuditEvent{
			Action:      "import.spreadsheet_detect",
			ActorType:   "user",
			Entrypoint:  "import",
			ResourceIDs: []string{det.Template},
		})
	}
	return det, nil
}
