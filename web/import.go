package main

import "yunshu/internal/importsvc"

// Importer preserves the legacy MyGo namespace; frozen previews, commit,
// and compatibility receipts are handled by the internal services.
type Importer = importsvc.Importer
type ImportResult = importsvc.ImportResult

func newImporter(s *Store) *Importer { return importsvc.NewImporter(s) }
