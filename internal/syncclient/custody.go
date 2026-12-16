package syncclient

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"
)

const custodyServiceName = "yunshu.sync"

// CustodyBundle holds sensitive client sync secrets persisted in OS-native credential storage,
// strictly namespaced by (profile_id, hub_id). Never written to plaintext SQLite or localStorage.
type CustodyBundle struct {
	RefreshToken  string `json:"refresh_token"`
	KEKBase64     string `json:"kek_base64"`
	DataKeyBase64 string `json:"data_key_base64"`
}

// KEKBytes decodes KEKBase64 into raw 32-byte key material.
func (b CustodyBundle) KEKBytes() ([]byte, error) {
	if strings.TrimSpace(b.KEKBase64) == "" {
		return nil, nil
	}
	raw, err := base64.RawURLEncoding.DecodeString(strings.TrimSpace(b.KEKBase64))
	if err != nil {
		return nil, fmt.Errorf("syncclient: invalid kek_base64: %w", err)
	}
	return raw, nil
}

// DataKeyBytes decodes DataKeyBase64 into raw 32-byte key material.
func (b CustodyBundle) DataKeyBytes() ([]byte, error) {
	if strings.TrimSpace(b.DataKeyBase64) == "" {
		return nil, nil
	}
	raw, err := base64.RawURLEncoding.DecodeString(strings.TrimSpace(b.DataKeyBase64))
	if err != nil {
		return nil, fmt.Errorf("syncclient: invalid data_key_base64: %w", err)
	}
	return raw, nil
}

// TokenCustody defines the platform-specific secure storage interface for sync secrets.
type TokenCustody interface {
	Mode() string
	Save(profileID, hubID string, bundle CustodyBundle) error
	Load(profileID, hubID string) (CustodyBundle, error)
	Delete(profileID, hubID string) error
}

// CustodyKey constructs the strict per-profile, per-hub credential namespace key.
func CustodyKey(profileID, hubID string) (string, error) {
	p := strings.TrimSpace(profileID)
	h := strings.TrimSpace(hubID)
	if p == "" {
		return "", errors.New("syncclient: profile_id is required for custody key")
	}
	if h == "" {
		return "", errors.New("syncclient: hub_id is required for custody key")
	}
	if strings.ContainsAny(p, "/\\:\r\n\x00") || strings.ContainsAny(h, "/\\:\r\n\x00") {
		return "", errors.New("syncclient: invalid characters in custody key")
	}
	return fmt.Sprintf("yunshu.sync.%s.%s", p, h), nil
}

func encodeCustodyBundle(bundle CustodyBundle) ([]byte, error) {
	return json.Marshal(bundle)
}

func decodeCustodyBundle(raw []byte) (CustodyBundle, error) {
	var b CustodyBundle
	if err := json.Unmarshal(raw, &b); err != nil {
		return CustodyBundle{}, fmt.Errorf("syncclient: decode custody bundle: %w", err)
	}
	return b, nil
}

// DefaultCustody returns the OS-native custody implementation for the current build target.
func DefaultCustody() TokenCustody {
	return newPlatformCustody()
}

// MemoryCustody is an in-memory TokenCustody for unit tests and ephemeral fallback
// when an OS keychain is unavailable in headless environments.
type MemoryCustody struct {
	mu    sync.RWMutex
	items map[string]CustodyBundle
}

// NewMemoryCustody constructs an empty thread-safe in-memory custody store.
func NewMemoryCustody() *MemoryCustody {
	return &MemoryCustody{items: make(map[string]CustodyBundle)}
}

func (m *MemoryCustody) Mode() string { return "memory" }

func (m *MemoryCustody) Save(profileID, hubID string, bundle CustodyBundle) error {
	key, err := CustodyKey(profileID, hubID)
	if err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.items == nil {
		m.items = make(map[string]CustodyBundle)
	}
	m.items[key] = bundle
	return nil
}

func (m *MemoryCustody) Load(profileID, hubID string) (CustodyBundle, error) {
	key, err := CustodyKey(profileID, hubID)
	if err != nil {
		return CustodyBundle{}, err
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	b, ok := m.items[key]
	if !ok {
		return CustodyBundle{}, ErrCustodyNotFound
	}
	return b, nil
}

func (m *MemoryCustody) Delete(profileID, hubID string) error {
	key, err := CustodyKey(profileID, hubID)
	if err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	delete(m.items, key)
	return nil
}

// FallbackCustody delegates to primary and transparently falls back to an in-memory store
// when the OS credential store returns ErrCustodyUnavailable. Never writes plaintext to disk.
type FallbackCustody struct {
	primary      TokenCustody
	mem          *MemoryCustody
	mu           sync.RWMutex
	usedFallback bool
}

// NewFallbackCustody wraps primary with an in-memory fallback when native custody is unavailable.
func NewFallbackCustody(primary TokenCustody) *FallbackCustody {
	if primary == nil {
		primary = newPlatformCustody()
	}
	return &FallbackCustody{primary: primary, mem: NewMemoryCustody()}
}

func (f *FallbackCustody) Mode() string {
	if f.primary == nil {
		return f.mem.Mode()
	}
	f.mu.RLock()
	fellBack := f.usedFallback
	f.mu.RUnlock()
	if fellBack || f.primary.Mode() == "unavailable" {
		return "memory_fallback"
	}
	return f.primary.Mode()
}

func (f *FallbackCustody) Save(profileID, hubID string, bundle CustodyBundle) error {
	if f.primary != nil {
		err := f.primary.Save(profileID, hubID, bundle)
		if err == nil {
			f.mu.Lock()
			f.usedFallback = false
			f.mu.Unlock()
			return nil
		}
		if !errors.Is(err, ErrCustodyUnavailable) {
			return err
		}
		f.mu.Lock()
		f.usedFallback = true
		f.mu.Unlock()
	}
	return f.mem.Save(profileID, hubID, bundle)
}

func (f *FallbackCustody) Load(profileID, hubID string) (CustodyBundle, error) {
	if f.primary != nil {
		b, err := f.primary.Load(profileID, hubID)
		if err == nil {
			return b, nil
		}
		if !errors.Is(err, ErrCustodyUnavailable) && !errors.Is(err, ErrCustodyNotFound) {
			return CustodyBundle{}, err
		}
		if errors.Is(err, ErrCustodyNotFound) {
			if mb, merr := f.mem.Load(profileID, hubID); merr == nil {
				return mb, nil
			}
			return CustodyBundle{}, ErrCustodyNotFound
		}
	}
	return f.mem.Load(profileID, hubID)
}

func (f *FallbackCustody) Delete(profileID, hubID string) error {
	_ = f.mem.Delete(profileID, hubID)
	if f.primary != nil {
		err := f.primary.Delete(profileID, hubID)
		if err != nil && !errors.Is(err, ErrCustodyUnavailable) && !errors.Is(err, ErrCustodyNotFound) {
			return err
		}
	}
	return nil
}
