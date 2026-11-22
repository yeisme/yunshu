package main

import "yunshu/internal/store"

type ImportMapping = store.ImportMapping
type ImportFailure = store.ImportFailure
type ImportDraft = store.ImportDraft
type ImportPreview = store.ImportPreview
type ImportResult = store.ImportResult

// Importer keeps previews server-side: commit cannot promote or alter a submitted draft.
type Importer struct{ service *store.Importer }

func newImporter(s *Store) *Importer                       { return &Importer{service: store.NewImporter(s)} }
func (i *Importer) ConfigureMapping(mapping ImportMapping) { i.service.ConfigureMapping(mapping) }

// ConfigureSource identifies an upstream source across exports in this importer session.
func (i *Importer) ConfigureSource(sourceID string) { i.service.ConfigureSource(sourceID) }
func (i *Importer) PreviewCSV(pathOrContent string) (ImportPreview, error) {
	return i.service.PreviewCSV(pathOrContent)
}
func (i *Importer) CommitImport(batch ImportPreview) (ImportResult, error) {
	return i.service.CommitImport(batch)
}
