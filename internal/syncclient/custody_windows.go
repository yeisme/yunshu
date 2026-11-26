//go:build windows

package syncclient

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows/registry"
)

const windowsCredentialRegistryPath = `Software\Yunshu\Credentials`

// WindowsDPAPI stores refresh tokens as DPAPI-protected binary values in the
// current user's registry hive. DPAPI binds decryption to the Windows user
// profile, while the registry value contains only ciphertext. No plaintext
// refresh token is written to a file or SQLite database.
type WindowsDPAPI struct {
	Service string
}

// NewWindowsDPAPI constructs the per-user DPAPI credential backend.
func NewWindowsDPAPI(service string) *WindowsDPAPI {
	if strings.TrimSpace(service) == "" {
		service = DefaultKeychainService
	}
	return &WindowsDPAPI{Service: strings.TrimSpace(service)}
}

func (k *WindowsDPAPI) resolveService(service string) string {
	if strings.TrimSpace(service) != "" {
		return strings.TrimSpace(service)
	}
	if strings.TrimSpace(k.Service) != "" {
		return strings.TrimSpace(k.Service)
	}
	return DefaultKeychainService
}

func (k *WindowsDPAPI) Mode() string { return "windows_dpapi" }

func (k *WindowsDPAPI) registryKey(service string) (registry.Key, error) {
	serviceHash := sha256.Sum256([]byte(service))
	path := windowsCredentialRegistryPath + `\` + hex.EncodeToString(serviceHash[:])
	key, _, err := registry.CreateKey(registry.CURRENT_USER, path, registry.SET_VALUE|registry.QUERY_VALUE)
	return key, err
}

func windowsCredentialValueName(account string) string {
	accountHash := sha256.Sum256([]byte(account))
	return hex.EncodeToString(accountHash[:])
}

func windowsCredentialEntropy(service, account string) []byte {
	// Account/service names are public identifiers. Binding them as optional
	// entropy prevents a ciphertext copied to another registry value from being
	// accepted by this backend even under the same Windows profile.
	h := sha256.New()
	_, _ = h.Write([]byte(service))
	_, _ = h.Write([]byte{0})
	_, _ = h.Write([]byte(account))
	return h.Sum(nil)
}

type windowsDataBlob struct {
	cbData uint32
	pbData *byte
}

var (
	crypt32                = syscall.NewLazyDLL("Crypt32.dll")
	procCryptProtectData   = crypt32.NewProc("CryptProtectData")
	procCryptUnprotectData = crypt32.NewProc("CryptUnprotectData")
	kernel32               = syscall.NewLazyDLL("Kernel32.dll")
	procLocalFree          = kernel32.NewProc("LocalFree")
)

// The wrappers below use the Windows ABI directly so this backend stays
// cgo-free and can be cross-compiled from macOS.
func windowsBlob(data []byte) windowsDataBlob {
	if len(data) == 0 {
		return windowsDataBlob{}
	}
	return windowsDataBlob{cbData: uint32(len(data)), pbData: &data[0]}
}

func cryptProtectData(plaintext, entropy []byte) ([]byte, error) {
	in := windowsBlob(plaintext)
	optionalEntropy := windowsBlob(entropy)
	var out windowsDataBlob
	r, _, err := procCryptProtectData.Call(
		uintptr(unsafe.Pointer(&in)), 0,
		uintptr(unsafe.Pointer(&optionalEntropy)), 0, 0, 0,
		uintptr(unsafe.Pointer(&out)),
	)
	if r == 0 {
		return nil, fmt.Errorf("CryptProtectData: %w", err)
	}
	defer procLocalFree.Call(uintptr(unsafe.Pointer(out.pbData)))
	protected := make([]byte, out.cbData)
	copy(protected, unsafe.Slice(out.pbData, out.cbData))
	return protected, nil
}

func cryptUnprotectData(ciphertext, entropy []byte) ([]byte, error) {
	in := windowsBlob(ciphertext)
	optionalEntropy := windowsBlob(entropy)
	var out windowsDataBlob
	r, _, err := procCryptUnprotectData.Call(
		uintptr(unsafe.Pointer(&in)), 0,
		uintptr(unsafe.Pointer(&optionalEntropy)), 0, 0, 0,
		uintptr(unsafe.Pointer(&out)),
	)
	if r == 0 {
		return nil, fmt.Errorf("CryptUnprotectData: %w", err)
	}
	defer procLocalFree.Call(uintptr(unsafe.Pointer(out.pbData)))
	plaintext := make([]byte, out.cbData)
	copy(plaintext, unsafe.Slice(out.pbData, out.cbData))
	return plaintext, nil
}

func (k *WindowsDPAPI) Set(service, account, secret string) error {
	service = k.resolveService(service)
	if strings.TrimSpace(account) == "" {
		return errors.New("syncclient: DPAPI account is required")
	}
	if secret == "" {
		return errors.New("syncclient: DPAPI secret must not be empty")
	}
	protected, err := cryptProtectData([]byte(secret), windowsCredentialEntropy(service, account))
	if err != nil {
		return err
	}
	key, err := k.registryKey(service)
	if err != nil {
		return fmt.Errorf("syncclient: open DPAPI registry key: %w", err)
	}
	defer key.Close()
	if err := key.SetBinaryValue(windowsCredentialValueName(account), protected); err != nil {
		return fmt.Errorf("syncclient: write DPAPI credential: %w", err)
	}
	return nil
}

func (k *WindowsDPAPI) Get(service, account string) (string, error) {
	service = k.resolveService(service)
	if strings.TrimSpace(account) == "" {
		return "", errors.New("syncclient: DPAPI account is required")
	}
	path := windowsCredentialRegistryPath + `\` + hex.EncodeToString(sha256Bytes(service))
	key, err := registry.OpenKey(registry.CURRENT_USER, path, registry.QUERY_VALUE)
	if err != nil {
		if errors.Is(err, syscall.ERROR_FILE_NOT_FOUND) {
			return "", ErrKeychainItemNotFound
		}
		return "", fmt.Errorf("syncclient: open DPAPI registry key: %w", err)
	}
	defer key.Close()
	ciphertext, _, err := key.GetBinaryValue(windowsCredentialValueName(account))
	if err != nil {
		if errors.Is(err, syscall.ERROR_FILE_NOT_FOUND) {
			return "", ErrKeychainItemNotFound
		}
		return "", fmt.Errorf("syncclient: read DPAPI credential: %w", err)
	}
	plaintext, err := cryptUnprotectData(ciphertext, windowsCredentialEntropy(service, account))
	if err != nil {
		return "", err
	}
	if len(plaintext) == 0 {
		return "", ErrKeychainItemNotFound
	}
	return string(plaintext), nil
}

func (k *WindowsDPAPI) Delete(service, account string) error {
	service = k.resolveService(service)
	if strings.TrimSpace(account) == "" {
		return errors.New("syncclient: DPAPI account is required")
	}
	path := windowsCredentialRegistryPath + `\` + hex.EncodeToString(sha256Bytes(service))
	key, err := registry.OpenKey(registry.CURRENT_USER, path, registry.SET_VALUE|registry.QUERY_VALUE)
	if err != nil {
		if errors.Is(err, syscall.ERROR_FILE_NOT_FOUND) {
			return nil
		}
		return fmt.Errorf("syncclient: open DPAPI registry key: %w", err)
	}
	defer key.Close()
	if err := key.DeleteValue(windowsCredentialValueName(account)); err != nil && !errors.Is(err, syscall.ERROR_FILE_NOT_FOUND) {
		return fmt.Errorf("syncclient: delete DPAPI credential: %w", err)
	}
	return nil
}

func sha256Bytes(value string) []byte {
	h := sha256.Sum256([]byte(value))
	return h[:]
}

func newPlatformKeychain(service string) KeychainStore { return NewWindowsDPAPI(service) }

func defaultDevicePlatform() string { return "windows" }

func defaultDeviceName() string { return "Windows · 云枢" }
