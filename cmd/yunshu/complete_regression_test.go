package main

import (
	"path/filepath"
	"testing"
)

func TestCompletePreviewCacheIsDatabaseScoped(t *testing.T) {
	hash := "preview-shared"
	left := completePreviewCacheKey(filepath.Join(t.TempDir(), "left.db"), hash)
	right := completePreviewCacheKey(filepath.Join(t.TempDir(), "right.db"), hash)
	if left == right {
		t.Fatal("preview cache keys must include database path")
	}
}
