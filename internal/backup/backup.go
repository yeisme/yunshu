package backup

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"hash"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"yunshu/internal/obs"
)

const (
	ManifestVersion  = 1
	KindFull         = "full"
	KindIncremental  = "incremental"
	defaultChunkSize = 1 << 20
	defaultRetention = 10
)

// Manifest is the only unencrypted object metadata. It contains no source
// rows, merchant names, notes, or other plaintext ledger values.
type Manifest struct {
	Version         int         `json:"version"`
	BackupID        string      `json:"backup_id"`
	CreatedAt       time.Time   `json:"created_at"`
	Kind            string      `json:"kind"`
	BaseID          string      `json:"base_id,omitempty"`
	SchemaVersion   int         `json:"schema_version,omitempty"`
	PlaintextBytes  int64       `json:"plaintext_bytes"`
	PlaintextSHA256 string      `json:"plaintext_sha256"`
	ChunkSize       int         `json:"chunk_size"`
	Chunks          []Chunk     `json:"chunks"`
	KDF             KDFParams   `json:"kdf"`
	Audit           AuditRecord `json:"audit"`
	ManifestMAC     string      `json:"manifest_mac"`
}

type Chunk struct {
	Index        int    `json:"index"`
	Key          string `json:"key"`
	CipherBytes  int64  `json:"cipher_bytes"`
	CipherSHA256 string `json:"cipher_sha256"`
}

type AuditRecord struct {
	Action    string    `json:"action"`
	BackupID  string    `json:"backup_id"`
	CreatedAt time.Time `json:"created_at"`
	PrevHash  string    `json:"prev_hash,omitempty"`
	EventHash string    `json:"event_hash"`
}

type CreateOptions struct {
	Mnemonic      string
	Kind          string
	BaseID        string
	SchemaVersion int
	ChunkSize     int
}

type Manager struct {
	Objects   ObjectStore
	Clock     func() time.Time
	Retention int
}

func NewManager(objects ObjectStore) (*Manager, error) {
	if objects == nil {
		return nil, errors.New("backup object store is required")
	}
	return &Manager{Objects: objects, Clock: time.Now, Retention: defaultRetention}, nil
}

func (m *Manager) now() time.Time {
	if m.Clock != nil {
		return m.Clock().UTC()
	}
	return time.Now().UTC()
}

func (m *Manager) CreateFromFile(ctx context.Context, filename string, opts CreateOptions) (Manifest, error) {
	f, err := os.Open(filename)
	if err != nil {
		return Manifest{}, err
	}
	defer f.Close()
	return m.Create(ctx, f, opts)
}

