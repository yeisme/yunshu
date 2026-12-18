package updater

import (
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
)

// SignedBinaryAsset describes one signed downloadable binary (CLI / MCP / yunshud / Android APK).
type SignedBinaryAsset struct {
	URL       string `json:"url"`
	Size      int64  `json:"size"`
	SHA256    string `json:"sha256"`
	Signature string `json:"signature"`
}

// CLIManifest describes signed release binaries for yunshu, yunshu-mcp, and yunshud.
type CLIManifest struct {
	Schema            int                          `json:"schema"`
	Channel           string                       `json:"channel"`
	Version           string                       `json:"version"`
	PublishedAt       string                       `json:"published_at"`
	Notes             string                       `json:"notes,omitempty"`
	Targets           map[string]SignedBinaryAsset `json:"targets"`
	ManifestSignature string                       `json:"manifest_signature"`
}

// CanonicalPayloadDigest produces a deterministic SHA-256 over all CLI manifest targets.
func (m CLIManifest) CanonicalPayloadDigest() []byte {
	keys := make([]string, 0, len(m.Targets))
	for k := range m.Targets {
		keys = append(keys, k)
	}
	slices.Sort(keys)
	lines := []string{
		fmt.Sprintf("schema=%d", m.Schema),
		"channel=" + strings.TrimSpace(m.Channel),
		"version=" + strings.TrimSpace(m.Version),
	}
	for _, k := range keys {
		t := m.Targets[k]
		lines = append(lines, fmt.Sprintf("%s=%s:%d", k, strings.ToLower(strings.TrimSpace(t.SHA256)), t.Size))
	}
	sum := sha256.Sum256([]byte(strings.Join(lines, "\n")))
	return sum[:]
}

// VerifyManifestSignature verifies ManifestSignature with pub.
func (m CLIManifest) VerifyManifestSignature(pub ed25519.PublicKey) error {
	if m.Schema != 1 || strings.TrimSpace(m.Version) == "" || len(m.Targets) == 0 {
		return fmt.Errorf("updater: invalid cli manifest")
	}
	return VerifyDigest(pub, m.CanonicalPayloadDigest(), m.ManifestSignature)
}

// AndroidManifest describes a signed Android APK release for in-app update verification.
type AndroidManifest struct {
	Schema            int               `json:"schema"`
	Channel           string            `json:"channel"`
	Version           string            `json:"version"`
	VersionCode       int               `json:"version_code"`
	MinSDK            int               `json:"min_sdk"`
	CertSHA256        string            `json:"cert_sha256,omitempty"`
	PublishedAt       string            `json:"published_at"`
	Notes             string            `json:"notes,omitempty"`
	APK               SignedBinaryAsset `json:"apk"`
	ManifestSignature string            `json:"manifest_signature"`
}

// CanonicalPayloadDigest produces a deterministic SHA-256 over AndroidManifest security fields.
func (m AndroidManifest) CanonicalPayloadDigest() []byte {
	canonical := strings.Join([]string{
		fmt.Sprintf("schema=%d", m.Schema),
		"channel=" + strings.TrimSpace(m.Channel),
		"version=" + strings.TrimSpace(m.Version),
		fmt.Sprintf("version_code=%d", m.VersionCode),
		"cert_sha256=" + strings.ToLower(strings.TrimSpace(m.CertSHA256)),
		"apk_sha256=" + strings.ToLower(strings.TrimSpace(m.APK.SHA256)),
		fmt.Sprintf("apk_size=%d", m.APK.Size),
	}, "\n")
	sum := sha256.Sum256([]byte(canonical))
	return sum[:]
}

// VerifyManifestSignature validates AndroidManifest with pub.
func (m AndroidManifest) VerifyManifestSignature(pub ed25519.PublicKey) error {
	if m.Schema != 1 || strings.TrimSpace(m.Version) == "" || strings.TrimSpace(m.APK.URL) == "" {
		return fmt.Errorf("updater: invalid android manifest")
	}
	return VerifyDigest(pub, m.CanonicalPayloadDigest(), m.ManifestSignature)
}

// BinaryTargetKey returns the canonical manifest key for binaryName on the current OS/arch.
func BinaryTargetKey(binaryName string) string {
	key := fmt.Sprintf("%s-%s-%s", binaryName, runtime.GOOS, runtime.GOARCH)
	if runtime.GOOS == "windows" {
		key += ".exe"
	}
	return key
}

// ApplyBinaryUpdate downloads a signed binary, verifies SHA-256 & Ed25519 signature,
// and atomically swaps it into targetPath (returning the backup path if created on Windows/rollback).
func ApplyBinaryUpdate(
	ctx context.Context,
	opener func(context.Context, string) (io.ReadCloser, error),
	targetPath string,
	asset SignedBinaryAsset,
	pub ed25519.PublicKey,
) (backupPath string, err error) {
	absTarget, err := filepath.Abs(targetPath)
	if err != nil {
		return "", err
	}
	dir := filepath.Dir(absTarget)
	tmpFile, err := os.CreateTemp(dir, ".yunshu-update-*.tmp")
	if err != nil {
		return "", fmt.Errorf("updater: target dir not writable (%s): %w", dir, err)
	}
	tmpPath := tmpFile.Name()
	cleanupTmp := true
	defer func() {
		if cleanupTmp {
			_ = os.Remove(tmpPath)
		}
	}()

	rc, err := opener(ctx, asset.URL)
	if err != nil {
		_ = tmpFile.Close()
		return "", err
	}
	_, _, verifyErr := CopyAndVerify(tmpFile, rc, MaxBinaryBytes, asset.SHA256, asset.Signature, pub)
	_ = rc.Close()
	closeErr := tmpFile.Close()
	if verifyErr != nil {
		return "", verifyErr
	}
	if closeErr != nil {
		return "", closeErr
	}
	if err := os.Chmod(tmpPath, 0o755); err != nil {
		return "", err
	}

	// Preserve existing executable as .old so callers (e.g. yunshud systemd health probe) can roll back on failure.
	oldPath := absTarget + ".old"
	_ = os.Remove(oldPath)
	if _, statErr := os.Stat(absTarget); statErr == nil {
		if runtime.GOOS == "windows" {
			if err := os.Rename(absTarget, oldPath); err != nil {
				return "", fmt.Errorf("updater: move running windows binary: %w", err)
			}
			backupPath = oldPath
		} else {
			if err := copyFile(absTarget, oldPath, 0o755); err == nil {
				backupPath = oldPath
			}
		}
	}

	if err := os.Rename(tmpPath, absTarget); err != nil {
		if runtime.GOOS == "windows" && backupPath != "" {
			_ = os.Rename(backupPath, absTarget)
		}
		return "", fmt.Errorf("updater: atomic swap failed: %w", err)
	}
	cleanupTmp = false
	return backupPath, nil
}

// RollbackBinaryUpdate restores targetPath from backupPath after a failed health check.
func RollbackBinaryUpdate(targetPath, backupPath string) error {
	if backupPath == "" {
		return nil
	}
	return os.Rename(backupPath, targetPath)
}

func copyFile(src, dst string, perm os.FileMode) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.OpenFile(dst, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, perm)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		_ = out.Close()
		_ = os.Remove(dst)
		return err
	}
	return out.Close()
}
