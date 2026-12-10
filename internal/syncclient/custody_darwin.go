//go:build darwin && !ios

package syncclient

import (
	"bytes"
	"encoding/base64"
	"fmt"
	"os/exec"
	"strings"
)

type darwinKeychainCustody struct{}

func newPlatformCustody() TokenCustody {
	return &darwinKeychainCustody{}
}

func (d *darwinKeychainCustody) Mode() string { return "macos_keychain" }

func (d *darwinKeychainCustody) Save(profileID, hubID string, bundle CustodyBundle) error {
	key, err := CustodyKey(profileID, hubID)
	if err != nil {
		return err
	}
	raw, err := encodeCustodyBundle(bundle)
	if err != nil {
		return err
	}
	encoded := base64.RawURLEncoding.EncodeToString(raw)
	// Pass secret via stdin ("security -i") so the payload never appears in argv/ps listings.
	script := fmt.Sprintf("add-generic-password -U -s %q -a %q -w %q\n", custodyServiceName, key, encoded)
	cmd := exec.Command("/usr/bin/security", "-i")
	cmd.Stdin = strings.NewReader(script)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		msg := strings.TrimSpace(stderr.String())
		if strings.Contains(msg, "User interaction is not allowed") || strings.Contains(msg, "keychain") {
			return fmt.Errorf("%w: %s", ErrCustodyUnavailable, msg)
		}
		return fmt.Errorf("syncclient: macOS keychain save failed: %w (%s)", err, msg)
	}
	return nil
}

func (d *darwinKeychainCustody) Load(profileID, hubID string) (CustodyBundle, error) {
	key, err := CustodyKey(profileID, hubID)
	if err != nil {
		return CustodyBundle{}, err
	}
	cmd := exec.Command("/usr/bin/security", "find-generic-password", "-s", custodyServiceName, "-a", key, "-w")
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		msg := strings.TrimSpace(stderr.String())
		if strings.Contains(msg, "could not be found") || strings.Contains(msg, "SecKeychainSearchCopyNext") {
			return CustodyBundle{}, ErrCustodyNotFound
		}
		if strings.Contains(msg, "User interaction is not allowed") {
			return CustodyBundle{}, fmt.Errorf("%w: %s", ErrCustodyUnavailable, msg)
		}
		return CustodyBundle{}, fmt.Errorf("syncclient: macOS keychain load failed: %w (%s)", err, msg)
	}
	encoded := strings.TrimSpace(stdout.String())
	raw, err := base64.RawURLEncoding.DecodeString(encoded)
	if err != nil {
		return CustodyBundle{}, fmt.Errorf("syncclient: corrupt keychain entry: %w", err)
	}
	return decodeCustodyBundle(raw)
}

func (d *darwinKeychainCustody) Delete(profileID, hubID string) error {
	key, err := CustodyKey(profileID, hubID)
	if err != nil {
		return err
	}
	cmd := exec.Command("/usr/bin/security", "delete-generic-password", "-s", custodyServiceName, "-a", key)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		msg := strings.TrimSpace(stderr.String())
		if strings.Contains(msg, "could not be found") {
			return nil
		}
		return fmt.Errorf("syncclient: macOS keychain delete failed: %w (%s)", err, msg)
	}
	return nil
}