func (m *Manager) Create(ctx context.Context, input io.Reader, opts CreateOptions) (Manifest, error) {
	if input == nil {
		return Manifest{}, errors.New("backup input is required")
	}
	mnemonic := NormalizeMnemonic(opts.Mnemonic)
	if mnemonic == "" {
		return Manifest{}, errors.New("mnemonic is required")
	}
	kind := strings.ToLower(strings.TrimSpace(opts.Kind))
	if kind == "" {
		kind = KindFull
	}
	if kind != KindFull && kind != KindIncremental {
		return Manifest{}, fmt.Errorf("backup kind must be %q or %q", KindFull, KindIncremental)
	}
	if kind == KindIncremental && strings.TrimSpace(opts.BaseID) == "" {
		return Manifest{}, errors.New("incremental backup requires base_id")
	}
	chunkSize := opts.ChunkSize
	if chunkSize <= 0 {
		chunkSize = defaultChunkSize
	}
	if chunkSize < 1024 || chunkSize > 64<<20 {
		return Manifest{}, errors.New("chunk size must be between 1 KiB and 64 MiB")
	}
	plain, err := io.ReadAll(input)
	if err != nil {
		return Manifest{}, err
	}
	kdf, err := newKDFParams()
	if err != nil {
		return Manifest{}, err
	}
	key, err := deriveKey(mnemonic, kdf)
	if err != nil {
		return Manifest{}, err
	}
	defer zeroBytes(key)
	backupID, err := opaqueID("bkp_")
	if err != nil {
		return Manifest{}, err
	}
	created := m.now()
	manifest := Manifest{Version: ManifestVersion, BackupID: backupID, CreatedAt: created, Kind: kind, BaseID: strings.TrimSpace(opts.BaseID), SchemaVersion: opts.SchemaVersion, PlaintextBytes: int64(len(plain)), PlaintextSHA256: sha256Hex(plain), ChunkSize: chunkSize, KDF: kdf}
	for index, start := 0, 0; start < len(plain) || (len(plain) == 0 && index == 0); index++ {
		end := start + chunkSize
		if end > len(plain) {
			end = len(plain)
		}
		chunkPlain := plain[start:end]
		ciphertext, err := encryptChunk(key, chunkPlain, chunkAAD(backupID, index, kind, manifest.BaseID))
		if err != nil {
			return Manifest{}, err
		}
		keyName := fmt.Sprintf("backups/%s/chunks/%06d.bin", backupID, index)
		if err := m.Objects.Put(ctx, keyName, strings.NewReader(string(ciphertext)), ObjectMeta{ContentType: "application/octet-stream", Size: int64(len(ciphertext)), SHA256: sha256Hex(ciphertext)}); err != nil {
			return Manifest{}, fmt.Errorf("put chunk %d: %w", index, err)
		}
		manifest.Chunks = append(manifest.Chunks, Chunk{Index: index, Key: keyName, CipherBytes: int64(len(ciphertext)), CipherSHA256: sha256Hex(ciphertext)})
		start = end
	}
	prev, err := m.latestAuditHash(ctx)
	if err != nil {
		return Manifest{}, err
	}
	manifest.Audit = AuditRecord{Action: "backup.create", BackupID: backupID, CreatedAt: created, PrevHash: prev}
	manifest.Audit.EventHash = auditEventHash(manifest.Audit)
	manifest.ManifestMAC, err = manifestMAC(key, manifest)
	if err != nil {
		return Manifest{}, err
	}
	if err := m.putManifest(ctx, manifest); err != nil {
		return Manifest{}, err
	}
	if m.Retention > 0 {
		if err := m.Prune(ctx, m.Retention); err != nil {
			return manifest, fmt.Errorf("backup published at %s; retention: %w", backupID, err)
		}
	}
	obs.Default().Logger("backup").Info("backup_created",
		slog.String("event", "backup_created"),
		slog.String("backup_id", backupID),
		slog.String("kind", kind),
		slog.Int("chunk_count", len(manifest.Chunks)),
		slog.Int64("plaintext_bytes", manifest.PlaintextBytes),
	)
	return manifest, nil
}

func opaqueID(prefix string) (string, error) {
	b := make([]byte, 16)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return prefix + fmt.Sprintf("%x", b), nil
}

func chunkAAD(id string, index int, kind, base string) []byte {
	return []byte(fmt.Sprintf("yunshu:backup:v1|%s|%d|%s|%s", id, index, kind, base))
}

func encryptChunk(key, plaintext, aad []byte) ([]byte, error) {
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	nonce := make([]byte, gcm.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return nil, err
	}
	return gcm.Seal(nonce, nonce, plaintext, aad), nil
}

func decryptChunk(key, ciphertext, aad []byte) ([]byte, error) {
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	if len(ciphertext) < gcm.NonceSize()+gcm.Overhead() {
		return nil, errors.New("encrypted backup chunk is truncated")
	}
	return gcm.Open(nil, ciphertext[:gcm.NonceSize()], ciphertext[gcm.NonceSize():], aad)
}

func (m *Manager) putManifest(ctx context.Context, manifest Manifest) error {
	raw, err := json.MarshalIndent(manifest, "", "  ")
	if err != nil {
		return err
	}
	key := "backups/" + manifest.BackupID + "/manifest.json"
	return m.Objects.Put(ctx, key, strings.NewReader(string(append(raw, '\n'))), ObjectMeta{ContentType: "application/json", Size: int64(len(raw) + 1), SHA256: sha256Hex(append(raw, '\n'))})
}

