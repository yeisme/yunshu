package desktop

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sync"

	"yunshu/internal/app"
	"yunshu/internal/profiles"
	"yunshu/internal/store"
)

// The runtime owns the store pointer (and any other shell consumers of it).
// Keep only explicitly installed callbacks in the registry.
var profileStoreSwitchers sync.Map // *Service -> func(string) (*store.Store, error)

// SetProfileStoreSwitcher installs the shell callback for switching ledgers.
// It must open dbPath and publish that handle to Runtime.Store and its other
// consumers, or leave the old handle bound on error. Service closes the old
// handle after publication. Passing nil unregisters the callback.
func (s *Service) SetProfileStoreSwitcher(fn func(dbPath string) (*store.Store, error)) {
	if fn == nil {
		profileStoreSwitchers.Delete(s)
		return
	}
	profileStoreSwitchers.Store(s, fn)
}

// Resolve both paths from configuration on every launch. Runtime.Store may
// already be a non-default profile, so its parent cannot locate the catalogue.
func (s *Service) profileManager() (*profiles.Manager, error) {
	cfg, err := os.UserConfigDir()
	if err != nil {
		return nil, err
	}
	legacy, err := store.UserDBPath()
	if err != nil {
		return nil, err
	}
	return profiles.NewManager(filepath.Join(cfg, store.AppName), legacy, s.rt.Clock()), nil
}

func (s *Service) ListProfiles() (profiles.ProfilesState, error) {
	mgr, err := s.profileManager()
	if err != nil {
		return profiles.ProfilesState{}, err
	}
	return mgr.List()
}

func (s *Service) CreateProfile(name, icon string) (profiles.ProfileRecord, error) {
	mgr, err := s.profileManager()
	if err != nil {
		return profiles.ProfileRecord{}, err
	}
	return mgr.Create(name, icon)
}

func (s *Service) RenameProfile(profileID, name, icon string) (profiles.ProfileRecord, error) {
	mgr, err := s.profileManager()
	if err != nil {
		return profiles.ProfileRecord{}, err
	}
	return mgr.Rename(profileID, name, icon)
}

func (s *Service) UpdateProfileSharing(id, shareMode, shareRole string) (profiles.ProfileRecord, error) {
	mgr, err := s.profileManager()
	if err != nil {
		return profiles.ProfileRecord{}, err
	}
	record, err := mgr.UpdateProfileSharing(id, shareMode, shareRole)
	if err != nil {
		return profiles.ProfileRecord{}, app.MapError(err)
	}
	return record, nil
}

func (s *Service) SwitchProfile(profileID string) (profiles.ProfileRecord, error) {
	mgr, err := s.profileManager()
	if err != nil {
		return profiles.ProfileRecord{}, err
	}
	var closeErr error
	selected, err := mgr.SetActiveWith(profileID, func(p profiles.ProfileRecord) error {
		old, err := s.rt.Store()
		if err != nil {
			return err
		}
		if old != nil && old.Path() == p.DBPath {
			return nil
		}
		callback, ok := profileStoreSwitchers.Load(s)
		if !ok {
			return errors.New("profile store switcher is not installed")
		}
		// OpenStore creates missing files. A missing ledger must surface as
		// an error instead of silently presenting an empty replacement.
		info, err := os.Stat(p.DBPath)
		if err != nil {
			return err
		}
		if !info.Mode().IsRegular() {
			return fmt.Errorf("invalid profile database: %s", p.DBPath)
		}
		next, err := callback.(func(string) (*store.Store, error))(p.DBPath)
		if err != nil {
			return err
		}
		bound, err := s.rt.Store()
		if err != nil {
			return err
		}
		if next == nil || next != bound || next.Path() != p.DBPath {
			if next != nil && next != bound && next != old {
				_ = next.Close()
			}
			return errors.New("profile switcher did not bind the requested store")
		}
		// Close checkpoints the old WAL. After publication, any close error
		// belongs to cleanup: the selected profile must still match Runtime.
		closeErr = old.Close()
		return nil
	})
	if closeErr != nil {
		return selected, fmt.Errorf("switched to %s, closing previous ledger: %w", selected.ProfileID, closeErr)
	}
	return selected, err
}

func (s *Service) ArchiveProfile(profileID string) (profiles.ProfileRecord, error) {
	mgr, err := s.profileManager()
	if err != nil {
		return profiles.ProfileRecord{}, err
	}
	return mgr.Archive(profileID)
}
