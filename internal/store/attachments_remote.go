package store

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"

	"yunshu/internal/model"
	"yunshu/internal/netproxy"
)

const (
	// StorageModeLocal indicates the sanitized binary blob is archived in the local vault.
	StorageModeLocal = "local"
	// StorageModeRemoteLink indicates a lightweight URL reference with no downloaded binary blob.
	StorageModeRemoteLink = "remote_link"

	// RemoteAttachModeArchive fetches and archives the remote file into the local vault.
	RemoteAttachModeArchive = "archive"
	// RemoteAttachModeLink stores only a validated remote URL reference without downloading bytes.
	RemoteAttachModeLink = "link"

	remoteEvidenceFetchTimeout = 15 * time.Second
	maxRemoteRedirects         = 5
)

var (
	remoteColumnsMu sync.Mutex

	// Explicitly enumerated blocked CIDR ranges for SSRF protection.
	blockedRemotePrefixes = []netip.Prefix{
		netip.MustParsePrefix("0.0.0.0/8"),
		netip.MustParsePrefix("10.0.0.0/8"),
		netip.MustParsePrefix("100.64.0.0/10"),
		netip.MustParsePrefix("127.0.0.0/8"),
		netip.MustParsePrefix("169.254.0.0/16"),
		netip.MustParsePrefix("172.16.0.0/12"),
		netip.MustParsePrefix("192.168.0.0/16"),
		netip.MustParsePrefix("198.18.0.0/15"),
		netip.MustParsePrefix("::/128"),
		netip.MustParsePrefix("::1/128"),
		netip.MustParsePrefix("fc00::/7"),
		netip.MustParsePrefix("fe80::/10"),
	}

	// Package-internal test seams (never exported; default to real OS resolver and net.Dialer).
	remoteEvidenceLookupIP = func(ctx context.Context, host string) ([]net.IPAddr, error) {
		return net.DefaultResolver.LookupIPAddr(ctx, host)
	}
	remoteEvidenceDialContext = (&net.Dialer{Timeout: 10 * time.Second, KeepAlive: 15 * time.Second}).DialContext
)

// AttachRemoteURLInput describes a remote evidence URL to archive locally or store as a remote link.
type AttachRemoteURLInput struct {
	EntityType   string                `json:"entity_type"`
	EntityID     string                `json:"entity_id"`
	Role         string                `json:"role"`
	URL          string                `json:"url"`
	Mode         string                `json:"mode,omitempty"` // "archive" (default) | "link"
	Provider     string                `json:"provider,omitempty"`
	Caption      string                `json:"caption,omitempty"`
	SortOrder    int                   `json:"sort_order,omitempty"`
	OrigFilename string                `json:"orig_filename,omitempty"`
	Actor        AuditActor            `json:"-"`
	ProxyConfig  *netproxy.ProxyConfig `json:"-"`
}

// EnsureRemoteEvidenceColumns idempotently adds source_url, storage_mode, and
// remote_provider columns to attachment_link when absent, avoiding schema version
// collisions across parallel migrations.
func EnsureRemoteEvidenceColumns(db *sql.DB) error {
	return EnsureRemoteEvidenceColumnsContext(context.Background(), db)
}

