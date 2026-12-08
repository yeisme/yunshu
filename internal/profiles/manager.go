package profiles

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"
	"unicode/utf8"

	"yunshu/internal/model"
	"yunshu/internal/store"
)

const catalogue = "profiles.json"

// Manager keeps the catalogue in cfgDir (the Yunshu configuration directory).
// defaultDBPath is the legacy database location, independent of cfgDir.
type Manager struct {
	cfgDir        string
	defaultDBPath string
	clock         func() time.Time
}

func NewManager(cfgDir, defaultDBPath string, clock func() time.Time) *Manager {
	return &Manager{cfgDir: cfgDir, defaultDBPath: defaultDBPath, clock: clock}
}

func (m *Manager) timestamp() string { return m.clock().In(model.Shanghai).Format(time.RFC3339) }

// A separate, stable lock file survives replacement of profiles.json. Both
// executables hold it through the entire read/modify/rename operation.
func (m *Manager) lock() (*os.File, error) {
	if m.cfgDir == "" || m.defaultDBPath == "" || m.clock == nil {
		return nil, errors.New("profiles require a configuration directory, default database and clock")
	}
	if err := os.MkdirAll(m.cfgDir, 0700); err != nil {
		return nil, err
	}
	f, err := os.OpenFile(filepath.Join(m.cfgDir, catalogue+".lock"), os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return nil, err
	}
	if err := lockCatalogue(f); err != nil {
		f.Close()
		return nil, err
	}
	return f, nil
}

func (m *Manager) dbPath(id string) string {
	return filepath.Join(m.cfgDir, "profiles", id, "yunshu.db")
}

// load bootstraps or repairs default metadata without touching the legacy DB.
// The caller holds the catalogue lock.
func (m *Manager) load() (ProfilesState, error) {
	var state ProfilesState
	raw, err := os.ReadFile(filepath.Join(m.cfgDir, catalogue))
	switch {
	case err == nil:
		if err := json.Unmarshal(raw, &state); err != nil {
			return ProfilesState{}, fmt.Errorf("read %s: %w", catalogue, err)
		}
	case !errors.Is(err, os.ErrNotExist):
		return ProfilesState{}, err
	}
	changed := false
	seen := make(map[string]bool, len(state.Profiles))
	for i := range state.Profiles {
		p := &state.Profiles[i]
		if seen[p.ProfileID] {
			return ProfilesState{}, fmt.Errorf("duplicate profile ID %q", p.ProfileID)
		}
		seen[p.ProfileID] = true
		if p.ProfileID == DefaultID {
			if p.Name == "" {
				p.Name = "默认账本"
				changed = true
			}
			if p.CreatedAt == "" {
				p.CreatedAt = m.timestamp()
				changed = true
			}
			if !p.IsDefault || p.DBPath != m.defaultDBPath || p.ArchivedAt != "" {
				p.IsDefault, p.DBPath, p.ArchivedAt = true, m.defaultDBPath, ""
				changed = true
			}
			continue
		}
		suffix, ok := strings.CutPrefix(p.ProfileID, "prf_")
		if !ok || suffix == "" || strings.Trim(suffix, "0123456789abcdefABCDEF") != "" || p.IsDefault || p.DBPath != m.dbPath(p.ProfileID) {
			return ProfilesState{}, fmt.Errorf("invalid ledger location for profile %q", p.ProfileID)
		}
	}
	if !seen[DefaultID] {
		p := ProfileRecord{ProfileID: DefaultID, Name: "默认账本", DBPath: m.defaultDBPath, IsDefault: true, CreatedAt: m.timestamp(), ShareMode: "private", ShareRole: "owner"}
		state.Profiles = append([]ProfileRecord{p}, state.Profiles...)
		changed = true
	}
	if state.ActiveProfileID == "" {
		state.ActiveProfileID = DefaultID
		changed = true
	}
	if _, err := state.available(state.ActiveProfileID); err != nil {
		return ProfilesState{}, err
	}
	if changed {
		return state, m.save(state)
	}
	return state, nil
}

func (m *Manager) save(state ProfilesState) error {
	f, err := os.CreateTemp(m.cfgDir, ".profiles-*.tmp") // private (0600), same filesystem
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	err = json.NewEncoder(f).Encode(state)
	if err == nil {
		err = f.Sync()
	}
	if err = errors.Join(err, f.Close()); err != nil {
		return err
	}
	return os.Rename(f.Name(), filepath.Join(m.cfgDir, catalogue))
}

