package main

import (
	"fmt"
	"path/filepath"
	"strings"

	"yunshu/internal/store"
)

func (s *localToday) previewCSVFile(path string) (preview store.ImportPreview, err error) {
	if !strings.EqualFold(filepath.Ext(path), ".csv") {
		return preview, fmt.Errorf("请选择 .csv 文件")
	}
	err = s.withStore(func(db *store.Store) error {
		var err error
		preview, err = store.NewImporter(db).PreviewCSVFile(path)
		return err
	})
	return preview, err
}

func (s *localToday) commitCSV(preview store.ImportPreview) (result store.ImportResult, err error) {
	err = s.withStore(func(db *store.Store) error {
		var err error
		result, err = store.NewImporter(db).CommitImport(preview)
		return err
	})
	return result, err
}

func importSummary(result store.ImportResult) string {
	return fmt.Sprintf("导入 %d 条 / 失败 %d 条 / 待确认 %d 条 / 重复跳过 %d 条",
		result.Imported, len(result.FailureReport), result.Pending, result.Duplicates)
}
