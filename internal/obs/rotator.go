package obs

import (
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
)

const (
	defaultMaxBytes   int64 = 10 << 20 // 10 MiB per log file
	defaultMaxBackups       = 5
)

// DefaultLogDir returns the platform-conventional directory for structured logs.
// No runtime clocks are invoked here.
func DefaultLogDir(appName string) string {
	name := strings.TrimSpace(appName)
	if name == "" {
		name = "Yunshu"
	}
	if env := strings.TrimSpace(os.Getenv("YUNSHU_LOG_DIR")); env != "" {
		return env
	}
	switch runtime.GOOS {
	case "darwin":
		if home, err := os.UserHomeDir(); err == nil && home != "" {
			return filepath.Join(home, "Library", "Logs", name)
		}
	case "windows":
		if dir := strings.TrimSpace(os.Getenv("LOCALAPPDATA")); dir != "" {
			return filepath.Join(dir, name, "Logs")
		}
	default:
		if dir := strings.TrimSpace(os.Getenv("XDG_STATE_HOME")); dir != "" {
			return filepath.Join(dir, strings.ToLower(name), "logs")
		}
		if home, err := os.UserHomeDir(); err == nil && home != "" {
			return filepath.Join(home, ".local", "state", strings.ToLower(name), "logs")
		}
	}
	return filepath.Join(os.TempDir(), strings.ToLower(name)+"-logs")
}

// RotatingFileWriter writes append-only JSONL logs to <dir>/<filename> and rotates
// purely by byte size into <filename>.1 .. <filename>.<maxBackups>.
type RotatingFileWriter struct {
	mu         sync.Mutex
	path       string
	maxBytes   int64
	maxBackups int
	file       *os.File
	size       int64
}

// NewRotatingFileWriter creates the target directory and opens the active log file.
func NewRotatingFileWriter(dir, filename string, maxBytes int64, maxBackups int) (*RotatingFileWriter, error) {
	if strings.TrimSpace(dir) == "" {
		return nil, fmt.Errorf("obs: log dir is empty")
	}
	if strings.TrimSpace(filename) == "" {
		filename = "yunshu.jsonl"
	}
	if maxBytes <= 0 {
		maxBytes = defaultMaxBytes
	}
	if maxBackups <= 0 {
		maxBackups = defaultMaxBackups
	}
	if err := os.MkdirAll(dir, 0o750); err != nil {
		return nil, fmt.Errorf("obs: mkdir log dir: %w", err)
	}
	path := filepath.Join(dir, filename)
	w := &RotatingFileWriter{
		path:       path,
		maxBytes:   maxBytes,
		maxBackups: maxBackups,
	}
	if err := w.openExistingOrNew(); err != nil {
		return nil, err
	}
	return w, nil
}

func (w *RotatingFileWriter) openExistingOrNew() error {
	f, err := os.OpenFile(w.path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
	if err != nil {
		return fmt.Errorf("obs: open log file: %w", err)
	}
	info, err := f.Stat()
	if err != nil {
		_ = f.Close()
		return fmt.Errorf("obs: stat log file: %w", err)
	}
	w.file = f
	w.size = info.Size()
	return nil
}

// Write appends p and rotates first when writing p would exceed maxBytes.
func (w *RotatingFileWriter) Write(p []byte) (int, error) {
	w.mu.Lock()
	defer w.mu.Unlock()

	if w.file == nil {
		if err := w.openExistingOrNew(); err != nil {
			return 0, err
		}
	}
	if w.size > 0 && w.size+int64(len(p)) > w.maxBytes {
		if err := w.rotateLocked(); err != nil {
			return 0, err
		}
	}
	n, err := w.file.Write(p)
	w.size += int64(n)
	return n, err
}

func (w *RotatingFileWriter) rotateLocked() error {
	if w.file != nil {
		_ = w.file.Close()
		w.file = nil
	}
	oldest := fmt.Sprintf("%s.%d", w.path, w.maxBackups)
	_ = os.Remove(oldest)

	for i := w.maxBackups - 1; i >= 1; i-- {
		src := fmt.Sprintf("%s.%d", w.path, i)
		dst := fmt.Sprintf("%s.%d", w.path, i+1)
		if _, err := os.Stat(src); err == nil {
			_ = os.Rename(src, dst)
		}
	}
	if _, err := os.Stat(w.path); err == nil {
		if err := os.Rename(w.path, fmt.Sprintf("%s.1", w.path)); err != nil {
			return fmt.Errorf("obs: rotate active log: %w", err)
		}
	}
	return w.openExistingOrNew()
}

// Path returns the active log file path.
func (w *RotatingFileWriter) Path() string {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.path
}

// Size returns the current active log file byte count.
func (w *RotatingFileWriter) Size() int64 {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.size
}

// Close closes the underlying log file.
func (w *RotatingFileWriter) Close() error {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.file == nil {
		return nil
	}
	err := w.file.Close()
	w.file = nil
	return err
}