func (m *Manager) List() (ProfilesState, error) {
	lock, err := m.lock()
	if err != nil {
		return ProfilesState{}, err
	}
	defer lock.Close()
	return m.load()
}

func (state ProfilesState) available(id string) (*ProfileRecord, error) {
	for i := range state.Profiles {
		p := &state.Profiles[i]
		if p.ProfileID == id {
			if p.ArchivedAt != "" {
				return nil, fmt.Errorf("profile %q is archived", id)
			}
			return p, nil
		}
	}
	return nil, fmt.Errorf("unknown profile %q", id)
}

func (state ProfilesState) validateName(name, exceptID string) error {
	if name == "" || !utf8.ValidString(name) || utf8.RuneCountInString(name) > 60 {
		return errors.New("profile name must contain 1 to 60 characters")
	}
	for _, p := range state.Profiles {
		if p.ProfileID != exceptID && p.ArchivedAt == "" && strings.EqualFold(name, p.Name) {
			return fmt.Errorf("profile name %q is in use", name)
		}
	}
	return nil
}

func (m *Manager) Create(name, icon string) (ProfileRecord, error) {
	lock, err := m.lock()
	if err != nil {
		return ProfileRecord{}, err
	}
	defer lock.Close()
	state, err := m.load()
	if err != nil {
		return ProfileRecord{}, err
	}
	name = strings.TrimSpace(name)
	if err := state.validateName(name, ""); err != nil {
		return ProfileRecord{}, err
	}
	var nonce [16]byte
	rand.Read(nonce[:])
	id := "prf_" + hex.EncodeToString(nonce[:])
	p := ProfileRecord{ProfileID: id, Name: name, Icon: icon, DBPath: m.dbPath(id), CreatedAt: m.timestamp(), ShareMode: "private", ShareRole: "owner"}
	dir := filepath.Dir(p.DBPath)
	if err := os.MkdirAll(filepath.Dir(dir), 0700); err != nil {
		return ProfileRecord{}, err
	}
	// Exclusive creation ensures cleanup can only remove our unpublished files.
	if err := os.Mkdir(dir, 0700); err != nil {
		return ProfileRecord{}, err
	}
	if err = os.Mkdir(filepath.Join(dir, "attachments"), 0700); err == nil {
		var st *store.Store
		if st, err = store.OpenStore(p.DBPath); err == nil {
			err = st.Close()
		}
	}
	if err == nil {
		state.Profiles = append(state.Profiles, p)
		err = m.save(state)
	}
	if err != nil {
		return ProfileRecord{}, errors.Join(err, os.RemoveAll(dir))
	}
	return p, nil
}

// update serializes selection and edits with create and list across processes.
func (m *Manager) update(id string, edit func(*ProfilesState, *ProfileRecord) error) (ProfileRecord, error) {
	lock, err := m.lock()
	if err != nil {
		return ProfileRecord{}, err
	}
	defer lock.Close()
	state, err := m.load()
	if err != nil {
		return ProfileRecord{}, err
	}
	p, err := state.available(id)
	if err != nil {
		return ProfileRecord{}, err
	}
	if err := edit(&state, p); err != nil {
		return ProfileRecord{}, err
	}
	return *p, nil
}

func (m *Manager) Rename(profileID, name, icon string) (ProfileRecord, error) {
	return m.update(profileID, func(state *ProfilesState, p *ProfileRecord) error {
		name = strings.TrimSpace(name)
		if err := state.validateName(name, profileID); err != nil {
			return err
		}
		p.Name, p.Icon = name, icon
		return m.save(*state)
	})
}

func (m *Manager) SetActive(profileID string) (ProfileRecord, error) {
	return m.SetActiveWith(profileID, nil)
}

