//go:build darwin

package render

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	svgRasterTimeout     = 15 * time.Second
	swiftcCompileTimeout = 45 * time.Second
)

const svgRasterSwiftSource = `import AppKit
import Foundation
import WebKit

final class SVGRasterDelegate: NSObject, WKNavigationDelegate {
    let width: Int
    let height: Int
    let outputPath: String
    var webView: WKWebView?
    var window: NSWindow?
    var finished = false

    init(width: Int, height: Int, outputPath: String) {
        self.width = width
        self.height = height
        self.outputPath = outputPath
    }

    func fail(_ message: String) {
        if finished { return }
        finished = true
        fputs("yunshu-svg-raster error: \(message)\n", stderr)
        exit(1)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        fail("navigation failed: \(error.localizedDescription)")
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        fail("provisional navigation failed: \(error.localizedDescription)")
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.08) { [weak self] in
            guard let self = self, !self.finished else { return }
            let cfg = WKSnapshotConfiguration()
            cfg.rect = CGRect(x: 0, y: 0, width: self.width, height: self.height)
            // WebKit takes a width in points and applies the window's display scale.
            let scale = webView.window?.backingScaleFactor ?? 1
            cfg.snapshotWidth = NSNumber(value: CGFloat(self.width * 2) / scale)
            webView.takeSnapshot(with: cfg) { image, error in
                if let error = error {
                    self.fail("takeSnapshot failed: \(error.localizedDescription)")
                    return
                }
                guard let image = image,
                      let cgImage = image.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
                    self.fail("failed to obtain CGImage from snapshot")
                    return
                }
                let rep = NSBitmapImageRep(cgImage: cgImage)
                guard let pngData = rep.representation(using: .png, properties: [:]) else {
                    self.fail("failed to encode PNG representation")
                    return
                }
                do {
                    try pngData.write(to: URL(fileURLWithPath: self.outputPath), options: .atomic)
                    self.finished = true
                    exit(0)
                } catch {
                    self.fail("failed to write PNG: \(error.localizedDescription)")
                }
            }
        }
    }
}

guard CommandLine.arguments.count >= 5,
      let width = Int(CommandLine.arguments[3]),
      let height = Int(CommandLine.arguments[4]),
      width > 0, height > 0 else {
    fputs("usage: yunshu-svg-raster <input.svg> <output.png> <width> <height>\n", stderr)
    exit(2)
}

let inputPath = CommandLine.arguments[1]
let outputPath = CommandLine.arguments[2]

let svgContent: String
do {
    svgContent = try String(contentsOfFile: inputPath, encoding: .utf8)
} catch {
    fputs("yunshu-svg-raster error: read svg failed: \(error.localizedDescription)\n", stderr)
    exit(1)
}

let html = """
<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<style>
html, body {
  margin: 0;
  padding: 0;
  width: \(width)px;
  height: \(height)px;
  overflow: hidden;
  background: transparent;
}
svg {
  display: block;
  width: \(width)px;
  height: \(height)px;
}
</style>
</head>
<body>\(svgContent)</body>
</html>
"""

let app = NSApplication.shared
app.setActivationPolicy(.prohibited)

let rect = NSRect(x: 0, y: 0, width: width, height: height)
let window = NSWindow(
    contentRect: NSRect(x: -10000, y: -10000, width: width, height: height),
    styleMask: [.borderless],
    backing: .buffered,
    defer: false
)
window.isOpaque = false
window.backgroundColor = .clear

let config = WKWebViewConfiguration()
let webView = WKWebView(frame: rect, configuration: config)
let delegate = SVGRasterDelegate(width: width, height: height, outputPath: outputPath)
delegate.webView = webView
delegate.window = window
webView.navigationDelegate = delegate
window.contentView = webView
window.orderBack(nil)

// Local-only loadHTMLString with baseURL: nil guarantees zero network access.
webView.loadHTMLString(html, baseURL: nil)

DispatchQueue.main.asyncAfter(deadline: .now() + 12.0) {
    if !delegate.finished {
        delegate.fail("wkwebview snapshot timed out after 12s")
    }
}

app.run()
`

var (
	rasterBuildMu   sync.Mutex
	rasterSourceSum = func() string {
		h := sha256.Sum256([]byte(svgRasterSwiftSource))
		return hex.EncodeToString(h[:])
	}()
)

