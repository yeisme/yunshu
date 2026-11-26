//go:build !darwin && !windows

package syncclient

import "errors"

// UnsupportedKeychain is the explicit fallback for platforms without a
// native credential integration. It refuses persistence so refresh tokens are
// never silently written to a plain file or SQLite.
type UnsupportedKeychain struct{}

func (UnsupportedKeychain) Mode() string { return "unsupported_platform" }

func (UnsupportedKeychain) Set(_, _, _ string) error {
	return errors.New("syncclient: secure credential storage is unavailable on this platform")
}

func (UnsupportedKeychain) Get(_, _ string) (string, error) {
	return "", ErrKeychainItemNotFound
}

func (UnsupportedKeychain) Delete(_, _ string) error { return nil }

func newPlatformKeychain(string) KeychainStore { return UnsupportedKeychain{} }

func defaultDevicePlatform() string { return "other" }

func defaultDeviceName() string { return "Other · 云枢" }