func (m *Manager) UpdateProfileSharing(id, shareMode, shareRole string) (ProfileRecord, error) {
	if shareMode != "private" && shareMode != "shared_owner" && shareMode != "shared_member" {
		return ProfileRecord{}, fmt.Errorf("%s: invalid share_mode %q", model.CodeInvalidArgument, shareMode)
	}
	if shareRole != "owner" && shareRole != "editor" && shareRole != "viewer" {
		return ProfileRecord{}, fmt.Errorf("%s: invalid share_role %q", model.CodeInvalidArgument, shareRole)
	}
	if id == DefaultID && shareRole == "viewer" {
		return ProfileRecord{}, fmt.Errorf("%s: the default profile cannot be a viewer", model.CodeInvalidArgument)
	}
	return m.update(id, func(state *ProfilesState, p *ProfileRecord) error {
		p.ShareMode, p.ShareRole = shareMode, shareRole
		switch shareMode {
		case "private":
			p.ShareRole, p.ShareGroupID = "owner", ""
		case "shared_owner":
			if p.ShareGroupID == "" {
				var nonce [16]byte
				if _, err := rand.Read(nonce[:]); err != nil {
					return err
				}
				p.ShareGroupID = "grp_" + hex.EncodeToString(nonce[:])
			}
		}
		return m.save(*state)
	})
}

// SetActiveWith also binds the selection to a live shell. apply runs with the
// catalogue locked, even when another process already selected profileID. On
// error it must leave the previous store bound. It must not reenter Manager.
func (m *Manager) SetActiveWith(profileID string, apply func(ProfileRecord) error) (ProfileRecord, error) {
	return m.update(profileID, func(state *ProfilesState, p *ProfileRecord) error {
		previous := state.ActiveProfileID
		if previous == profileID {
			if apply == nil {
				return nil
			}
			return apply(*p)
		}
		state.ActiveProfileID = profileID
		if err := m.save(*state); err != nil || apply == nil {
			return err
		}
		if err := apply(*p); err != nil {
			state.ActiveProfileID = previous
			return errors.Join(err, m.save(*state))
		}
		return nil
	})
}

func (m *Manager) Archive(profileID string) (ProfileRecord, error) {
	return m.update(profileID, func(state *ProfilesState, p *ProfileRecord) error {
		if p.IsDefault || p.ProfileID == state.ActiveProfileID {
			return errors.New("cannot archive the default or active profile")
		}
		p.ArchivedAt = m.timestamp()
		return m.save(*state)
	})
}

// ProfileIDForDBPath resolves the profile ID associated with dbPath without
// modifying profiles.json or opening any ledger database. Returns DefaultID if
// no matching custom profile is found.
func (m *Manager) ProfileIDForDBPath(dbPath string) (string, error) {
	target := normalizeProfileDBPath(dbPath)
	if target == "" || target == ":memory:" {
		return DefaultID, nil
	}
	if m == nil {
		return DefaultID, nil
	}
	if m.defaultDBPath != "" && normalizeProfileDBPath(m.defaultDBPath) == target {
		return DefaultID, nil
	}
	if m.cfgDir != "" {
		raw, err := os.ReadFile(filepath.Join(m.cfgDir, catalogue))
		switch {
		case err == nil:
			var state ProfilesState
			if uErr := json.Unmarshal(raw, &state); uErr != nil {
				return "", fmt.Errorf("read %s: %w", catalogue, uErr)
			}
			for _, p := range state.Profiles {
				if normalizeProfileDBPath(p.DBPath) == target {
					if strings.TrimSpace(p.ProfileID) != "" {
						return p.ProfileID, nil
					}
					return DefaultID, nil
				}
			}
		case !errors.Is(err, os.ErrNotExist):
			return "", err
		}
		// Fallback: infer prf_<hex> from <cfgDir>/profiles/<id>/yunshu.db layout.
		profilesRoot := normalizeProfileDBPath(filepath.Join(m.cfgDir, "profiles"))
		if rel, err := filepath.Rel(profilesRoot, target); err == nil {
			parts := strings.Split(filepath.ToSlash(rel), "/")
			if len(parts) == 2 && parts[1] == "yunshu.db" {
				if suffix, ok := strings.CutPrefix(parts[0], "prf_"); ok && suffix != "" && strings.Trim(suffix, "0123456789abcdefABCDEF") == "" {
					return parts[0], nil
				}
			}
		}
	}
	return DefaultID, nil
}

func normalizeProfileDBPath(raw string) string {
	p := strings.TrimSpace(raw)
	if p == "" || p == ":memory:" {
		return p
	}
	abs, err := filepath.Abs(p)
	if err == nil {
		p = abs
	}
	if resolved, err := filepath.EvalSymlinks(p); err == nil {
		p = resolved
	} else if dirResolved, err := filepath.EvalSymlinks(filepath.Dir(p)); err == nil {
		p = filepath.Join(dirResolved, filepath.Base(p))
	}
	return filepath.Clean(p)
}
