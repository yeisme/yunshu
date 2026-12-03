// Package profiles manages the local ledger catalogue shared by Yunshu's desktop shells.
package profiles

const DefaultID = "default"

// ProfileRecord identifies a ledger and its SQLite file. Archived ledgers keep their files.
type ProfileRecord struct {
	ProfileID  string `json:"profile_id"`
	Name       string `json:"name"`
	Icon       string `json:"icon"`
	DBPath     string `json:"db_path"`
	IsDefault  bool   `json:"is_default"`
	CreatedAt  string `json:"created_at"`
	ArchivedAt string `json:"archived_at"`
}

// ProfilesState includes archived profiles and the selected ledger for the next launch.
type ProfilesState struct {
	ActiveProfileID string          `json:"active_profile_id"`
	Profiles        []ProfileRecord `json:"profiles"`
}
