package main

import "yunshu/internal/profiles"

// Profiles manages local SQLite ledgers for this desktop user.
type Profiles struct{}

// ListProfiles includes the active selection and archived ledgers.
func (Profiles) ListProfiles() (profiles.ProfilesState, error) {
	logCall("Profiles.ListProfiles")
	return shared.ListProfiles()
}

// CreateProfile creates an empty ledger with its own attachment directory.
func (Profiles) CreateProfile(name, icon string) (profiles.ProfileRecord, error) {
	logCall("Profiles.CreateProfile")
	return shared.CreateProfile(name, icon)
}

// RenameProfile updates the ledger's display name and icon.
func (Profiles) RenameProfile(profileID, name, icon string) (profiles.ProfileRecord, error) {
	logCall("Profiles.RenameProfile")
	return shared.RenameProfile(profileID, name, icon)
}

// SwitchProfile selects a ledger and binds its SQLite store to the shell.
func (Profiles) SwitchProfile(profileID string) (profiles.ProfileRecord, error) {
	logCall("Profiles.SwitchProfile")
	return shared.SwitchProfile(profileID)
}

// ArchiveProfile archives an inactive ledger and retains its files.
func (Profiles) ArchiveProfile(profileID string) (profiles.ProfileRecord, error) {
	logCall("Profiles.ArchiveProfile")
	return shared.ArchiveProfile(profileID)
}

// UpdateProfileSharing updates a ledger's sharing mode ("private"|"shared_owner"|"shared_member") and role ("owner"|"editor"|"viewer").
func (Profiles) UpdateProfileSharing(profileID, shareMode, shareRole string) (profiles.ProfileRecord, error) {
	logCall("Profiles.UpdateProfileSharing")
	return shared.UpdateProfileSharing(profileID, shareMode, shareRole)
}