func (m *Manager) readManifest(ctx context.Context, id string) (Manifest, error) {
	id = strings.TrimSpace(id)
	if id == "" {
		return Manifest{}, errors.New("backup id is required")
	}
	r, _, err := m.Objects.Get(ctx, "backups/"+id+"/manifest.json")
	if err != nil {
		return Manifest{}, err
	}
	defer r.Close()
	var manifest Manifest
	if err := json.NewDecoder(io.LimitReader(r, 4<<20)).Decode(&manifest); err != nil {
		return Manifest{}, fmt.Errorf("decode backup manifest: %w", err)
	}
	if err := validateManifest(manifest); err != nil {
		return Manifest{}, err
	}
	if manifest.BackupID != id {
		return Manifest{}, fmt.Errorf("backup manifest id mismatch: requested %s, manifest %s", id, manifest.BackupID)
	}
	return manifest, nil
}

func validateManifest(m Manifest) error {
	if m.Version != ManifestVersion || m.BackupID == "" || m.CreatedAt.IsZero() || m.PlaintextBytes < 0 || len(m.PlaintextSHA256) != 64 || (m.ManifestMAC != "" && len(m.ManifestMAC) != 64) || len(m.Chunks) == 0 || m.ChunkSize < 1024 {
		return errors.New("invalid backup manifest")
	}
	if m.Kind != KindFull && m.Kind != KindIncremental {
		return errors.New("invalid backup kind")
	}
	if m.Kind == KindIncremental && m.BaseID == "" {
		return errors.New("incremental backup has no base_id")
	}
	if m.Audit.Action != "backup.create" || m.Audit.BackupID != m.BackupID || !m.Audit.CreatedAt.Equal(m.CreatedAt) || len(m.Audit.EventHash) != 64 {
		return errors.New("invalid backup audit record")
	}
	if err := m.KDF.Validate(); err != nil {
		return err
	}
	for i, c := range m.Chunks {
		expectedKey := fmt.Sprintf("backups/%s/chunks/%06d.bin", m.BackupID, i)
		if c.Index != i || c.Key != expectedKey || c.CipherBytes <= 0 || len(c.CipherSHA256) != 64 {
			return errors.New("invalid backup chunk manifest")
		}
	}
	return nil
}

// manifestMAC authenticates the unencrypted manifest metadata with the key
// derived from the recovery phrase. Without this binding an object writer
// could shorten, reorder, or repoint a manifest while keeping valid chunks.
func manifestMAC(key []byte, manifest Manifest) (string, error) {
	unsigned := manifest
	unsigned.ManifestMAC = ""
	raw, err := json.Marshal(unsigned)
	if err != nil {
		return "", err
	}
	h := hmac.New(sha256.New, key)
	_, _ = h.Write(raw)
	return fmt.Sprintf("%x", h.Sum(nil)), nil
}

func verifyManifestMAC(key []byte, manifest Manifest) error {
	if manifest.ManifestMAC == "" {
		return errors.New("legacy backup manifest is not authenticated; create a new backup")
	}
	expected, err := manifestMAC(key, manifest)
	if err != nil {
		return err
	}
	if !hmac.Equal([]byte(expected), []byte(manifest.ManifestMAC)) {
		return errors.New("backup manifest authentication failed")
	}
	return nil
}

func (m *Manager) Verify(ctx context.Context, id, mnemonic string) error {
	manifest, err := m.readManifest(ctx, id)
	if err != nil {
		return err
	}
	var key []byte
	if strings.TrimSpace(mnemonic) != "" {
		key, err = deriveKey(mnemonic, manifest.KDF)
		if err != nil {
			return err
		}
		defer zeroBytes(key)
		if err := verifyManifestMAC(key, manifest); err != nil {
			return err
		}
	}
	var plainBytes int64
	hash := newSHA256()
	for _, chunk := range manifest.Chunks {
		ciphertext, err := m.readChunk(ctx, chunk)
		if err != nil {
			return err
		}
		if sha256Hex(ciphertext) != chunk.CipherSHA256 {
			return fmt.Errorf("backup chunk %d ciphertext sha256 mismatch", chunk.Index)
		}
		if key != nil {
			plain, err := decryptChunk(key, ciphertext, chunkAAD(manifest.BackupID, chunk.Index, manifest.Kind, manifest.BaseID))
			if err != nil {
				return fmt.Errorf("backup chunk %d authentication failed: %w", chunk.Index, err)
			}
			plainBytes += int64(len(plain))
			_, _ = hash.Write(plain)
		}
	}
	if key != nil && (plainBytes != manifest.PlaintextBytes || fmt.Sprintf("%x", hash.Sum(nil)) != manifest.PlaintextSHA256) {
		obs.Default().Logger("backup").Error("backup_verify_failed",
			slog.String("event", "backup_verify_failed"),
			slog.String("backup_id", manifest.BackupID),
		)
		return errors.New("backup plaintext checksum mismatch")
	}
	obs.Default().Logger("backup").Info("backup_verified",
		slog.String("event", "backup_verified"),
		slog.String("backup_id", manifest.BackupID),
		slog.Bool("plaintext_checked", key != nil),
		slog.Int("chunk_count", len(manifest.Chunks)),
	)
	return nil
}

