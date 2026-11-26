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

func TestBackupEmptySnapshotRoundTrip(t *testing.T) {
	m := testManager(t, t.TempDir())
	ctx := context.Background()
	mnemonic := "amber bridge cedar delta echo forest harbor island jade maple"
	manifest, err := m.Create(ctx, bytes.NewReader(nil), CreateOptions{Mnemonic: mnemonic, ChunkSize: 1024})
	if err != nil {
		t.Fatal(err)
	}
	if err := m.Verify(ctx, manifest.BackupID, mnemonic); err != nil {
		t.Fatalf("empty verify: %v", err)
	}
	var restored bytes.Buffer
	if _, err := m.Restore(ctx, manifest.BackupID, mnemonic, &restored); err != nil {
		t.Fatalf("empty restore: %v", err)
	}
	if restored.Len() != 0 {
		t.Fatalf("empty restore bytes=%d", restored.Len())
	}
}

func TestBackupRejectsCrossBackupManifestAndManifestTamper(t *testing.T) {
	ctx := context.Background()
	m := testManager(t, t.TempDir())
	mnemonic := "amber bridge cedar delta echo forest harbor island jade maple"
	one, err := m.Create(ctx, strings.NewReader("first"), CreateOptions{Mnemonic: mnemonic, ChunkSize: 1024})
	if err != nil {
		t.Fatal(err)
	}
	m.Clock = func() time.Time { return time.Date(2026, 11, 26, 8, 0, 1, 0, time.UTC) }
	two, err := m.Create(ctx, strings.NewReader("second"), CreateOptions{Mnemonic: mnemonic, ChunkSize: 1024})
	if err != nil {
		t.Fatal(err)
	}
	objects := m.Objects
	r, _, err := objects.Get(ctx, "backups/"+one.BackupID+"/manifest.json")
	if err != nil {
		t.Fatal(err)
	}
	firstManifest, err := io.ReadAll(r)
	r.Close()
	if err != nil {
		t.Fatal(err)
	}
	if err := objects.Put(ctx, "backups/"+two.BackupID+"/manifest.json", bytes.NewReader(firstManifest), ObjectMeta{Size: int64(len(firstManifest))}); err != nil {
		t.Fatal(err)
	}
	if err := m.Verify(ctx, two.BackupID, mnemonic); err == nil || !strings.Contains(err.Error(), "manifest id") {
		t.Fatalf("cross-backup manifest error=%v", err)
	}

	// Restore the second manifest, then alter authenticated metadata without the
	// recovery phrase so a valid chunk cannot be reinterpreted as another backup.
	if err := objects.Put(ctx, "backups/"+two.BackupID+"/manifest.json", bytes.NewReader(mustManifestJSON(t, two)), ObjectMeta{}); err != nil {
		t.Fatal(err)
	}
	var decoded Manifest
	r, _, err = objects.Get(ctx, "backups/"+two.BackupID+"/manifest.json")
	if err != nil {
		t.Fatal(err)
	}
	if err := json.NewDecoder(r).Decode(&decoded); err != nil {
		r.Close()
		t.Fatal(err)
	}
	r.Close()
	decoded.PlaintextBytes++
	tampered, err := json.Marshal(decoded)
	if err != nil {
		t.Fatal(err)
	}
	if err := objects.Put(ctx, "backups/"+two.BackupID+"/manifest.json", bytes.NewReader(tampered), ObjectMeta{Size: int64(len(tampered))}); err != nil {
		t.Fatal(err)
	}
	if err := m.Verify(ctx, two.BackupID, mnemonic); err == nil || !strings.Contains(err.Error(), "manifest authentication") {
		t.Fatalf("manifest tamper error=%v", err)
	}
}

