//go:build ios || android

package syncclient

import (
	"errors"
	"fmt"

	"github.com/egoist/mygo"
)

type mobileKeystoreCustody struct {
	secrets mygo.SecretsModule
}

func newPlatformCustody() TokenCustody {
	return &mobileKeystoreCustody{
		secrets: mygo.Secrets.Service(custodyServiceName),
	}
}

func (m *mobileKeystoreCustody) Mode() string { return "mobile_keystore" }

func (m *mobileKeystoreCustody) Save(profileID, hubID string, bundle CustodyBundle) error {
	key, err := CustodyKey(profileID, hubID)
	if err != nil {
		return err
	}
	raw, err := encodeCustodyBundle(bundle)
	if err != nil {
		return err
	}
	if err := m.secrets.Set(key, raw); err != nil {
		if errors.Is(err, errors.ErrUnsupported) {
			return ErrCustodyUnavailable
		}
		return fmt.Errorf("syncclient: mobile keystore save: %w", err)
	}
	return nil
}

func (m *mobileKeystoreCustody) Load(profileID, hubID string) (CustodyBundle, error) {
	key, err := CustodyKey(profileID, hubID)
	if err != nil {
		return CustodyBundle{}, err
	}
	raw, err := m.secrets.Get(key)
	if err != nil {
		if errors.Is(err, mygo.ErrSecretNotFound) {
			return CustodyBundle{}, ErrCustodyNotFound
		}
		if errors.Is(err, errors.ErrUnsupported) {
			return CustodyBundle{}, ErrCustodyUnavailable
		}
		return CustodyBundle{}, fmt.Errorf("syncclient: mobile keystore load: %w", err)
	}
	return decodeCustodyBundle(raw)
}

func (m *mobileKeystoreCustody) Delete(profileID, hubID string) error {
	key, err := CustodyKey(profileID, hubID)
	if err != nil {
		return err
	}
	if err := m.secrets.Delete(key); err != nil {
		if errors.Is(err, mygo.ErrSecretNotFound) {
			return nil
		}
		if errors.Is(err, errors.ErrUnsupported) {
			return ErrCustodyUnavailable
		}
		return fmt.Errorf("syncclient: mobile keystore delete: %w", err)
	}
	return nil
}
