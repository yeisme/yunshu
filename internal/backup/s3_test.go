package backup

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
)

func TestS3CompatibleObjectStorePathStyle(t *testing.T) {
	var mu sync.Mutex
	objects := map[string][]byte{}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		key := strings.TrimPrefix(r.URL.Path, "/yunshu/")
		mu.Lock()
		defer mu.Unlock()
		switch r.Method {
		case http.MethodPut:
			objects[key], _ = io.ReadAll(r.Body)
			w.WriteHeader(http.StatusOK)
		case http.MethodGet:
			if r.URL.Query().Get("list-type") == "2" {
				fmt.Fprint(w, "<ListBucketResult><Contents><Key>backups/a.bin</Key><Size>6</Size></Contents></ListBucketResult>")
				return
			}
			w.Write(objects[key])
		case http.MethodDelete:
			delete(objects, key)
			w.WriteHeader(http.StatusNoContent)
		default:
			w.WriteHeader(http.StatusMethodNotAllowed)
		}
	}))
	defer server.Close()

	s, err := NewS3ObjectStore(server.URL, "yunshu")
	if err != nil {
		t.Fatal(err)
	}
	s.PathStyle = true
	if err := s.Put(context.Background(), "backups/a.bin", strings.NewReader("cipher"), ObjectMeta{Size: 6}); err != nil {
		t.Fatal(err)
	}
	r, _, err := s.Get(context.Background(), "backups/a.bin")
	if err != nil {
		t.Fatal(err)
	}
	b, _ := io.ReadAll(r)
	r.Close()
	if string(b) != "cipher" {
		t.Fatalf("got %q", b)
	}
	items, err := s.List(context.Background(), "backups/")
	if err != nil || len(items) != 1 || items[0].Key != "backups/a.bin" {
		t.Fatalf("list=%+v err=%v", items, err)
	}
	if _, err := url.Parse(server.URL); err != nil {
		t.Fatal(err)
	}
}