func rasterizeSVGToPNG(ctx context.Context, svgBytes []byte, width, height int) ([]byte, error) {
	if len(svgBytes) == 0 {
		return nil, fmt.Errorf("svg input is empty")
	}

	tmpDir, err := os.MkdirTemp("", "yunshu-svg-raster-*")
	if err != nil {
		return nil, fmt.Errorf("create raster temp dir: %w", err)
	}
	defer os.RemoveAll(tmpDir)

	inPath := filepath.Join(tmpDir, "chart.svg")
	outPath := filepath.Join(tmpDir, "chart.png")
	if err := os.WriteFile(inPath, svgBytes, 0600); err != nil {
		return nil, fmt.Errorf("write temp svg: %w", err)
	}

	binPath, binErr := ensureSVGRasterBinary()

	runCtx, cancel := context.WithTimeout(ctx, svgRasterTimeout)
	defer cancel()

	wStr := strconv.Itoa(width)
	hStr := strconv.Itoa(height)

	var stderr bytes.Buffer
	var cmd *exec.Cmd
	if binErr == nil && binPath != "" {
		cmd = exec.CommandContext(runCtx, binPath, inPath, outPath, wStr, hStr)
	} else {
		swiftPath := "/usr/bin/swift"
		if _, statErr := os.Stat(swiftPath); statErr != nil {
			if lookedUp, lookErr := exec.LookPath("swift"); lookErr == nil {
				swiftPath = lookedUp
			} else {
				return nil, fmt.Errorf("%w: swift toolchain unavailable (%v)", ErrPNGRasterUnavailable, binErr)
			}
		}
		cmd = exec.CommandContext(runCtx, swiftPath, "-", inPath, outPath, wStr, hStr)
		cmd.Stdin = strings.NewReader(svgRasterSwiftSource)
	}
	cmd.Stderr = &stderr

	if err := cmd.Run(); err != nil {
		if errors.Is(runCtx.Err(), context.DeadlineExceeded) {
			return nil, fmt.Errorf("svg png rasterization timed out after %s", svgRasterTimeout)
		}
		errMsg := strings.TrimSpace(stderr.String())
		if errMsg == "" {
			errMsg = err.Error()
		}
		return nil, fmt.Errorf("svg png rasterization failed: %s", errMsg)
	}

	pngBytes, err := os.ReadFile(outPath)
	if err != nil {
		return nil, fmt.Errorf("read rasterized png: %w", err)
	}
	if len(pngBytes) < 8 || !bytes.Equal(pngBytes[:8], []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'}) {
		return nil, fmt.Errorf("rasterizer produced invalid png payload (%d bytes)", len(pngBytes))
	}
	return pngBytes, nil
}

func ensureSVGRasterBinary() (string, error) {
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
	binPath := filepath.Join(dir, "yunshu-svg-raster")
	stampPath := binPath + ".sha256"

	rasterBuildMu.Lock()
	defer rasterBuildMu.Unlock()

	if info, statErr := os.Stat(binPath); statErr == nil && !info.IsDir() {
		if stamp, readErr := os.ReadFile(stampPath); readErr == nil && strings.TrimSpace(string(stamp)) == rasterSourceSum {
			return binPath, nil
		}
	}

	if err := os.MkdirAll(dir, 0755); err != nil {
		return "", err
	}
	srcFile, err := os.CreateTemp(dir, "yunshu-svg-raster-*.swift")
	if err != nil {
		return "", err
	}
	srcPath := srcFile.Name()
	defer os.Remove(srcPath)
	if _, err := srcFile.WriteString(svgRasterSwiftSource); err != nil {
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
	cmd := exec.CommandContext(ctx, swiftcPath, "-O", "-framework", "AppKit", "-framework", "WebKit", "-framework", "Foundation", srcPath, "-o", tmpBinPath)
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		_ = os.Remove(tmpBinPath)
		return "", fmt.Errorf("swiftc compile failed: %w (%s)", err, strings.TrimSpace(stderr.String()))
	}
	if err := os.Rename(tmpBinPath, binPath); err != nil {
		_ = os.Remove(tmpBinPath)
		return "", err
	}
	_ = os.WriteFile(stampPath, []byte(rasterSourceSum+"\n"), 0644)
	return binPath, nil
}
