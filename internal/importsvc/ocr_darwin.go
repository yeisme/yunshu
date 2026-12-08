//go:build darwin

package importsvc

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

const (
	maxReceiptImageBytes = 20 << 20 // 20 MiB
	visionOCRTimeout     = 45 * time.Second
	swiftcCompileTimeout = 45 * time.Second
)

const visionOCRSwiftSource = `import Foundation
import ImageIO
import Vision

struct OCRPayload: Codable {
    let lines: [String]
    let confidences: [Double]
}

enum OCRError: Error, CustomStringConvertible {
    case usage
    case imageLoadFailed(String)

    var description: String {
        switch self {
        case .usage:
            return "usage: yunshu-vision-ocr <image-path>"
        case .imageLoadFailed(let path):
            return "failed to load image at \(path)"
        }
    }
}

func runOCR() throws {
    guard CommandLine.arguments.count >= 2 else {
        throw OCRError.usage
    }
    let imagePath = CommandLine.arguments[1]
    let url = URL(fileURLWithPath: imagePath)
    guard let src = CGImageSourceCreateWithURL(url as CFURL, nil),
          let cgImage = CGImageSourceCreateImageAtIndex(src, 0, nil) else {
        throw OCRError.imageLoadFailed(imagePath)
    }

    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.recognitionLanguages = ["zh-Hans", "en-US"]
    request.usesLanguageCorrection = true

    let handler = VNImageRequestHandler(cgImage: cgImage, options: [:])
    try handler.perform([request])

    let observations = (request.results ?? []).sorted { a, b in
        let dy = abs(a.boundingBox.midY - b.boundingBox.midY)
        if dy < 0.015 {
            return a.boundingBox.minX < b.boundingBox.minX
        }
        return a.boundingBox.midY > b.boundingBox.midY
    }

    var lines: [String] = []
    var confidences: [Double] = []
    for obs in observations {
        guard let candidate = obs.topCandidates(1).first else { continue }
        let text = candidate.string.trimmingCharacters(in: .whitespacesAndNewlines)
        if text.isEmpty { continue }
        lines.append(text)
        confidences.append(Double(candidate.confidence))
    }

    let payload = OCRPayload(lines: lines, confidences: confidences)
    let data = try JSONEncoder().encode(payload)
    FileHandle.standardOutput.write(data)
}

do {
    try runOCR()
} catch {
    fputs("vision-ocr error: \(error)\n", stderr)
    exit(1)
}
`

var (
	visionBuildMu   sync.Mutex
	visionSourceSum = func() string {
		h := sha256.Sum256([]byte(visionOCRSwiftSource))
		return hex.EncodeToString(h[:])
	}()
)

type visionOCRPayload struct {
	Lines       []string  `json:"lines"`
	Confidences []float64 `json:"confidences"`
}

// RecognizeReceiptBase64 decodes a base64-encoded image or data URL (<= 20MB), writes it to a
// temporary file, runs local Apple Vision OCR, removes the temp file, and returns draft-only fields.
func (i *Importer) RecognizeReceiptBase64(dataURLOrBase64 string) (ReceiptOCRResult, error) {
	raw, mimeType, err := decodeBase64Payload(dataURLOrBase64, maxReceiptImageBytes)
	if err != nil {
		return ReceiptOCRResult{}, err
	}
	if mimeType != "" && !strings.HasPrefix(mimeType, "image/") {
		return ReceiptOCRResult{}, NewServiceError(ErrorInvalidArgument, false, "仅支持图片格式的收据识别")
	}
	ext, ok := detectReceiptImageExt(raw)
	if !ok {
		return ReceiptOCRResult{}, NewServiceError(ErrorInvalidArgument, false, "无法识别的图片格式，仅支持 PNG/JPEG/HEIC/WebP/GIF/TIFF/BMP")
	}

	tmpDir, err := os.MkdirTemp("", "yunshu-vision-ocr-*")
	if err != nil {
		return ReceiptOCRResult{}, ServiceErrorFor(err, ErrorImportRetryable)
	}
	defer os.RemoveAll(tmpDir)

	imgPath := filepath.Join(tmpDir, "receipt"+ext)
	if err := os.WriteFile(imgPath, raw, 0600); err != nil {
		return ReceiptOCRResult{}, ServiceErrorFor(err, ErrorImportRetryable)
	}
	return i.RecognizeReceiptFile(imgPath)
}

