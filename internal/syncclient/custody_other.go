//go:build !darwin && !windows && !ios && !android

package syncclient

type unavailableCustody struct{}

func newPlatformCustody() TokenCustody {
	return &unavailableCustody{}
}

func (u *unavailableCustody) Mode() string { return "unavailable" }

func (u *unavailableCustody) Save(profileID, hubID string, bundle CustodyBundle) error {
	if _, err := CustodyKey(profileID, hubID); err != nil {
		return err
	}
	return ErrCustodyUnavailable
}

func (u *unavailableCustody) Load(profileID, hubID string) (CustodyBundle, error) {
	if _, err := CustodyKey(profileID, hubID); err != nil {
		return CustodyBundle{}, err
	}
	return CustodyBundle{}, ErrCustodyUnavailable
}

func (u *unavailableCustody) Delete(profileID, hubID string) error {
	if _, err := CustodyKey(profileID, hubID); err != nil {
		return err
	}
	return nil
}
