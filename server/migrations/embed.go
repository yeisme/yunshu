package migrations

import _ "embed"

// InitSQL is the canonical initial schema for yunshud.
//
//go:embed 001_init.sql
var InitSQL string