// RecognizeReceiptFile runs pure-local Apple Vision text recognition on an image file on disk.
func (i *Importer) RecognizeReceiptFile(path string) (ReceiptOCRResult, error) {
	trimmed := strings.TrimSpace(path)
	if trimmed == "" {
		return ReceiptOCRResult{}, NewServiceError(ErrorInvalidArgument, false, "图片路径不能为空")
	}
	info, err := os.Stat(trimmed)
	if err != nil {
		return ReceiptOCRResult{}, NewServiceError(ErrorNotFound, false, fmt.Sprintf("找不到收据图片: %v", err))
	}
	if info.IsDir() {
		return ReceiptOCRResult{}, NewServiceError(ErrorInvalidArgument, false, "收据路径不能是目录")
	}
	if info.Size() <= 0 || info.Size() > maxReceiptImageBytes {
		return ReceiptOCRResult{}, NewServiceError(ErrorInvalidArgument, false, fmt.Sprintf("收据图片大小必须在 1 字节到 %d MB 之间", maxReceiptImageBytes>>20))
	}

	payload, err := runAppleVisionOCR(trimmed)
	if err != nil {
		return ReceiptOCRResult{}, ServiceErrorFor(err, ErrorImportRetryable)
	}

	res := ParseReceiptTextLines(payload.Lines)
	res.Supported = true
	res.Engine = "apple-vision"
	if len(payload.Confidences) > 0 {
		sum := 0.0
		for _, c := range payload.Confidences {
			sum += c
		}
		visionAvg := sum / float64(len(payload.Confidences))
		if res.Confidence > 0 {
			res.Confidence = float64(int((res.Confidence*0.7+visionAvg*0.3)*100+0.5)) / 100
		}
	}

	if i != nil {
		i.recordAudit(AuditEvent{
			Action:      "import.ocr_preview",
			ActorType:   "user",
			Entrypoint:  "import",
			ResourceIDs: []string{res.Engine},
		})
	}
	return res, nil
}

func runAppleVisionOCR(imagePath string) (visionOCRPayload, error) {
	binPath, binErr := ensureVisionOCRBinary()
	ctx, cancel := context.WithTimeout(context.Background(), visionOCRTimeout)
	defer cancel()

	var stdout, stderr bytes.Buffer
	var cmd *exec.Cmd
	var fallbackDetail string
	if binErr == nil && binPath != "" {
		cmd = exec.CommandContext(ctx, binPath, imagePath)
	} else {
		if binErr != nil {
			fallbackDetail = binErr.Error()
		} else {
			fallbackDetail = "compiled binary path empty"
		}
		swiftPath := "/usr/bin/swift"
		if _, err := os.Stat(swiftPath); err != nil {
			if lookedUp, lookErr := exec.LookPath("swift"); lookErr == nil {
				swiftPath = lookedUp
			} else {
				return visionOCRPayload{}, fmt.Errorf("apple vision swift toolchain unavailable: %s (swift lookup: %v)", fallbackDetail, lookErr)
			}
		}
		cmd = exec.CommandContext(ctx, swiftPath, "-", imagePath)
		cmd.Stdin = strings.NewReader(visionOCRSwiftSource)
	}
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr

	if err := cmd.Run(); err != nil {
		if errors.Is(ctx.Err(), context.DeadlineExceeded) {
			if fallbackDetail != "" {
				return visionOCRPayload{}, fmt.Errorf("apple vision ocr timed out after %s (swift fallback; binary error: %s)", visionOCRTimeout, fallbackDetail)
			}
			return visionOCRPayload{}, fmt.Errorf("apple vision ocr timed out after %s", visionOCRTimeout)
		}
		errMsg := strings.TrimSpace(stderr.String())
		if errMsg == "" {
			errMsg = err.Error()
		}
		if fallbackDetail != "" {
			return visionOCRPayload{}, fmt.Errorf("apple vision ocr failed (swift fallback; binary error: %s): %s", fallbackDetail, errMsg)
		}
		return visionOCRPayload{}, fmt.Errorf("apple vision ocr failed: %s", errMsg)
	}

	var payload visionOCRPayload
	if err := json.Unmarshal(stdout.Bytes(), &payload); err != nil {
		return visionOCRPayload{}, fmt.Errorf("decode apple vision ocr output: %w", err)
	}
	return payload, nil
}

