package store

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"path"
	"regexp"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"yunshu/internal/model"
)

const (
	maxIconURLBytes   = 2 << 20 // 2 MiB
	iconFetchTimeout  = 10 * time.Second
	maxIconRedirects  = 3
	maxCardStyleRunes = 64
)

var (
	presetIconKeyPattern = regexp.MustCompile(`^[a-z0-9][a-z0-9._:-]{0,63}$`)
	cgnatPrefix          = netip.MustParsePrefix("100.64.0.0/10")
	benchmarkPrefix      = netip.MustParsePrefix("198.18.0.0/15")
)

// EntityAppearance represents a persisted entity_appearance row.
type EntityAppearance struct {
	AppearanceID string `json:"appearance_id"`
	EntityType   string `json:"entity_type"`
	EntityID     string `json:"entity_id"`
	IconMode     string `json:"icon_mode"`
	IconValue    string `json:"icon_value"`
	CardStyle    string `json:"card_style"`
	UpdatedAt    string `json:"updated_at"`
	AuditID      string `json:"audit_id,omitempty"`
}

// EntityAppearanceInput carries fields for UpsertEntityAppearance.
type EntityAppearanceInput struct {
	EntityType string     `json:"entity_type"`
	EntityID   string     `json:"entity_id"`
	IconMode   string     `json:"icon_mode"`
	IconValue  string     `json:"icon_value"`
	CardStyle  string     `json:"card_style"`
	Actor      AuditActor `json:"-"`
}

// CacheIconURLRequest describes an HTTPS icon URL to fetch and cache into the attachment vault.
type CacheIconURLRequest struct {
	URL        string     `json:"url"`
	EntityType string     `json:"entity_type,omitempty"`
	EntityID   string     `json:"entity_id,omitempty"`
	Actor      AuditActor `json:"-"`
}

// CacheIconURLResult returns the vault blob/link metadata and sanitized data URL for a cached icon.
type CacheIconURLResult struct {
	BlobID   string `json:"blob_id"`
	LinkID   string `json:"link_id"`
	DataURL  string `json:"data_url"`
	MimeType string `json:"mime_type"`
}

func isValidAppearanceEntityType(entityType string) bool {
	switch entityType {
	case "account", "subscription", "asset", "liability", "goal", "category", "venture":
		return true
	default:
		return false
	}
}

func isValidAppearanceIconMode(mode string) bool {
	switch mode {
	case "auto", "preset", "url", "attachment", "none":
		return true
	default:
		return false
	}
}

func isDisallowedIconIP(addr netip.Addr) bool {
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
	if cgnatPrefix.Contains(addr) || benchmarkPrefix.Contains(addr) {
		return true
	}
	return false
}

func isDisallowedIconHost(host string) bool {
	h := strings.ToLower(strings.TrimSuffix(strings.TrimSpace(host), "."))
	if h == "" {
		return true
	}
	if h == "localhost" ||
		strings.HasSuffix(h, ".localhost") ||
		strings.HasSuffix(h, ".local") ||
		strings.HasSuffix(h, ".internal") ||
		strings.HasSuffix(h, ".home.arpa") {
		return true
	}
	if addr, err := netip.ParseAddr(h); err == nil {
		return isDisallowedIconIP(addr)
	}
	return false
}

func validateIconHTTPSURL(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", fmt.Errorf("%w: icon_value url is required", ErrAttachmentInvalid)
	}
	for _, r := range trimmed {
		if r == 0 || unicode.IsControl(r) {
			return "", fmt.Errorf("%w: icon_value url contains control characters", ErrAttachmentInvalid)
		}
	}
	u, err := url.Parse(trimmed)
	if err != nil {
		return "", fmt.Errorf("%w: invalid icon_value url: %v", ErrAttachmentInvalid, err)
	}
	if strings.ToLower(u.Scheme) != "https" {
		return "", fmt.Errorf("%w: icon_value url must use https:// scheme", ErrAttachmentInvalid)
	}
	if u.User != nil {
		return "", fmt.Errorf("%w: icon_value url must not include user credentials", ErrAttachmentInvalid)
	}
	host := u.Hostname()
	if host == "" {
		return "", fmt.Errorf("%w: icon_value url must include a host", ErrAttachmentInvalid)
	}
	if isDisallowedIconHost(host) {
		return "", fmt.Errorf("%w: icon_value url host %q is not allowed", ErrAttachmentInvalid, host)
	}
	return trimmed, nil
}