// EnsureRemoteEvidenceColumnsContext is the context-aware form of EnsureRemoteEvidenceColumns.
func EnsureRemoteEvidenceColumnsContext(ctx context.Context, db *sql.DB) error {
	if db == nil {
		return fmt.Errorf("%w: database handle is nil", ErrAttachmentInvalid)
	}
	if ctx == nil {
		ctx = context.Background()
	}

	remoteColumnsMu.Lock()
	defer remoteColumnsMu.Unlock()

	var tableExists bool
	if err := db.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='attachment_link')`).Scan(&tableExists); err != nil {
		return err
	}
	if !tableExists {
		return nil
	}

	rows, err := db.QueryContext(ctx, `PRAGMA table_info(attachment_link)`)
	if err != nil {
		return err
	}
	have := map[string]bool{}
	for rows.Next() {
		var cid int
		var name, colType string
		var notNull int
		var dflt sql.NullString
		var pk int
		if err := rows.Scan(&cid, &name, &colType, &notNull, &dflt, &pk); err != nil {
			_ = rows.Close()
			return err
		}
		have[strings.ToLower(strings.TrimSpace(name))] = true
	}
	if err := rows.Close(); err != nil {
		return err
	}
	if err := rows.Err(); err != nil {
		return err
	}

	cols := []struct {
		name string
		ddl  string
	}{
		{name: "source_url", ddl: `ALTER TABLE attachment_link ADD COLUMN source_url TEXT NOT NULL DEFAULT ''`},
		{name: "storage_mode", ddl: `ALTER TABLE attachment_link ADD COLUMN storage_mode TEXT NOT NULL DEFAULT 'local'`},
		{name: "remote_provider", ddl: `ALTER TABLE attachment_link ADD COLUMN remote_provider TEXT NOT NULL DEFAULT ''`},
	}
	for _, c := range cols {
		if have[c.name] {
			continue
		}
		if _, err := db.ExecContext(ctx, c.ddl); err != nil {
			if strings.Contains(strings.ToLower(err.Error()), "duplicate column name") {
				continue
			}
			return err
		}
	}
	return nil
}

func (s *Store) ensureRemoteEvidenceColumns(ctx context.Context) error {
	if s == nil || s.db == nil {
		return fmt.Errorf("%w: store is not initialized", ErrAttachmentInvalid)
	}
	return EnsureRemoteEvidenceColumnsContext(ctx, s.db)
}

func isDisallowedRemoteIP(addr netip.Addr) bool {
	if !addr.IsValid() {
		return true
	}
	addr = addr.Unmap()
	if addr.IsLoopback() ||
		addr.IsPrivate() ||
		addr.IsLinkLocalUnicast() ||
		addr.IsLinkLocalMulticast() ||
		addr.IsMulticast() ||
		addr.IsUnspecified() ||
		addr.IsInterfaceLocalMulticast() {
		return true
	}
	for _, p := range blockedRemotePrefixes {
		if p.Contains(addr) {
			return true
		}
	}
	return false
}

func isDisallowedRemoteHost(host string) bool {
	h := strings.ToLower(strings.TrimSuffix(strings.TrimSpace(host), "."))
	if h == "" {
		return true
	}
	if idx := strings.IndexByte(h, '%'); idx > 0 {
		h = h[:idx]
	}
	if h == "localhost" ||
		strings.HasSuffix(h, ".localhost") ||
		strings.HasSuffix(h, ".local") ||
		strings.HasSuffix(h, ".internal") ||
		strings.HasSuffix(h, ".lan") ||
		strings.HasSuffix(h, ".home.arpa") {
		return true
	}
	if addr, err := netip.ParseAddr(h); err == nil {
		return isDisallowedRemoteIP(addr)
	}
	return false
}

func parseRemoteEvidenceURL(raw string, rejectUserinfo bool) (*url.URL, string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return nil, "", fmt.Errorf("%w: remote evidence url is required", ErrAttachmentInvalid)
	}
	for _, r := range trimmed {
		if r == 0 || unicode.IsControl(r) {
			return nil, "", fmt.Errorf("%w: remote evidence url contains control characters", ErrAttachmentInvalid)
		}
	}
	u, err := url.Parse(trimmed)
	if err != nil {
		return nil, "", fmt.Errorf("%w: invalid remote evidence url: %v", ErrAttachmentInvalid, err)
	}
	scheme := strings.ToLower(strings.TrimSpace(u.Scheme))
	if scheme != "http" && scheme != "https" {
		return nil, "", fmt.Errorf("%w: remote evidence url must use http or https scheme", ErrAttachmentInvalid)
	}
	if rejectUserinfo && u.User != nil {
		return nil, "", fmt.Errorf("%w: remote evidence url must not include credentials", ErrAttachmentInvalid)
	}
	host := strings.TrimSpace(u.Hostname())
	if host == "" || strings.ContainsAny(host, " \t\r\n/\\?#") {
		return nil, "", fmt.Errorf("%w: remote evidence url must include a valid host", ErrAttachmentInvalid)
	}
	if port := u.Port(); port != "" {
		n, pErr := strconv.Atoi(port)
		if pErr != nil || n < 1 || n > 65535 {
			return nil, "", fmt.Errorf("%w: invalid port %q in remote evidence url", ErrAttachmentInvalid, port)
		}
	}
	return u, trimmed, nil
}

func validateRemoteLinkURL(raw string) (*url.URL, string, error) {
	return parseRemoteEvidenceURL(raw, false)
}

func validateRemoteArchiveURL(raw string) (*url.URL, string, error) {
	u, trimmed, err := parseRemoteEvidenceURL(raw, true)
	if err != nil {
		return nil, "", err
	}
	if isDisallowedRemoteHost(u.Hostname()) {
		return nil, "", fmt.Errorf("%w: remote url host %q is blocked by SSRF policy", ErrAttachmentInvalid, u.Hostname())
	}
	return u, trimmed, nil
}

func resolveAndValidatePublicIPs(ctx context.Context, host string) ([]netip.Addr, error) {
	cleanHost := strings.TrimSpace(host)
	if isDisallowedRemoteHost(cleanHost) {
		return nil, fmt.Errorf("%w: remote url host %q is blocked by SSRF policy", ErrAttachmentInvalid, host)
	}
	if addr, err := netip.ParseAddr(cleanHost); err == nil {
		if isDisallowedRemoteIP(addr) {
			return nil, fmt.Errorf("%w: remote url IP %s is blocked by SSRF policy", ErrAttachmentInvalid, addr.String())
		}
		return []netip.Addr{addr.Unmap()}, nil
	}
	ips, err := remoteEvidenceLookupIP(ctx, cleanHost)
	if err != nil || len(ips) == 0 {
		return nil, fmt.Errorf("%w: resolve remote host %q failed: %v", ErrAttachmentInvalid, cleanHost, err)
	}
	allowed := make([]netip.Addr, 0, len(ips))
	for _, ipAddr := range ips {
		addr, ok := netip.AddrFromSlice(ipAddr.IP)
		if !ok {
			continue
		}
		if isDisallowedRemoteIP(addr) {
			return nil, fmt.Errorf("%w: resolved IP %s for host %q is blocked by SSRF policy", ErrAttachmentInvalid, addr.String(), cleanHost)
		}
		allowed = append(allowed, addr.Unmap())
	}
	if len(allowed) == 0 {
		return nil, fmt.Errorf("%w: no public IP resolved for host %q", ErrAttachmentInvalid, cleanHost)
	}
	return allowed, nil
}

// InferRemoteProvider infers a normalized storage provider label
// (feishu | s3 | oss | icloud | webdav | url) from rawURL.
func InferRemoteProvider(rawURL string) string {
	u, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil {
		return "url"
	}
	host := strings.ToLower(strings.TrimSuffix(u.Hostname(), "."))
	p := strings.ToLower(u.Path)
	switch {
	case host == "feishu.cn" || strings.HasSuffix(host, ".feishu.cn") ||
		host == "larksuite.com" || strings.HasSuffix(host, ".larksuite.com") ||
		host == "larkoffice.com" || strings.HasSuffix(host, ".larkoffice.com") ||
		strings.HasSuffix(host, ".feishucdn.com"):
		return "feishu"
	case strings.Contains(host, ".oss-") || strings.HasSuffix(host, ".aliyuncs.com") || strings.Contains(host, "oss.aliyuncs.com"):
		return "oss"
	case strings.HasSuffix(host, ".amazonaws.com") || strings.HasPrefix(host, "s3.") || strings.Contains(host, ".s3.") || strings.HasSuffix(host, ".r2.cloudflarestorage.com"):
		return "s3"
	case host == "icloud.com" || strings.HasSuffix(host, ".icloud.com") || strings.HasSuffix(host, ".icloud-content.com") || strings.HasSuffix(host, ".apple-cloudkit.com"):
		return "icloud"
	case strings.HasPrefix(host, "dav.") || strings.HasPrefix(host, "webdav.") || strings.Contains(host, ".webdav.") ||
		strings.HasPrefix(p, "/dav/") || p == "/dav" || strings.Contains(p, "/remote.php/dav") || strings.HasPrefix(p, "/webdav/"):
		return "webdav"
	default:
		return "url"
	}
}

func normalizeRemoteProvider(rawProvider, rawURL string) (string, error) {
	p := strings.ToLower(strings.TrimSpace(rawProvider))
	if p == "" {
		return InferRemoteProvider(rawURL), nil
	}
	switch p {
	case "feishu", "s3", "oss", "icloud", "webdav", "url":
		return p, nil
	default:
		return "", fmt.Errorf("%w: unsupported remote_provider %q (allowed: feishu, s3, oss, icloud, webdav, url)", ErrAttachmentInvalid, rawProvider)
	}
}

func (s *Store) loadRemoteProxyConfig() netproxy.ProxyConfig {
	dir := strings.TrimSpace(os.Getenv("YUNSHU_SYNC_HUB_DIR"))
	if dir == "" && s != nil {
		p := strings.TrimSpace(s.path)
		if p != "" && p != ":memory:" {
			dir = filepath.Dir(p)
		}
	}
	if dir == "" || s == nil || s.now == nil {
		return netproxy.DefaultConfig()
	}
	cfg, err := netproxy.NewStore(dir, s.now).Load()
	if err != nil {
		return netproxy.DefaultConfig()
	}
	return cfg
}

func newSafeRemoteEvidenceClient(proxyCfg netproxy.ProxyConfig) (*http.Client, error) {
	safeDirectDial := func(ctx context.Context, network, address string) (net.Conn, error) {
		host, port, err := net.SplitHostPort(address)
		if err != nil {
			return nil, fmt.Errorf("%w: invalid host address %q", ErrAttachmentInvalid, address)
		}
		ips, err := resolveAndValidatePublicIPs(ctx, host)
		if err != nil {
			return nil, err
		}
		var lastErr error
		for _, ip := range ips {
			conn, dialErr := remoteEvidenceDialContext(ctx, network, net.JoinHostPort(ip.String(), port))
			if dialErr == nil {
				return conn, nil
			}
			lastErr = dialErr
		}
		return nil, lastErr
	}

	var tr *http.Transport
	activeProf, hasActive := proxyCfg.ActiveProfile()
	useProxy := proxyCfg.Enabled && hasActive && activeProf.Type != netproxy.ProxyTypeDirect
	if useProxy {
		var err error
		tr, err = netproxy.NewHTTPTransport(proxyCfg, netproxy.TransportOptions{IsLANHub: false})
		if err != nil {
			return nil, fmt.Errorf("%w: configure proxy transport: %v", ErrAttachmentInvalid, err)
		}
		switch activeProf.Type {
		case netproxy.ProxyTypeHTTP, netproxy.ProxyTypeHTTPS:
			proxyAddr := net.JoinHostPort(activeProf.Host, strconv.Itoa(activeProf.Port))
			origDial := tr.DialContext
			tr.DialContext = func(ctx context.Context, network, address string) (net.Conn, error) {
				// Allow dialing the explicitly configured proxy endpoint itself (e.g. 127.0.0.1:7890),
				// while enforcing strict SSRF direct dialing for any bypassed host.
				if strings.EqualFold(address, proxyAddr) {
					return origDial(ctx, network, address)
				}
				return safeDirectDial(ctx, network, address)
			}
		case netproxy.ProxyTypeSOCKS5:
			origDial := tr.DialContext
			tr.DialContext = func(ctx context.Context, network, address string) (net.Conn, error) {
				host, _, err := net.SplitHostPort(address)
				if err != nil {
					return nil, fmt.Errorf("%w: invalid host address %q", ErrAttachmentInvalid, address)
				}
				if _, err := resolveAndValidatePublicIPs(ctx, host); err != nil {
					return nil, err
				}
				if matched, _ := netproxy.MatchBypassHost(host, proxyCfg.BypassHosts, proxyCfg.BypassPrivateLAN); matched {
					return safeDirectDial(ctx, network, address)
				}
				return origDial(ctx, network, address)
			}
		}
	} else {
		tr = http.DefaultTransport.(*http.Transport).Clone()
		tr.Proxy = nil
		tr.DialContext = safeDirectDial
	}

	tr.TLSHandshakeTimeout = 10 * time.Second
	tr.ResponseHeaderTimeout = 12 * time.Second
	tr.ExpectContinueTimeout = 1 * time.Second

	return &http.Client{
		Timeout:   remoteEvidenceFetchTimeout,
		Transport: tr,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) >= maxRemoteRedirects {
				return fmt.Errorf("%w: too many redirects while fetching remote evidence", ErrAttachmentInvalid)
			}
			u, _, err := validateRemoteArchiveURL(req.URL.String())
			if err != nil {
				return err
			}
			if _, err := resolveAndValidatePublicIPs(req.Context(), u.Hostname()); err != nil {
				return err
			}
			return nil
		},
	}, nil
}

func isForbiddenEvidenceContentType(ct string) bool {
	switch normalizeDeclaredMime(ct) {
	case "text/html", "application/xhtml+xml", "image/svg+xml", "application/javascript", "text/javascript":
		return true
	default:
		return false
	}
}

func fetchRemoteEvidence(ctx context.Context, rawURL string, proxyCfg netproxy.ProxyConfig) ([]byte, string, error) {
	u, validatedURL, err := validateRemoteArchiveURL(rawURL)
	if err != nil {
		return nil, "", err
	}
	// Pre-flight DNS validation ensures SSRF targets are blocked even when an HTTP/HTTPS proxy is enabled.
	if _, err := resolveAndValidatePublicIPs(ctx, u.Hostname()); err != nil {
		return nil, "", err
	}
	client, err := newSafeRemoteEvidenceClient(proxyCfg)
	if err != nil {
		return nil, "", err
	}

	httpReq, err := http.NewRequestWithContext(ctx, http.MethodGet, validatedURL, nil)
	if err != nil {
		return nil, "", fmt.Errorf("%w: build remote evidence request: %v", ErrAttachmentInvalid, err)
	}
	httpReq.Header.Set("Accept", "image/png, image/jpeg, image/webp, image/heic, application/pdf, application/octet-stream;q=0.8")
	httpReq.Header.Set("User-Agent", "Yunshu-EvidenceFetcher/2.2")

	resp, err := client.Do(httpReq)
	if err != nil {
		if errors.Is(err, ErrAttachmentInvalid) {
			return nil, "", err
		}
		return nil, "", fmt.Errorf("%w: fetch remote evidence failed: %v", ErrAttachmentInvalid, err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return nil, "", fmt.Errorf("%w: remote evidence URL returned HTTP %d", ErrAttachmentInvalid, resp.StatusCode)
	}
	if resp.ContentLength > MaxAttachmentBytes {
		return nil, "", fmt.Errorf("%w: remote evidence exceeds 20 MiB limit (%d bytes)", ErrAttachmentInvalid, resp.ContentLength)
	}
	if isForbiddenEvidenceContentType(resp.Header.Get("Content-Type")) {
		return nil, "", fmt.Errorf("%w: unsupported remote Content-Type %q", ErrAttachmentInvalid, resp.Header.Get("Content-Type"))
	}

	raw, err := io.ReadAll(io.LimitReader(resp.Body, MaxAttachmentBytes+1))
	if err != nil {
		return nil, "", fmt.Errorf("read remote evidence body: %w", err)
	}
	if len(raw) == 0 {
		return nil, "", fmt.Errorf("%w: remote evidence response body is empty", ErrAttachmentInvalid)
	}
	if len(raw) > MaxAttachmentBytes {
		return nil, "", fmt.Errorf("%w: remote evidence exceeds 20 MiB limit", ErrAttachmentInvalid)
	}
	return raw, validatedURL, nil
}

func inferOrigFilenameFromURL(rawURL, fallbackExt string) string {
	if u, err := url.Parse(rawURL); err == nil {
		if base := sanitizeOrigFilename(path.Base(u.Path)); base != "" {
			return base
		}
	}
	if fallbackExt != "" {
		return "remote-evidence." + fallbackExt
	}
	return "remote-evidence"
}

// AttachRemoteURL attaches remote evidence to an entity in either:
//   - "archive" (default): SSRF-safe download (<=20 MiB, 15s timeout, magic-byte validation, EXIF strip, dedupe, thumbnail) persisted with storage_mode="local" and source_url;
//   - "link": lightweight validated http/https URL reference (zero network download) persisted with storage_mode="remote_link" and source_url.
func (s *Store) AttachRemoteURL(ctx context.Context, req AttachRemoteURLInput) (AttachmentItem, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	entityType := strings.TrimSpace(req.EntityType)
	if !isValidAttachmentEntityType(entityType) {
		return AttachmentItem{}, fmt.Errorf("%w: unsupported attachment entity_type %q", ErrAttachmentInvalid, req.EntityType)
	}
	entityID := strings.TrimSpace(req.EntityID)
	if entityID == "" {
		return AttachmentItem{}, fmt.Errorf("%w: entity_id is required", ErrAttachmentInvalid)
	}
	role := strings.TrimSpace(req.Role)
	if !isValidAttachmentRole(role) {
		return AttachmentItem{}, fmt.Errorf("%w: unsupported attachment role %q", ErrAttachmentInvalid, req.Role)
	}
	mode := strings.ToLower(strings.TrimSpace(req.Mode))
	if mode == "" {
		mode = RemoteAttachModeArchive
	}
	if mode != RemoteAttachModeArchive && mode != RemoteAttachModeLink {
		return AttachmentItem{}, fmt.Errorf("%w: unsupported remote attach mode %q (allowed: archive, link)", ErrAttachmentInvalid, req.Mode)
	}
	if err := s.ensureRemoteEvidenceColumns(ctx); err != nil {
		return AttachmentItem{}, err
	}

	if mode == RemoteAttachModeLink {
		return s.attachRemoteLink(ctx, entityType, entityID, role, req)
	}
	return s.attachRemoteArchive(ctx, entityType, entityID, role, req)
}

func (s *Store) attachRemoteLink(ctx context.Context, entityType, entityID, role string, req AttachRemoteURLInput) (AttachmentItem, error) {
	_, validatedURL, err := validateRemoteLinkURL(req.URL)
	if err != nil {
		return AttachmentItem{}, err
	}
	provider, err := normalizeRemoteProvider(req.Provider, validatedURL)
	if err != nil {
		return AttachmentItem{}, err
	}

	origName := sanitizeOrigFilename(req.OrigFilename)
	if origName == "" {
		origName = inferOrigFilenameFromURL(validatedURL, "url")
	}
	caption := strings.TrimSpace(req.Caption)

	pointerPayload, err := json.Marshal(struct {
		Type     string `json:"type"`
		URL      string `json:"url"`
		Provider string `json:"provider"`
	}{
		Type:     StorageModeRemoteLink,
		URL:      validatedURL,
		Provider: provider,
	})
	if err != nil {
		return AttachmentItem{}, err
	}
	sum := sha256.Sum256(pointerPayload)
	pointerHash := hex.EncodeToString(sum[:])
	relPath := fmt.Sprintf("remote/%s/%s.json", pointerHash[:2], pointerHash)

	var root string
	if s.path != "" && s.path != ":memory:" {
		root, err = s.attachmentsRoot()
		if err != nil {
			return AttachmentItem{}, err
		}
	}

	var out AttachmentItem
	err = s.WithTx(ctx, func(tx *sql.Tx) error {
		nowStr := s.now().In(model.Shanghai).Format(time.RFC3339Nano)
		if root != "" {
			if err := writePrivateVaultFile(root, relPath, pointerPayload); err != nil {
				return err
			}
		}

		var blobID string
		scanErr := tx.QueryRowContext(ctx, `SELECT blob_id FROM attachment_blob WHERE sha256 = ?`, pointerHash).Scan(&blobID)
		if errors.Is(scanErr, sql.ErrNoRows) {
			blobID = "blb_" + model.NewRequestID()
			if _, err := tx.ExecContext(ctx, `
				INSERT INTO attachment_blob(
					blob_id, sha256, mime_type, ext, byte_size, width, height,
					orig_filename, exif_stripped, rel_path, thumb_rel_path, created_at
				) VALUES (?, ?, ?, ?, ?, NULL, NULL, ?, 0, ?, '', ?)`,
				blobID, pointerHash, "text/uri-list", "url", int64(len(pointerPayload)),
				origName, relPath, nowStr,
			); err != nil {
				return err
			}
		} else if scanErr != nil {
			return scanErr
		}

		linkID := "att_" + model.NewRequestID()
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO attachment_link(
				link_id, blob_id, entity_type, entity_id, role, caption, sort_order, created_at, removed_at,
				source_url, storage_mode, remote_provider
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`,
			linkID, blobID, entityType, entityID, role, caption, req.SortOrder, nowStr,
			validatedURL, StorageModeRemoteLink, provider,
		); err != nil {
			return err
		}

		out = AttachmentItem{
			LinkID:         linkID,
			BlobID:         blobID,
			EntityType:     entityType,
			EntityID:       entityID,
			Role:           role,
			Caption:        caption,
			SortOrder:      req.SortOrder,
			CreatedAt:      nowStr,
			SourceURL:      validatedURL,
			StorageMode:    StorageModeRemoteLink,
			RemoteProvider: provider,
			MimeType:       "text/uri-list",
			Ext:            "url",
			ByteSize:       0,
			OrigFilename:   origName,
			ExifStripped:   false,
			HasThumb:       false,
			RelPath:        relPath,
		}
		afterHash, err := canonicalAuditHash(out)
		if err != nil {
			return err
		}
		auditID, err := appendVaultAuditTx(
			ctx, tx, req.Actor, "attachment.attach_remote_link",
			[]string{linkID, blobID, entityID},
			[]string{linkID, validatedURL},
			"", afterHash, nowStr,
		)
		if err != nil {
			return err
		}
		out.AuditID = auditID
		return nil
	})
	if err != nil {
		return AttachmentItem{}, err
	}
	return out, nil
}