func ensureVisionOCRBinary() (string, error) {
	swiftcPath := "/usr/bin/swiftc"
	if _, err := os.Stat(swiftcPath); err != nil {
		lookedUp, lookErr := exec.LookPath("swiftc")
		if lookErr != nil {
			return "", lookErr
		}
		swiftcPath = lookedUp
	}

	cacheRoot, err := os.UserCacheDir()
	if err != nil || strings.TrimSpace(cacheRoot) == "" {
		cacheRoot = os.TempDir()
	}
	dir := filepath.Join(cacheRoot, "yunshu")
	binPath := filepath.Join(dir, "yunshu-vision-ocr")
	stampPath := binPath + ".sha256"

	visionBuildMu.Lock()
	defer visionBuildMu.Unlock()

	if info, statErr := os.Stat(binPath); statErr == nil && !info.IsDir() {
		if stamp, readErr := os.ReadFile(stampPath); readErr == nil && strings.TrimSpace(string(stamp)) == visionSourceSum {
			return binPath, nil
		}
	}

	if err := os.MkdirAll(dir, 0755); err != nil {
		return "", err
	}
	srcFile, err := os.CreateTemp(dir, "yunshu-vision-ocr-*.swift")
	if err != nil {
		return "", err
	}
	srcPath := srcFile.Name()
	defer os.Remove(srcPath)
	if _, err := srcFile.WriteString(visionOCRSwiftSource); err != nil {
		_ = srcFile.Close()
		return "", err
	}
	if err := srcFile.Close(); err != nil {
		return "", err
	}

	tmpBinPath := binPath + ".tmp"
	_ = os.Remove(tmpBinPath)

	ctx, cancel := context.WithTimeout(context.Background(), swiftcCompileTimeout)
	defer cancel()
	var stderr bytes.Buffer
	cmd := exec.CommandContext(ctx, swiftcPath, "-O", "-framework", "Vision", "-framework", "ImageIO", "-framework", "Foundation", srcPath, "-o", tmpBinPath)
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		_ = os.Remove(tmpBinPath)
		return "", fmt.Errorf("swiftc compile failed: %w (%s)", err, strings.TrimSpace(stderr.String()))
	}
	if err := os.Rename(tmpBinPath, binPath); err != nil {
		_ = os.Remove(tmpBinPath)
		return "", err
	}
	_ = os.WriteFile(stampPath, []byte(visionSourceSum+"\n"), 0644)
	return binPath, nil
}

func detectReceiptImageExt(raw []byte) (string, bool) {
	switch {
	case len(raw) >= 8 && bytes.Equal(raw[:8], []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'}):
		return ".png", true
	case len(raw) >= 3 && raw[0] == 0xff && raw[1] == 0xd8 && raw[2] == 0xff:
		return ".jpg", true
	case len(raw) >= 6 && (bytes.Equal(raw[:6], []byte("GIF87a")) || bytes.Equal(raw[:6], []byte("GIF89a"))):
		return ".gif", true
	case len(raw) >= 12 && bytes.Equal(raw[:4], []byte("RIFF")) && bytes.Equal(raw[8:12], []byte("WEBP")):
		return ".webp", true
	case len(raw) >= 4 && ((raw[0] == 'I' && raw[1] == 'I' && raw[2] == '*' && raw[3] == 0x00) || (raw[0] == 'M' && raw[1] == 'M' && raw[2] == 0x00 && raw[3] == '*')):
		return ".tiff", true
	case len(raw) >= 2 && raw[0] == 'B' && raw[1] == 'M':
		return ".bmp", true
	case len(raw) >= 12 && bytes.Equal(raw[4:8], []byte("ftyp")):
		brand := string(raw[8:12])
		switch brand {
		case "heic", "heix", "hevc", "hevx", "mif1", "msf1":
			return ".heic", true
		}
	}
	return "", false
}
