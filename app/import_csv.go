package main

import (
	"fmt"
	"path/filepath"
	"strings"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"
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

func (s *Shell) importControls(c *ui.Context) {
	s.mu.RLock()
	busy, summary := s.importing, s.importSummary
	s.mu.RUnlock()
	ui.Row(c).Gap(10).Padding(4, 24).Children(func() {
		ui.Button(c, "刷新账单").OnClick(s.refreshToday)
		label := "导入 CSV…"
		if busy {
			label = "正在导入…"
		}
		ui.Button(c, label).Disabled(busy || s.ledger == nil || s.window == nil).OnClick(s.startCSVImport)
	})
	if summary != "" {
		ui.Text(c, summary).Padding(4, 24).FontSize(13)
	}
}

func (s *Shell) startCSVImport() {
	s.mu.Lock()
	if s.importing || s.ledger == nil || s.window == nil {
		s.mu.Unlock()
		return
	}
	s.importing, s.importSummary = true, ""
	window := s.window
	s.mu.Unlock()
	// Dialogs dispatch to the main thread; file reads and SQLite never run in
	// the frame callback. Busy stays set through the confirmation and commit.
	go func() {
		result, err := s.selectAndImportCSV(window)
		s.mu.Lock()
		s.importing = false
		switch {
		case err != nil:
			s.importSummary = err.Error()
		case result != nil:
			s.importSummary = importSummary(*result)
		}
		services := s.uiServices
		s.mu.Unlock()
		if result != nil {
			s.refreshToday()
		}
		services.Invalidate()
	}()
}

func (s *Shell) selectAndImportCSV(window *mygo.Window) (*store.ImportResult, error) {
	paths, err := mygo.Dialog.Open(mygo.OpenDialogOptions{
		Parent: window, Title: "选择账单 CSV", ButtonLabel: "读取", Filters: []mygo.FileFilter{{Name: "CSV", Extensions: []string{"csv"}}},
	})
	if err != nil {
		return nil, fmt.Errorf("无法打开文件选择器：%w", err)
	}
	if len(paths) == 0 {
		return nil, nil
	}
	preview, err := s.ledger.previewCSVFile(paths[0])
	if err != nil {
		return nil, fmt.Errorf("无法预览 CSV：%w。若需指定列映射，请使用 Web 导入向导。", err)
	}
	choice, err := mygo.Dialog.Message(mygo.MessageOptions{
		Parent: window, Type: mygo.MessageQuestion, Title: "确认导入",
		Message: filepath.Base(paths[0]),
		Detail:  fmt.Sprintf("读到 %d 条有效记录、%d 条失败记录。重复记录将跳过；未明确标记已确认的记录将进入待确认队列。", len(preview.Drafts), len(preview.Failures)),
		Buttons: []string{"导入", "取消"}, CancelButton: 1, DefaultButton: 1,
	})
	if err != nil {
		return nil, fmt.Errorf("无法确认导入：%w", err)
	}
	if choice.Button != 0 {
		return nil, nil
	}
	result, err := s.ledger.commitCSV(preview)
	if err != nil {
		return nil, fmt.Errorf("导入失败，未写入账单：%w", err)
	}
	return &result, nil
}