func mustManifestJSON(t *testing.T, manifest Manifest) []byte {
	t.Helper()
	raw, err := json.Marshal(manifest)
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

func TestRestoreRejectsBrokenAuditChain(t *testing.T) {
	ctx := context.Background()
	m := testManager(t, t.TempDir())
	mnemonic := "amber bridge cedar delta echo forest harbor island jade maple"
	one, err := m.Create(ctx, strings.NewReader("first"), CreateOptions{Mnemonic: mnemonic, ChunkSize: 1024})
	if err != nil {
		t.Fatal(err)
	}
	m.Clock = func() time.Time { return time.Date(2026, 11, 26, 8, 0, 1, 0, time.UTC) }
	two, err := m.Create(ctx, strings.NewReader("second"), CreateOptions{Mnemonic: mnemonic, ChunkSize: 1024})
	if err != nil {
		t.Fatal(err)
	}
	objects := m.Objects
	r, _, err := objects.Get(ctx, "backups/"+one.BackupID+"/manifest.json")
	if err != nil {
		t.Fatal(err)
	}
	var tampered Manifest
	if err := json.NewDecoder(r).Decode(&tampered); err != nil {
		r.Close()
		t.Fatal(err)
	}
	r.Close()
	tampered.Audit.EventHash = strings.Repeat("0", 64)
	raw, err := json.Marshal(tampered)
	if err != nil {
		t.Fatal(err)
	}
	if err := objects.Put(ctx, "backups/"+one.BackupID+"/manifest.json", bytes.NewReader(raw), ObjectMeta{Size: int64(len(raw))}); err != nil {
		t.Fatal(err)
	}
	var restored bytes.Buffer
	if _, err := m.Restore(ctx, two.BackupID, mnemonic, &restored); err == nil || !strings.Contains(err.Error(), "audit chain") {
		t.Fatalf("broken audit chain restore error=%v", err)
	}
}

func TestLegacyManifestIsListableButCannotSecurelyRestore(t *testing.T) {
	ctx := context.Background()
	m := testManager(t, t.TempDir())
	mnemonic := "amber bridge cedar delta echo forest harbor island jade maple"
	manifest, err := m.Create(ctx, strings.NewReader("legacy"), CreateOptions{Mnemonic: mnemonic, ChunkSize: 1024})
	if err != nil {
		t.Fatal(err)
	}
	manifest.ManifestMAC = ""
	raw, err := json.Marshal(manifest)
	if err != nil {
		t.Fatal(err)
	}
	if err := m.Objects.Put(ctx, "backups/"+manifest.BackupID+"/manifest.json", bytes.NewReader(raw), ObjectMeta{Size: int64(len(raw))}); err != nil {
		t.Fatal(err)
	}
	if _, err := m.List(ctx); err != nil {
		t.Fatalf("legacy manifest should remain listable: %v", err)
	}
	if err := m.Verify(ctx, manifest.BackupID, ""); err != nil {
		t.Fatalf("legacy object-only verify: %v", err)
	}
	if err := m.Verify(ctx, manifest.BackupID, mnemonic); err == nil || !strings.Contains(err.Error(), "legacy backup manifest") {
		t.Fatalf("legacy plaintext verify error=%v", err)
	}
}

func TestBackupRejectsManifestFromAnotherBackupID(t *testing.T) {
	ctx := context.Background()
	root := t.TempDir()
	m := testManager(t, root)
	mnemonic := "amber bridge cedar delta echo forest harbor island jade maple"
	first, err := m.Create(ctx, strings.NewReader(strings.Repeat("A", 2500)), CreateOptions{Mnemonic: mnemonic, ChunkSize: 1024})
	if err != nil {
		t.Fatal(err)
	}
	second, err := m.Create(ctx, strings.NewReader(strings.Repeat("B", 2500)), CreateOptions{Mnemonic: mnemonic, ChunkSize: 1024})
	if err != nil {
		t.Fatal(err)
	}
	manifestPath := filepath.Join(root, "backups", first.BackupID, "manifest.json")
	manifest, err := os.ReadFile(manifestPath)
	if err != nil {
		t.Fatal(err)
	}
	secondManifestPath := filepath.Join(root, "backups", second.BackupID, "manifest.json")
	if err := os.WriteFile(secondManifestPath, manifest, 0600); err != nil {
		t.Fatal(err)
	}
	var restored bytes.Buffer
	if _, err := m.Restore(ctx, second.BackupID, mnemonic, &restored); err == nil || !strings.Contains(err.Error(), "manifest id mismatch") {
		t.Fatalf("manifest mismatch restore error=%v bytes=%d", err, restored.Len())
	}
}

func TestBackupMissingChunkErrorIdentifiesChunk(t *testing.T) {
	ctx := context.Background()
	root := t.TempDir()
	m := testManager(t, root)
	mnemonic := "amber bridge cedar delta echo forest harbor island jade maple"
	manifest, err := m.Create(ctx, strings.NewReader(strings.Repeat("A", 2500)), CreateOptions{Mnemonic: mnemonic, ChunkSize: 1024})
	if err != nil {
		t.Fatal(err)
	}
	objects, err := NewLocalObjectStore(root)
	if err != nil {
		t.Fatal(err)
	}
	if err := objects.Delete(ctx, manifest.Chunks[1].Key); err != nil {
		t.Fatal(err)
	}
	if err := m.Verify(ctx, manifest.BackupID, mnemonic); err == nil || !strings.Contains(err.Error(), "backup chunk 1") {
		t.Fatalf("missing chunk verify error=%v", err)
	}
}