func (m *Manager) readChunk(ctx context.Context, chunk Chunk) ([]byte, error) {
	r, meta, err := m.Objects.Get(ctx, chunk.Key)
	if err != nil {
		return nil, fmt.Errorf("backup chunk %d (%s): %w", chunk.Index, chunk.Key, err)
	}
	defer r.Close()
	if meta.Size > 0 && meta.Size != chunk.CipherBytes {
		return nil, fmt.Errorf("backup chunk %d byte count mismatch", chunk.Index)
	}
	b, err := io.ReadAll(io.LimitReader(r, chunk.CipherBytes+1))
	if err != nil {
		return nil, fmt.Errorf("backup chunk %d (%s): %w", chunk.Index, chunk.Key, err)
	}
	if int64(len(b)) != chunk.CipherBytes {
		return nil, fmt.Errorf("backup chunk %d byte count mismatch", chunk.Index)
	}
	return b, nil
}

func (m *Manager) Restore(ctx context.Context, id, mnemonic string, dst io.Writer) (Manifest, error) {
	if dst == nil {
		return Manifest{}, errors.New("restore destination is required")
	}
	manifest, err := m.readManifest(ctx, id)
	if err != nil {
		return Manifest{}, err
	}
	key, err := deriveKey(mnemonic, manifest.KDF)
	if err != nil {
		return Manifest{}, err
	}
	defer zeroBytes(key)
	if err := verifyManifestMAC(key, manifest); err != nil {
		return Manifest{}, err
	}
	if err := m.VerifyAuditChain(ctx); err != nil {
		return Manifest{}, fmt.Errorf("backup audit chain verification failed: %w", err)
	}
	hash := newSHA256()
	var written int64
	for _, chunk := range manifest.Chunks {
		ciphertext, err := m.readChunk(ctx, chunk)
		if err != nil {
			return Manifest{}, err
		}
		if sha256Hex(ciphertext) != chunk.CipherSHA256 {
			return Manifest{}, fmt.Errorf("backup chunk %d ciphertext sha256 mismatch", chunk.Index)
		}
		plain, err := decryptChunk(key, ciphertext, chunkAAD(manifest.BackupID, chunk.Index, manifest.Kind, manifest.BaseID))
		if err != nil {
			return Manifest{}, fmt.Errorf("backup chunk %d authentication failed: %w", chunk.Index, err)
		}
		if _, err := dst.Write(plain); err != nil {
			return Manifest{}, err
		}
		_, _ = hash.Write(plain)
		written += int64(len(plain))
	}
	if written != manifest.PlaintextBytes || fmt.Sprintf("%x", hash.Sum(nil)) != manifest.PlaintextSHA256 {
		obs.Default().Logger("backup").Error("backup_restore_failed",
			slog.String("event", "backup_restore_failed"),
			slog.String("backup_id", manifest.BackupID),
		)
		return Manifest{}, errors.New("backup plaintext checksum mismatch")
	}
	obs.Default().Logger("backup").Info("backup_restored",
		slog.String("event", "backup_restored"),
		slog.String("backup_id", manifest.BackupID),
		slog.Int("chunk_count", len(manifest.Chunks)),
		slog.Int64("plaintext_bytes", written),
	)
	return manifest, nil
}