func validateCardStyle(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if utf8.RuneCountInString(trimmed) > maxCardStyleRunes {
		return "", fmt.Errorf("%w: card_style exceeds %d characters", ErrAttachmentInvalid, maxCardStyleRunes)
	}
	for _, r := range trimmed {
		if r == 0 || unicode.IsControl(r) {
			return "", fmt.Errorf("%w: card_style contains control characters", ErrAttachmentInvalid)
		}
	}
	return trimmed, nil
}

const entityAppearanceSelectSQL = `
	SELECT appearance_id, entity_type, entity_id, icon_mode, icon_value, card_style, updated_at
	FROM entity_appearance`

func scanEntityAppearance(row interface{ Scan(...any) error }) (EntityAppearance, error) {
	var item EntityAppearance
	if err := row.Scan(
		&item.AppearanceID, &item.EntityType, &item.EntityID,
		&item.IconMode, &item.IconValue, &item.CardStyle, &item.UpdatedAt,
	); err != nil {
		return EntityAppearance{}, err
	}
	return item, nil
}

// GetEntityAppearance returns the appearance configuration for (entityType, entityID),
// or (nil, nil) if none has been saved.
func (s *Store) GetEntityAppearance(ctx context.Context, entityType, entityID string) (*EntityAppearance, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	et := strings.TrimSpace(entityType)
	if !isValidAppearanceEntityType(et) {
		return nil, fmt.Errorf("%w: unsupported appearance entity_type %q", ErrAttachmentInvalid, entityType)
	}
	eid := strings.TrimSpace(entityID)
	if eid == "" {
		return nil, fmt.Errorf("%w: entity_id is required", ErrAttachmentInvalid)
	}

	var out *EntityAppearance
	err := s.WithReadTx(ctx, func(tx *sql.Tx) error {
		item, scanErr := scanEntityAppearance(tx.QueryRowContext(ctx, entityAppearanceSelectSQL+` WHERE entity_type = ? AND entity_id = ?`, et, eid))
		if errors.Is(scanErr, sql.ErrNoRows) {
			return nil
		}
		if scanErr != nil {
			return scanErr
		}
		out = &item
		return nil
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

// ListEntityAppearances returns persisted appearances, optionally filtered by entityType
// (empty entityType returns all rows).
func (s *Store) ListEntityAppearances(ctx context.Context, entityType string) ([]EntityAppearance, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	et := strings.TrimSpace(entityType)
	if et != "" && !isValidAppearanceEntityType(et) {
		return nil, fmt.Errorf("%w: unsupported appearance entity_type %q", ErrAttachmentInvalid, entityType)
	}

	out := []EntityAppearance{}
	err := s.WithReadTx(ctx, func(tx *sql.Tx) error {
		var (
			rows *sql.Rows
			err  error
		)
		if et == "" {
			rows, err = tx.QueryContext(ctx, entityAppearanceSelectSQL+` ORDER BY entity_type ASC, entity_id ASC`)
		} else {
			rows, err = tx.QueryContext(ctx, entityAppearanceSelectSQL+` WHERE entity_type = ? ORDER BY entity_id ASC`, et)
		}
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			item, err := scanEntityAppearance(rows)
			if err != nil {
				return err
			}
			out = append(out, item)
		}
		return rows.Err()
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

// UpsertEntityAppearance validates and upserts an entity's appearance settings and
// appends an immutable `appearance.upsert` row to audit_events with before_hash/after_hash.
func (s *Store) UpsertEntityAppearance(ctx context.Context, req EntityAppearanceInput) (EntityAppearance, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	et := strings.TrimSpace(req.EntityType)
	if !isValidAppearanceEntityType(et) {
		return EntityAppearance{}, fmt.Errorf("%w: unsupported appearance entity_type %q", ErrAttachmentInvalid, req.EntityType)
	}
	eid := strings.TrimSpace(req.EntityID)
	if eid == "" {
		return EntityAppearance{}, fmt.Errorf("%w: entity_id is required", ErrAttachmentInvalid)
	}
	mode := strings.ToLower(strings.TrimSpace(req.IconMode))
	if !isValidAppearanceIconMode(mode) {
		return EntityAppearance{}, fmt.Errorf("%w: unsupported icon_mode %q", ErrAttachmentInvalid, req.IconMode)
	}
	cardStyle, err := validateCardStyle(req.CardStyle)
	if err != nil {
		return EntityAppearance{}, err
	}

	var iconValue string
	switch mode {
	case "auto", "none":
		iconValue = ""
	case "preset":
		val := strings.TrimSpace(req.IconValue)
		if !presetIconKeyPattern.MatchString(val) {
			return EntityAppearance{}, fmt.Errorf("%w: invalid preset icon_value %q", ErrAttachmentInvalid, req.IconValue)
		}
		iconValue = val
	case "url":
		validated, err := validateIconHTTPSURL(req.IconValue)
		if err != nil {
			return EntityAppearance{}, err
		}
		iconValue = validated
	case "attachment":
		val := strings.TrimSpace(req.IconValue)
		if !strings.HasPrefix(val, "blb_") && !strings.HasPrefix(val, "att_") {
			return EntityAppearance{}, fmt.Errorf("%w: attachment icon_value must start with blb_ or att_", ErrAttachmentInvalid)
		}
		iconValue = val
	}

	var out EntityAppearance
	err = s.WithTx(ctx, func(tx *sql.Tx) error {
		if mode == "attachment" {
			var exists bool
			if strings.HasPrefix(iconValue, "blb_") {
				if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM attachment_blob WHERE blob_id = ?)`, iconValue).Scan(&exists); err != nil {
					return err
				}
			} else {
				if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM attachment_link WHERE link_id = ? AND removed_at IS NULL)`, iconValue).Scan(&exists); err != nil {
					return err
				}
			}
			if !exists {
				return fmt.Errorf("%w: referenced attachment %s not found", ErrAttachmentNotFound, iconValue)
			}
		}

		nowStr := s.now().In(model.Shanghai).Format(time.RFC3339Nano)
		var appearanceID string
		var beforeHash string
		isCreate := false
		existing, scanErr := scanEntityAppearance(tx.QueryRowContext(ctx, entityAppearanceSelectSQL+` WHERE entity_type = ? AND entity_id = ?`, et, eid))
		switch {
		case scanErr == nil:
			appearanceID = existing.AppearanceID
			beforeHash, err = canonicalAuditHash(existing)
			if err != nil {
				return err
			}
		case errors.Is(scanErr, sql.ErrNoRows):
			isCreate = true
			appearanceID = "apr_" + model.NewRequestID()
		default:
			return scanErr
		}

		if _, err := tx.ExecContext(ctx, `
			INSERT INTO entity_appearance(
				appearance_id, entity_type, entity_id, icon_mode, icon_value, card_style, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(entity_type, entity_id) DO UPDATE SET
				icon_mode = excluded.icon_mode,
				icon_value = excluded.icon_value,
				card_style = excluded.card_style,
				updated_at = excluded.updated_at`,
			appearanceID, et, eid, mode, iconValue, cardStyle, nowStr,
		); err != nil {
			return err
		}

		out = EntityAppearance{
			AppearanceID: appearanceID,
			EntityType:   et,
			EntityID:     eid,
			IconMode:     mode,
			IconValue:    iconValue,
			CardStyle:    cardStyle,
			UpdatedAt:    nowStr,
		}
		afterHash, err := canonicalAuditHash(out)
		if err != nil {
			return err
		}
		auditID, err := appendVaultAuditTx(
			ctx, tx, req.Actor, "appearance.upsert",
			[]string{appearanceID, eid},
			[]string{appearanceID, afterHash},
			beforeHash, afterHash, nowStr,
		)
		if err != nil {
			return err
		}
		out.AuditID = auditID
		chOp := "update"
		if isCreate {
			chOp = "create"
		}
		if err := appendStoreChangelogTx(
			ctx, tx, req.Actor, "entity_appearance", appearanceID, chOp, 1,
			struct {
				After EntityAppearance `json:"after"`
			}{After: out},
			auditID, nowStr,
		); err != nil {
			return err
		}
		return nil
	})
	if err != nil {
		return EntityAppearance{}, err
	}
	return out, nil
}

func newSafeIconHTTPClient() *http.Client {
	dialer := &net.Dialer{
		Timeout:   5 * time.Second,
		KeepAlive: 15 * time.Second,
	}
	transport := &http.Transport{
		Proxy: nil, // ignore environment proxy to prevent SSRF proxy bypass
		DialContext: func(ctx context.Context, network, address string) (net.Conn, error) {
			host, port, err := net.SplitHostPort(address)
			if err != nil {
				return nil, fmt.Errorf("%w: invalid host address %q", ErrAttachmentInvalid, address)
			}
			if isDisallowedIconHost(host) {
				return nil, fmt.Errorf("%w: host %q is not allowed", ErrAttachmentInvalid, host)
			}
			ips, err := net.DefaultResolver.LookupIPAddr(ctx, host)
			if err != nil || len(ips) == 0 {
				return nil, fmt.Errorf("resolve icon host %q: %w", host, err)
			}
			var allowed []netip.Addr
			for _, ipAddr := range ips {
				addr, ok := netip.AddrFromSlice(ipAddr.IP)
				if !ok {
					continue
				}
				if isDisallowedIconIP(addr) {
					return nil, fmt.Errorf("%w: resolved IP %s for host %q is not allowed", ErrAttachmentInvalid, addr.String(), host)
				}
				allowed = append(allowed, addr.Unmap())
			}
			if len(allowed) == 0 {
				return nil, fmt.Errorf("%w: no public IP resolved for host %q", ErrAttachmentInvalid, host)
			}
			var lastErr error
			for _, ip := range allowed {
				conn, err := dialer.DialContext(ctx, network, net.JoinHostPort(ip.String(), port))
				if err == nil {
					return conn, nil
				}
				lastErr = err
			}
			return nil, lastErr
		},
		TLSHandshakeTimeout:   5 * time.Second,
		ResponseHeaderTimeout: 8 * time.Second,
		ExpectContinueTimeout: 1 * time.Second,
	}
	return &http.Client{
		Timeout:   iconFetchTimeout,
		Transport: transport,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) >= maxIconRedirects {
				return fmt.Errorf("%w: too many redirects while fetching icon url", ErrAttachmentInvalid)
			}
			if _, err := validateIconHTTPSURL(req.URL.String()); err != nil {
				return err
			}
			return nil
		},
	}
}

func detectIconImageMIME(raw []byte) (string, string, error) {
	switch {
	case len(raw) >= 3 && raw[0] == 0xFF && raw[1] == 0xD8 && raw[2] == 0xFF:
		return "image/jpeg", "jpg", nil
	case bytes.HasPrefix(raw, []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'}):
		return "image/png", "png", nil
	case len(raw) >= 12 && string(raw[0:4]) == "RIFF" && string(raw[8:12]) == "WEBP":
		return "image/webp", "webp", nil
	default:
		return "", "", fmt.Errorf("%w: icon url must return a PNG, JPEG, or WebP image", ErrAttachmentInvalid)
	}
}

// CacheIconURLToVault securely downloads an HTTPS image URL (with SSRF IP/DNS checks,
// 10s timeout, <= 2 MiB size limit, and PNG/JPEG/WebP magic validation), runs it through
// the EXIF-stripping attachment_blob vault pipeline, and returns the cached vault IDs and data URL.
func (s *Store) CacheIconURLToVault(ctx context.Context, req CacheIconURLRequest) (CacheIconURLResult, error) {
	return s.cacheIconURLWithClient(ctx, req, newSafeIconHTTPClient(), true)
}

func (s *Store) cacheIconURLWithClient(ctx context.Context, req CacheIconURLRequest, client *http.Client, enforceHostCheck bool) (CacheIconURLResult, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	rawURL := strings.TrimSpace(req.URL)
	if enforceHostCheck {
		validated, err := validateIconHTTPSURL(rawURL)
		if err != nil {
			return CacheIconURLResult{}, err
		}
		rawURL = validated
	} else {
		u, err := url.Parse(rawURL)
		if err != nil || strings.ToLower(u.Scheme) != "https" || u.Hostname() == "" {
			return CacheIconURLResult{}, fmt.Errorf("%w: icon_value url must use https:// scheme", ErrAttachmentInvalid)
		}
	}

	httpReq, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return CacheIconURLResult{}, fmt.Errorf("%w: invalid icon url request: %v", ErrAttachmentInvalid, err)
	}
	httpReq.Header.Set("Accept", "image/png, image/jpeg, image/webp")
	httpReq.Header.Set("User-Agent", "Yunshu-IconCache/0.7")

	resp, err := client.Do(httpReq)
	if err != nil {
		return CacheIconURLResult{}, err
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return CacheIconURLResult{}, fmt.Errorf("%w: icon url returned HTTP %d", ErrAttachmentInvalid, resp.StatusCode)
	}
	if resp.ContentLength > maxIconURLBytes {
		return CacheIconURLResult{}, fmt.Errorf("%w: icon image exceeds 2 MiB limit", ErrAttachmentInvalid)
	}

	raw, err := io.ReadAll(io.LimitReader(resp.Body, maxIconURLBytes+1))
	if err != nil {
		return CacheIconURLResult{}, fmt.Errorf("read icon response: %w", err)
	}
	if len(raw) == 0 {
		return CacheIconURLResult{}, fmt.Errorf("%w: icon response body is empty", ErrAttachmentInvalid)
	}
	if len(raw) > maxIconURLBytes {
		return CacheIconURLResult{}, fmt.Errorf("%w: icon image exceeds 2 MiB limit", ErrAttachmentInvalid)
	}

	detectedMime, ext, err := detectIconImageMIME(raw)
	if err != nil {
		return CacheIconURLResult{}, err
	}
	if ct := normalizeDeclaredMime(resp.Header.Get("Content-Type")); ct != "" && ct != "application/octet-stream" {
		if ct != "image/png" && ct != "image/jpeg" && ct != "image/webp" {
			return CacheIconURLResult{}, fmt.Errorf("%w: unsupported icon Content-Type %q", ErrAttachmentInvalid, ct)
		}
	}

	attachEntityType := strings.TrimSpace(req.EntityType)
	attachEntityID := strings.TrimSpace(req.EntityID)
	if !isValidAttachmentEntityType(attachEntityType) {
		if attachEntityType != "" && attachEntityID != "" {
			attachEntityID = attachEntityType + ":" + attachEntityID
		}
		attachEntityType = "account"
	}
	if attachEntityID == "" {
		attachEntityID = "icon_cache"
	}

	origName := "cached-icon." + ext
	if parsed, err := url.Parse(rawURL); err == nil {
		if base := sanitizeOrigFilename(path.Base(parsed.Path)); base != "" {
			origName = base
		}
	}

	item, err := s.AttachFile(ctx, AttachFileInput{
		EntityType:   attachEntityType,
		EntityID:     attachEntityID,
		Role:         "other",
		Caption:      "icon_cache",
		OrigFilename: origName,
		MimeType:     detectedMime,
		Data:         raw,
		Actor:        req.Actor,
	})
	if err != nil {
		return CacheIconURLResult{}, err
	}

	blobData, err := s.GetAttachmentData(ctx, item.LinkID, false)
	if err != nil {
		return CacheIconURLResult{}, err
	}

	return CacheIconURLResult{
		BlobID:   item.BlobID,
		LinkID:   item.LinkID,
		DataURL:  "data:" + blobData.MimeType + ";base64," + base64.StdEncoding.EncodeToString(blobData.Bytes),
		MimeType: blobData.MimeType,
	}, nil
}
