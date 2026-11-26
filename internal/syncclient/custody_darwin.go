//go:build darwin

package syncclient

import (
	"bytes"
	"encoding/hex"
	"errors"
	"fmt"
	"os/exec"
	"strings"
)

// MacOSKeychain stores refresh tokens in the macOS login Keychain through the
// system security command. The secret is sent on stdin as hex so it never
// appears in process arguments, files, or SQLite databases.
type MacOSKeychain struct {
	Binary  string
	Service string
}

// NewMacOSKeychain constructs a macOS Keychain backend using /usr/bin/security.
func NewMacOSKeychain(service string) *MacOSKeychain {
	if strings.TrimSpace(service) == "" {
		service = DefaultKeychainService
	}
	return &MacOSKeychain{Binary: "/usr/bin/security", Service: strings.TrimSpace(service)}
}

func (k *MacOSKeychain) binPath() string {
	if strings.TrimSpace(k.Binary) != "" {
		return k.Binary
	}
	return "/usr/bin/security"
}

func (k *MacOSKeychain) resolveService(service string) string {
	if strings.TrimSpace(service) != "" {
		return strings.TrimSpace(service)
	}
	if strings.TrimSpace(k.Service) != "" {
		return strings.TrimSpace(k.Service)
	}
	return DefaultKeychainService
}

func sanitizeKeychainArg(label, val string) (string, error) {
	v := strings.TrimSpace(val)
	if v == "" {
		return "", fmt.Errorf("syncclient: keychain %s is required", label)
	}
	if strings.ContainsAny(v, "\r\n\x00\"\\") {
		return "", fmt.Errorf("syncclient: keychain %s contains forbidden control/quote characters", label)
	}
	return v, nil
}

func (k *MacOSKeychain) Mode() string { return "keychain" }

// Set writes or updates a generic password in macOS Keychain via security -i.
func (k *MacOSKeychain) Set(service, account, secret string) error {
	svc, err := sanitizeKeychainArg("service", k.resolveService(service))
	if err != nil {
		return err
	}
	acct, err := sanitizeKeychainArg("account", account)
	if err != nil {
		return err
	}
	if secret == "" {
		return errors.New("syncclient: keychain secret must not be empty")
	}

	script := fmt.Sprintf("add-generic-password -U -s \"%s\" -a \"%s\" -X %s\n", svc, acct, hex.EncodeToString([]byte(secret)))
	cmd := exec.Command(k.binPath(), "-i")
	cmd.Stdin = strings.NewReader(script)
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		return fmt.Errorf("keychain set failed: %w (%s)", err, strings.TrimSpace(stderr.String()))
	}
	if errText := strings.TrimSpace(stderr.String()); errText != "" && strings.Contains(strings.ToLower(errText), "error") {
		return fmt.Errorf("keychain set error: %s", errText)
	}
	return nil
}

// Get reads a generic password from macOS Keychain.
func (k *MacOSKeychain) Get(service, account string) (string, error) {
	svc, err := sanitizeKeychainArg("service", k.resolveService(service))
	if err != nil {
		return "", err
	}
	acct, err := sanitizeKeychainArg("account", account)
	if err != nil {
		return "", err
	}

	cmd := exec.Command(k.binPath(), "find-generic-password", "-w", "-s", svc, "-a", acct)
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		var exitErr *exec.ExitError
		if errors.As(err, &exitErr) && exitErr.ExitCode() == 44 {
			return "", ErrKeychainItemNotFound
		}
		errMsg := strings.ToLower(stderr.String())
		if strings.Contains(errMsg, "could not be found") || strings.Contains(errMsg, "item not found") {
			return "", ErrKeychainItemNotFound
		}
		return "", fmt.Errorf("keychain get failed: %w (%s)", err, strings.TrimSpace(stderr.String()))
	}
	val := strings.TrimRight(stdout.String(), "\r\n")
	if val == "" {
		return "", ErrKeychainItemNotFound
	}
	return val, nil
}

// Delete removes a generic password from macOS Keychain.
func (k *MacOSKeychain) Delete(service, account string) error {
	svc, err := sanitizeKeychainArg("service", k.resolveService(service))
	if err != nil {
		return err
	}
	acct, err := sanitizeKeychainArg("account", account)
	if err != nil {
		return err
	}

	cmd := exec.Command(k.binPath(), "delete-generic-password", "-s", svc, "-a", acct)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		var exitErr *exec.ExitError
		if errors.As(err, &exitErr) && exitErr.ExitCode() == 44 {
			return nil
		}
		errMsg := strings.ToLower(stderr.String())
		if strings.Contains(errMsg, "could not be found") || strings.Contains(errMsg, "item not found") {
			return nil
		}
		return fmt.Errorf("keychain delete failed: %w (%s)", err, strings.TrimSpace(stderr.String()))
	}
	return nil
}

func newPlatformKeychain(service string) KeychainStore { return NewMacOSKeychain(service) }

func defaultDevicePlatform() string { return "macos" }

func defaultDeviceName() string { return "MacBook · 云枢" }