func (m *Manager) RestoreToFile(ctx context.Context, id, mnemonic, filename string) (Manifest, error) {
	if strings.TrimSpace(filename) == "" {
		return Manifest{}, errors.New("restore filename is required")
	}
	if err := os.MkdirAll(filepath.Dir(filename), 0700); err != nil {
		return Manifest{}, err
	}
	tmp, err := os.CreateTemp(filepath.Dir(filename), ".restore-")
	if err != nil {
		return Manifest{}, err
	}
	tmpName := tmp.Name()
	defer os.Remove(tmpName)
	var manifest Manifest
	if err = tmp.Chmod(0600); err == nil {
		manifest, err = m.Restore(ctx, id, mnemonic, tmp)
	}
	if syncErr := tmp.Sync(); err == nil {
		err = syncErr
	}
	if closeErr := tmp.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return Manifest{}, err
	}
	if err := os.Rename(tmpName, filename); err != nil {
		return Manifest{}, err
	}
	return manifest, nil
}

func (m *Manager) List(ctx context.Context) ([]Manifest, error) {
	objects, err := m.Objects.List(ctx, "backups/")
	if err != nil {
		return nil, err
	}
	seen := map[string]bool{}
	var out []Manifest
	for _, object := range objects {
		if !strings.HasSuffix(object.Key, "/manifest.json") {
			continue
		}
		id := strings.TrimSuffix(strings.TrimPrefix(object.Key, "backups/"), "/manifest.json")
		if seen[id] {
			continue
		}
		seen[id] = true
		v, err := m.readManifest(ctx, id)
		if err != nil {
			return nil, err
		}
		out = append(out, v)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].CreatedAt.After(out[j].CreatedAt) })
	return out, nil
}

func (m *Manager) latestAuditHash(ctx context.Context) (string, error) {
	items, err := m.List(ctx)
	if err != nil {
		return "", err
	}
	if len(items) == 0 {
		return "", nil
	}
	sort.Slice(items, func(i, j int) bool { return items[i].CreatedAt.After(items[j].CreatedAt) })
	return items[0].Audit.EventHash, nil
}

func auditEventHash(a AuditRecord) string {
	copy := a
	copy.EventHash = ""
	b, _ := json.Marshal(copy)
	return sha256Hex(b)
}

func (m *Manager) VerifyAuditChain(ctx context.Context) error {
	items, err := m.List(ctx)
	if err != nil {
		return err
	}
	sort.Slice(items, func(i, j int) bool {
		if items[i].CreatedAt.Equal(items[j].CreatedAt) {
			return items[i].BackupID < items[j].BackupID
		}
		return items[i].CreatedAt.Before(items[j].CreatedAt)
	})
	prev := ""
	for i, item := range items {
		// Retention may intentionally remove the oldest link. The first retained
		// event is an anchor, while every subsequent link must still be exact.
		if (i > 0 && item.Audit.PrevHash != prev) || item.Audit.EventHash != auditEventHash(item.Audit) {
			return fmt.Errorf("backup audit chain broken at %s", item.BackupID)
		}
		prev = item.Audit.EventHash
	}
	return nil
}

func (m *Manager) Prune(ctx context.Context, keep int) error {
	if keep < 1 {
		return errors.New("backup retention must be positive")
	}
	items, err := m.List(ctx)
	if err != nil {
		return err
	}
	if len(items) <= keep {
		return nil
	}
	for _, item := range items[keep:] {
		for _, chunk := range item.Chunks {
			if err := m.Objects.Delete(ctx, chunk.Key); err != nil && !errors.Is(err, os.ErrNotExist) {
				return err
			}
		}
		if err := m.Objects.Delete(ctx, "backups/"+item.BackupID+"/manifest.json"); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
	}
	return nil
}

type sha256Hash struct{ h hash.Hash }

func newSHA256() *sha256Hash                      { return &sha256Hash{h: sha256.New()} }
func (h *sha256Hash) Write(b []byte) (int, error) { return h.h.Write(b) }
func (h *sha256Hash) Sum(b []byte) []byte         { return h.h.Sum(b) }

func zeroBytes(b []byte) {
	for i := range b {
		b[i] = 0
	}
}
