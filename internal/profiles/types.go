// Package profiles manages the local ledger catalogue shared by Yunshu's desktop shells.
package profiles

import "encoding/json"

const DefaultID = "default"

// ProfileRecord identifies a ledger and its SQLite file. Archived ledgers keep their files.
type ProfileRecord struct {
	ProfileID    string `json:"profile_id"`
	Name         string `json:"name"`
	Icon         string `json:"icon"`
	DBPath       string `json:"db_path"`
	IsDefault    bool   `json:"is_default"`
	CreatedAt    string `json:"created_at"`
	ArchivedAt   string `json:"archived_at"`
	ShareMode    string `json:"share_mode"`
	ShareRole    string `json:"share_role"`
	ShareGroupID string `json:"share_group_id,omitempty"`
}

// UnmarshalJSON gives catalogues created before sharing the original private-owner semantics.
func (p *ProfileRecord) UnmarshalJSON(data []byte) error {
	type record ProfileRecord
	decoded := record{ShareMode: "private", ShareRole: "owner"}
	if err := json.Unmarshal(data, &decoded); err != nil {
		return err
	}
	*p = ProfileRecord(decoded)
	return nil
}

// ProfilesState includes archived profiles and the selected ledger for the next launch.
type ProfilesState struct {
	ActiveProfileID string          `json:"active_profile_id"`
	Profiles        []ProfileRecord `json:"profiles"`
}
