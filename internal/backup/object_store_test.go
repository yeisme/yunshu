package backup

import (
	"bytes"
	"context"
	"io"
	"strings"
	"testing"
)

func TestLocalObjectStoreRoundTripAndTraversal(t *testing.T) {
	s, err := NewLocalObjectStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if err := s.Put(context.Background(), "a/b.bin", strings.NewReader("cipher"), ObjectMeta{Size: 6}); err != nil {
		t.Fatal(err)
	}
	r, meta, err := s.Get(context.Background(), "a/b.bin")
	if err != nil {
		t.Fatal(err)
	}
	b, _ := io.ReadAll(r)
	r.Close()
	if string(b) != "cipher" || meta.Size != 6 {
		t.Fatalf("object=%q meta=%+v", b, meta)
	}
	if err := s.Put(context.Background(), "../escape", bytes.NewReader([]byte("x")), ObjectMeta{Size: 1}); err == nil {
		t.Fatal("path traversal accepted")
	}
}
