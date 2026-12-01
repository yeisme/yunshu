//go:build darwin

package store

import (
	"context"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

const heicTranscodeTimeout = 15 * time.Second

func transcodeHEICToJPEG(raw []byte) ([]byte, error) {
	tmpDir, err := os.MkdirTemp("", "yunshu-heic-*")
	if err != nil {
		return nil, fmt.Errorf("%w: 创建 HEIC 临时目录失败: %v", ErrAttachmentInvalid, err)
	}
	defer os.RemoveAll(tmpDir)
	if err := os.Chmod(tmpDir, 0o700); err != nil {
		return nil, fmt.Errorf("%w: 设置 HEIC 临时目录权限失败: %v", ErrAttachmentInvalid, err)
	}

	inPath := filepath.Join(tmpDir, "input.heic")
	outPath := filepath.Join(tmpDir, "output.jpg")
	if err := os.WriteFile(inPath, raw, 0o600); err != nil {
		return nil, fmt.Errorf("%w: 写入 HEIC 临时文件失败: %v", ErrAttachmentInvalid, err)
	}

	ctx, cancel := context.WithTimeout(context.Background(), heicTranscodeTimeout)
	defer cancel()

	cmd := exec.CommandContext(ctx, "/usr/bin/sips", "-s", "format", "jpeg", "-s", "formatOptions", "90", inPath, "--out", outPath)
	if output, err := cmd.CombinedOutput(); err != nil {
		msg := strings.TrimSpace(string(output))
		if msg != "" {
			return nil, fmt.Errorf("%w: HEIC 转码失败: %v (%s)", ErrAttachmentInvalid, err, msg)
		}
		return nil, fmt.Errorf("%w: HEIC 转码失败: %v", ErrAttachmentInvalid, err)
	}

	f, err := os.Open(outPath)
	if err != nil {
		return nil, fmt.Errorf("%w: 读取 HEIC 转码结果失败: %v", ErrAttachmentInvalid, err)
	}
	defer f.Close()

	outBytes, err := io.ReadAll(io.LimitReader(f, MaxAttachmentBytes+1))
	if err != nil {
		return nil, fmt.Errorf("%w: 读取 HEIC 转码结果失败: %v", ErrAttachmentInvalid, err)
	}
	if len(outBytes) == 0 {
		return nil, fmt.Errorf("%w: HEIC 转码输出为空", ErrAttachmentInvalid)
	}
	if len(outBytes) > MaxAttachmentBytes {
		return nil, fmt.Errorf("%w: HEIC 转码输出超过 20 MiB 上限 (%d bytes)", ErrAttachmentInvalid, len(outBytes))
	}
	return outBytes, nil
}
