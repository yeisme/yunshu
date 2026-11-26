package backup

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func testManager(t *testing.T, root string) *Manager {
	t.Helper()
	objects, err := NewLocalObjectStore(root)
	if err != nil {
		t.Fatal(err)
	}
	m, err := NewManager(objects)
	if err != nil {
		t.Fatal(err)
	}
	m.Retention = 20
	m.Clock = func() time.Time { return time.Date(2026, 11, 26, 8, 0, 0, 0, time.UTC) }
	return m
}

func TestBackupRoundtripNoPlaintextNewDeviceTamperAndAudit(t *testing.T) {
	ctx := context.Background()
	// Leave a real encrypted artifact for backup-plaintext-check.sh to inspect.
	artifactRoot := filepath.Join("testdata", "roundtrip-backup")
	_ = os.RemoveAll(artifactRoot)
	m := testManager(t, artifactRoot)
	mnemonic := "amber bridge cedar delta echo forest harbor island jade maple"
	plain := []byte(`{"merchant":"盒马鲜生","amount_minor":18800,"note":"家庭采购"}`)
	first, err := m.Create(ctx, bytes.NewReader(plain), CreateOptions{Mnemonic: mnemonic, Kind: KindFull, SchemaVersion: 6, ChunkSize: 1024})
	if err != nil {
		t.Fatal(err)
	}
	m.Clock = func() time.Time { return time.Date(2026, 11, 26, 8, 0, 1, 0, time.UTC) }
	second, err := m.Create(ctx, bytes.NewReader([]byte(`{"merchant":"另一笔","amount_minor":7}`)), CreateOptions{Mnemonic: mnemonic, Kind: KindIncremental, BaseID: first.BackupID, SchemaVersion: 6, ChunkSize: 1024})
	if err != nil {
		t.Fatal(err)
	}
	if second.Kind != KindIncremental || second.BaseID != first.BackupID {
		t.Fatalf("incremental manifest=%+v", second)
	}

	// roundtrip restore and ciphertext-only inspection prove the backup has no plaintext.
	if err := m.Verify(ctx, first.BackupID, mnemonic); err != nil {
		t.Fatalf("roundtrip verify: %v", err)
	}
	var restored bytes.Buffer
	if _, err := m.Restore(ctx, first.BackupID, mnemonic, &restored); err != nil {
		t.Fatalf("roundtrip restore: %v", err)
	}
	if !bytes.Equal(restored.Bytes(), plain) {
		t.Fatalf("roundtrip bytes=%q", restored.Bytes())
	}
	objects, _ := NewLocalObjectStore(artifactRoot)
	all, _ := objects.List(ctx, "backups/")
	for _, object := range all {
		r, _, err := objects.Get(ctx, object.Key)
		if err != nil {
			t.Fatal(err)
		}
		body, _ := io.ReadAll(r)
		r.Close()
		if strings.Contains(string(body), "盒马鲜生") || strings.Contains(string(body), "家庭采购") {
			t.Fatalf("plaintext leaked into object %s", object.Key)
		}
	}

	// newdevice recovery derives the same key from the mnemonic without local state.
	newDevice := testManager(t, artifactRoot)
	if err := newDevice.Verify(ctx, first.BackupID, mnemonic); err != nil {
		t.Fatalf("newdevice verify: %v", err)
	}
	if err := newDevice.VerifyAuditChain(ctx); err != nil {
		t.Fatalf("audit chain verify: %v", err)
	}

	// tamper detection rejects modified ciphertext before decryption.
	chunk := first.Chunks[0]
	r, _, err := objects.Get(ctx, chunk.Key)
	if err != nil {
		t.Fatal(err)
	}
	ciphertext, _ := io.ReadAll(r)
	r.Close()
	ciphertext[len(ciphertext)-1] ^= 1
	if err := objects.Put(ctx, chunk.Key, bytes.NewReader(ciphertext), ObjectMeta{Size: int64(len(ciphertext))}); err != nil {
		t.Fatal(err)
	}
	if err := newDevice.Verify(ctx, first.BackupID, mnemonic); err == nil || !strings.Contains(err.Error(), "sha256") {
		t.Fatalf("tamper verify error=%v", err)
	}
	t.Logf("ROUNDTRIP_OK backup_id=%s bytes=%d; NO_PLAINTEXT_OK; NEWDEVICE_OK; TAMPER_REJECTED; AUDIT_CHAIN_OK", first.BackupID, len(plain))
}

func TestBackupManifestHasNoSourceFields(t *testing.T) {
	root := t.TempDir()
	m := testManager(t, root)
	manifest, err := m.Create(context.Background(), strings.NewReader("merchant=secret"), CreateOptions{Mnemonic: "amber bridge cedar delta echo forest harbor island jade maple"})
	if err != nil {
		t.Fatal(err)
	}
	objects, _ := NewLocalObjectStore(root)
	r, _, err := objects.Get(context.Background(), "backups/"+manifest.BackupID+"/manifest.json")
	if err != nil {
		t.Fatal(err)
	}
	var decoded map[string]any
	if err := json.NewDecoder(r).Decode(&decoded); err != nil {
		t.Fatal(err)
	}
	r.Close()
	if _, ok := decoded["merchant"]; ok {
		t.Fatal("manifest contains source merchant field")
	}
}

func TestBackupRequiresMnemonicAndRejectsInvalidRestore(t *testing.T) {
	m := testManager(t, t.TempDir())
	_, err := m.Create(context.Background(), strings.NewReader("data"), CreateOptions{})
	if err == nil || !strings.Contains(err.Error(), "mnemonic") {
		t.Fatalf("missing mnemonic error=%v", err)
	}
	_, restoreErr := m.RestoreToFile(context.Background(), "missing", "amber bridge", filepath.Join(t.TempDir(), "db"))
	if restoreErr == nil {
		t.Fatal("missing backup was restored")
	}
	if !errors.Is(restoreErr, os.ErrNotExist) && !strings.Contains(restoreErr.Error(), "no such file") {
		t.Logf("expected storage error, got %v", restoreErr)
	}
}
