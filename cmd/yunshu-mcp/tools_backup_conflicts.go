package main

// backupConflictsTools returns the existing backup and sync-conflict registry.
// Those tools live in tools_backup.go because their storage and confirmation
// helpers are shared with the local backup CLI surface.
func backupConflictsTools() []registeredTool {
	return backupTools()
}