func (s *Store) attachRemoteArchive(ctx context.Context, entityType, entityID, role string, req AttachRemoteURLInput) (AttachmentItem, error) {
	root, err := s.attachmentsRoot()
	if err != nil {
		return AttachmentItem{}, err
	}
	proxyCfg := s.loadRemoteProxyConfig()
	if req.ProxyConfig != nil {
		proxyCfg = *req.ProxyConfig
	}
	raw, validatedURL, err := fetchRemoteEvidence(ctx, req.URL, proxyCfg)
	if err != nil {
		return AttachmentItem{}, err
	}
	provider, err := normalizeRemoteProvider(req.Provider, validatedURL)
	if err != nil {
		return AttachmentItem{}, err
	}
	sanitized, err := sanitizeAttachmentBytes(raw, "")
	if err != nil {
		return AttachmentItem{}, err
	}

	origName := sanitizeOrigFilename(req.OrigFilename)
	if origName == "" {
		origName = inferOrigFilenameFromURL(validatedURL, sanitized.Ext)
	}
	caption := strings.TrimSpace(req.Caption)
	relPath := fmt.Sprintf("sha256/%s/%s.%s", sanitized.SHA256[:2], sanitized.SHA256, sanitized.Ext)
	thumbRelPath := ""
	if len(sanitized.ThumbBytes) > 0 {
		thumbRelPath = fmt.Sprintf("thumbs/%s.jpg", sanitized.SHA256)
	}

	var out AttachmentItem
	err = s.WithTx(ctx, func(tx *sql.Tx) error {
		nowStr := s.now().In(model.Shanghai).Format(time.RFC3339Nano)
		blobID, dbMime, dbExt, dbSize, widthVal, heightVal, dbOrig, exifInt, dbRel, dbThumb, err := upsertSanitizedBlobTx(
			ctx, tx, root, sanitized, origName, relPath, thumbRelPath, nowStr,
		)
		if err != nil {
			return err
		}

		linkID := "att_" + model.NewRequestID()
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO attachment_link(
				link_id, blob_id, entity_type, entity_id, role, caption, sort_order, created_at, removed_at,
				source_url, storage_mode, remote_provider
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`,
			linkID, blobID, entityType, entityID, role, caption, req.SortOrder, nowStr,
			validatedURL, StorageModeLocal, provider,
		); err != nil {
			return err
		}

		out = AttachmentItem{
			LinkID:         linkID,
			BlobID:         blobID,
			EntityType:     entityType,
			EntityID:       entityID,
			Role:           role,
			Caption:        caption,
			SortOrder:      req.SortOrder,
			CreatedAt:      nowStr,
			SourceURL:      validatedURL,
			StorageMode:    StorageModeLocal,
			RemoteProvider: provider,
			SHA256:         sanitized.SHA256,
			MimeType:       dbMime,
			Ext:            dbExt,
			ByteSize:       dbSize,
			OrigFilename:   dbOrig,
			ExifStripped:   exifInt == 1,
			HasThumb:       dbThumb != "",
			RelPath:        dbRel,
			ThumbRelPath:   dbThumb,
		}
		if widthVal.Valid {
			w := int(widthVal.Int64)
			out.Width = &w
		}
		if heightVal.Valid {
			h := int(heightVal.Int64)
			out.Height = &h
		}
		afterHash, err := canonicalAuditHash(out)
		if err != nil {
			return err
		}
		auditID, err := appendVaultAuditTx(
			ctx, tx, req.Actor, "attachment.attach_remote_archive",
			[]string{linkID, blobID, entityID},
			[]string{linkID, "sha256:" + sanitized.SHA256, validatedURL},
			"", afterHash, nowStr,
		)
		if err != nil {
			return err
		}
		out.AuditID = auditID
		return nil
	})
	if err != nil {
		return AttachmentItem{}, err
	}
	return out, nil
}

func upsertSanitizedBlobTx(
	ctx context.Context,
	tx *sql.Tx,
	root string,
	sanitized sanitizedBlob,
	origName, relPath, thumbRelPath, nowStr string,
) (blobID, dbMime, dbExt string, dbSize int64, widthVal, heightVal sql.NullInt64, dbOrig string, exifInt int, dbRel, dbThumb string, err error) {
	if err = writePrivateVaultFile(root, relPath, sanitized.Bytes); err != nil {
		return
	}
	if thumbRelPath != "" {
		if err = writePrivateVaultFile(root, thumbRelPath, sanitized.ThumbBytes); err != nil {
			return
		}
	}

	var dbCreated string
	scanErr := tx.QueryRowContext(ctx, `
		SELECT blob_id, mime_type, ext, byte_size, width, height, orig_filename, exif_stripped, rel_path, thumb_rel_path, created_at
		FROM attachment_blob
		WHERE sha256 = ?`, sanitized.SHA256,
	).Scan(&blobID, &dbMime, &dbExt, &dbSize, &widthVal, &heightVal, &dbOrig, &exifInt, &dbRel, &dbThumb, &dbCreated)
	if errors.Is(scanErr, sql.ErrNoRows) {
		blobID = "blb_" + model.NewRequestID()
		var wPtr, hPtr any
		if sanitized.Width != nil {
			wPtr = *sanitized.Width
		}
		if sanitized.Height != nil {
			hPtr = *sanitized.Height
		}
		if sanitized.ExifStripped {
			exifInt = 1
		}
		if _, err = tx.ExecContext(ctx, `
			INSERT INTO attachment_blob(
				blob_id, sha256, mime_type, ext, byte_size, width, height,
				orig_filename, exif_stripped, rel_path, thumb_rel_path, created_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			blobID, sanitized.SHA256, sanitized.MimeType, sanitized.Ext, int64(len(sanitized.Bytes)), wPtr, hPtr,
			origName, exifInt, relPath, thumbRelPath, nowStr,
		); err != nil {
			return
		}
		dbMime = sanitized.MimeType
		dbExt = sanitized.Ext
		dbSize = int64(len(sanitized.Bytes))
		dbOrig = origName
		dbRel = relPath
		dbThumb = thumbRelPath
		if sanitized.Width != nil {
			widthVal = sql.NullInt64{Int64: int64(*sanitized.Width), Valid: true}
		}
		if sanitized.Height != nil {
			heightVal = sql.NullInt64{Int64: int64(*sanitized.Height), Valid: true}
		}
		return
	}
	err = scanErr
	return
}

// PromoteRemoteAttachment downloads and archives an existing active remote_link
// attachment into the local content-addressed vault safely.
func (s *Store) PromoteRemoteAttachment(ctx context.Context, linkID string, actor AuditActor) (AttachmentItem, error) {
	return s.PromoteRemoteAttachmentWithProxy(ctx, linkID, actor, nil)
}

// PromoteRemoteAttachmentWithProxy is PromoteRemoteAttachment with an optional explicit netproxy.ProxyConfig override.
func (s *Store) PromoteRemoteAttachmentWithProxy(ctx context.Context, linkID string, actor AuditActor, proxyOverride *netproxy.ProxyConfig) (AttachmentItem, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	lid := strings.TrimSpace(linkID)
	if lid == "" {
		return AttachmentItem{}, fmt.Errorf("%w: link_id is required", ErrAttachmentInvalid)
	}
	root, err := s.attachmentsRoot()
	if err != nil {
		return AttachmentItem{}, err
	}
	if err := s.ensureRemoteEvidenceColumns(ctx); err != nil {
		return AttachmentItem{}, err
	}

	var existing AttachmentItem
	err = s.WithReadTx(ctx, func(tx *sql.Tx) error {
		var scanErr error
		existing, scanErr = scanAttachmentItem(tx.QueryRowContext(ctx, attachmentSelectSQL+`
			WHERE l.link_id = ? AND l.removed_at IS NULL`, lid))
		if errors.Is(scanErr, sql.ErrNoRows) {
			return fmt.Errorf("%w: attachment %s not found", ErrAttachmentNotFound, lid)
		}
		return scanErr
	})
	if err != nil {
		return AttachmentItem{}, err
	}
	if existing.StorageMode == StorageModeLocal {
		return existing, nil
	}
	if strings.TrimSpace(existing.SourceURL) == "" {
		return AttachmentItem{}, fmt.Errorf("%w: attachment %s has no source_url to promote", ErrAttachmentInvalid, lid)
	}

	proxyCfg := s.loadRemoteProxyConfig()
	if proxyOverride != nil {
		proxyCfg = *proxyOverride
	}
	raw, validatedURL, err := fetchRemoteEvidence(ctx, existing.SourceURL, proxyCfg)
	if err != nil {
		return AttachmentItem{}, err
	}
	sanitized, err := sanitizeAttachmentBytes(raw, "")
	if err != nil {
		return AttachmentItem{}, err
	}

	provider := existing.RemoteProvider
	if provider == "" {
		provider = InferRemoteProvider(validatedURL)
	}
	origName := sanitizeOrigFilename(existing.OrigFilename)
	if origName == "" || origName == "remote-evidence.url" {
		origName = inferOrigFilenameFromURL(validatedURL, sanitized.Ext)
	}
	relPath := fmt.Sprintf("sha256/%s/%s.%s", sanitized.SHA256[:2], sanitized.SHA256, sanitized.Ext)
	thumbRelPath := ""
	if len(sanitized.ThumbBytes) > 0 {
		thumbRelPath = fmt.Sprintf("thumbs/%s.jpg", sanitized.SHA256)
	}

	var out AttachmentItem
	err = s.WithTx(ctx, func(tx *sql.Tx) error {
		before, scanErr := scanAttachmentItem(tx.QueryRowContext(ctx, attachmentSelectSQL+`
			WHERE l.link_id = ? AND l.removed_at IS NULL`, lid))
		if errors.Is(scanErr, sql.ErrNoRows) {
			return fmt.Errorf("%w: attachment %s not found", ErrAttachmentNotFound, lid)
		}
		if scanErr != nil {
			return scanErr
		}
		if before.StorageMode == StorageModeLocal {
			out = before
			return nil
		}
		beforeHash, err := canonicalAuditHash(before)
		if err != nil {
			return err
		}

		nowStr := s.now().In(model.Shanghai).Format(time.RFC3339Nano)
		blobID, dbMime, dbExt, dbSize, widthVal, heightVal, dbOrig, exifInt, dbRel, dbThumb, err := upsertSanitizedBlobTx(
			ctx, tx, root, sanitized, origName, relPath, thumbRelPath, nowStr,
		)
		if err != nil {
			return err
		}

		if _, err := tx.ExecContext(ctx, `
			UPDATE attachment_link
			SET blob_id = ?, source_url = ?, storage_mode = ?, remote_provider = ?
			WHERE link_id = ? AND removed_at IS NULL`,
			blobID, validatedURL, StorageModeLocal, provider, lid,
		); err != nil {
			return err
		}

		out = AttachmentItem{
			LinkID:         before.LinkID,
			BlobID:         blobID,
			EntityType:     before.EntityType,
			EntityID:       before.EntityID,
			Role:           before.Role,
			Caption:        before.Caption,
			SortOrder:      before.SortOrder,
			CreatedAt:      before.CreatedAt,
			SourceURL:      validatedURL,
			StorageMode:    StorageModeLocal,
			RemoteProvider: provider,
			SHA256:         sanitized.SHA256,
			MimeType:       dbMime,
			Ext:            dbExt,
			ByteSize:       dbSize,
			OrigFilename:   dbOrig,
			ExifStripped:   exifInt == 1,
			HasThumb:       dbThumb != "",
			RelPath:        dbRel,
			ThumbRelPath:   dbThumb,
		}
		if widthVal.Valid {
			w := int(widthVal.Int64)
			out.Width = &w
		}
		if heightVal.Valid {
			h := int(heightVal.Int64)
			out.Height = &h
		}
		afterHash, err := canonicalAuditHash(out)
		if err != nil {
			return err
		}
		auditID, err := appendVaultAuditTx(
			ctx, tx, actor, "attachment.promote_remote",
			[]string{lid, blobID, before.EntityID},
			[]string{lid, "sha256:" + sanitized.SHA256, validatedURL},
			beforeHash, afterHash, nowStr,
		)
		if err != nil {
			return err
		}
		out.AuditID = auditID
		return nil
	})
	if err != nil {
		return AttachmentItem{}, err
	}
	return out, nil
}
