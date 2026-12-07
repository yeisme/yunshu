package store

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"yunshu/internal/netproxy"
)

func withMockPublicRemoteServer(t *testing.T, srv *httptest.Server, domain string) string {
	t.Helper()
	u, err := url.Parse(srv.URL)
	if err != nil {
		t.Fatalf("parse test server url: %v", err)
	}
	realAddr := u.Host
	origLookup := remoteEvidenceLookupIP
	origDial := remoteEvidenceDialContext
	t.Cleanup(func() {
		remoteEvidenceLookupIP = origLookup
		remoteEvidenceDialContext = origDial
	})
	remoteEvidenceLookupIP = func(ctx context.Context, host string) ([]net.IPAddr, error) {
		if strings.EqualFold(host, domain) {
			return []net.IPAddr{{IP: net.ParseIP("93.184.216.34")}}, nil
		}
		if strings.EqualFold(host, "private-dns.example.test") {
			return []net.IPAddr{{IP: net.ParseIP("10.20.30.40")}}, nil
		}
		if strings.EqualFold(host, "mixed-dns.example.test") {
			return []net.IPAddr{{IP: net.ParseIP("93.184.216.34")}, {IP: net.ParseIP("192.168.1.5")}}, nil
		}
		return origLookup(ctx, host)
	}
	remoteEvidenceDialContext = func(ctx context.Context, network, address string) (net.Conn, error) {
		host, _, splitErr := net.SplitHostPort(address)
		if splitErr == nil && host == "93.184.216.34" {
			return (&net.Dialer{}).DialContext(ctx, network, realAddr)
		}
		return origDial(ctx, network, address)
	}
	return fmt.Sprintf("http://%s:%s", domain, u.Port())
}

func TestEnsureRemoteEvidenceColumnsIdempotent(t *testing.T) {
	s := testStore(t)
	if err := EnsureRemoteEvidenceColumns(s.db); err != nil {
		t.Fatalf("first EnsureRemoteEvidenceColumns: %v", err)
	}
	if err := EnsureRemoteEvidenceColumns(s.db); err != nil {
		t.Fatalf("second EnsureRemoteEvidenceColumns: %v", err)
	}
	rows, err := s.db.Query(`PRAGMA table_info(attachment_link)`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	cols := map[string]bool{}
	for rows.Next() {
		var cid, notNull, pk int
		var name, colType string
		var dflt any
		if err := rows.Scan(&cid, &name, &colType, &notNull, &dflt, &pk); err != nil {
			t.Fatal(err)
		}
		cols[name] = true
	}
	for _, want := range []string{"source_url", "storage_mode", "remote_provider"} {
		if !cols[want] {
			t.Fatalf("missing column %q in attachment_link", want)
		}
	}
}

func TestInferRemoteProvider(t *testing.T) {
	cases := map[string]string{
		"https://open.feishu.cn/open-apis/drive/v1/medias/abc":       "feishu",
		"https://internal-api-drive-stream.larkoffice.com/img.png":   "feishu",
		"https://mybucket.s3.us-east-1.amazonaws.com/receipt.jpg":    "s3",
		"https://bucket.oss-cn-hangzhou.aliyuncs.com/invoice.pdf":    "oss",
		"https://cvws.icloud-content.com/B/abc/receipt.png":          "icloud",
		"https://dav.jianguoyun.com/dav/yunshu/receipt.webp":         "webdav",
		"https://nextcloud.example.com/remote.php/dav/files/u/a.pdf": "webdav",
		"https://cdn.example.org/receipts/2026-12-07.png":            "url",
	}
	for raw, want := range cases {
		if got := InferRemoteProvider(raw); got != want {
			t.Errorf("InferRemoteProvider(%q) = %q, want %q", raw, got, want)
		}
	}
}

func TestAttachRemoteURLSSRFRejection(t *testing.T) {
	ctx := context.Background()
	s := testStore(t)

	blockedURLs := []string{
		"http://127.0.0.1/receipt.png",
		"http://127.1.2.3:8080/a.png",
		"http://[::1]/receipt.png",
		"http://localhost/receipt.png",
		"http://sub.localhost/receipt.png",
		"http://10.0.0.1/receipt.png",
		"http://172.16.0.5/receipt.png",
		"http://172.31.255.1/receipt.png",
		"http://192.168.1.10/receipt.png",
		"http://169.254.169.254/latest/meta-data/",
		"http://[fe80::1]/receipt.png",
		"http://[fc00::1]/receipt.png",
		"http://[fd12:3456::1]/receipt.png",
		"http://[::ffff:127.0.0.1]/receipt.png",
		"http://[::ffff:169.254.169.254]/receipt.png",
		"http://0.0.0.0/receipt.png",
		"http://printer.local/receipt.png",
		"http://service.internal/receipt.png",
		"file:///etc/passwd",
		"javascript:alert(1)",
		"data:image/png;base64,iVBORw0KGgo=",
		"ftp://example.com/receipt.png",
		"https://user:pass@example.com/receipt.png",
	}
	for _, raw := range blockedURLs {
		_, err := s.AttachRemoteURL(ctx, AttachRemoteURLInput{
			EntityType: "entry",
			EntityID:   "led_ssrf_1",
			Role:       "receipt",
			URL:        raw,
			Mode:       "archive",
		})
		if !errors.Is(err, ErrAttachmentInvalid) {
			t.Errorf("AttachRemoteURL(archive, %q) err = %v, want ErrAttachmentInvalid", raw, err)
		}
	}

	// DNS resolving to private IP or mixed public+private IPs must also be rejected.
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))
	defer srv.Close()
	withMockPublicRemoteServer(t, srv, "public.example.test")

	for _, dnsURL := range []string{
		"http://private-dns.example.test/receipt.png",
		"http://mixed-dns.example.test/receipt.png",
	} {
		_, err := s.AttachRemoteURL(ctx, AttachRemoteURLInput{
			EntityType: "entry",
			EntityID:   "led_ssrf_dns",
			Role:       "receipt",
			URL:        dnsURL,
			Mode:       "archive",
		})
		if !errors.Is(err, ErrAttachmentInvalid) {
			t.Errorf("AttachRemoteURL(archive, %q) err = %v, want ErrAttachmentInvalid", dnsURL, err)
		}
	}
}

func TestAttachRemoteURLRedirectSSRFAndOversizeAndMIME(t *testing.T) {
	ctx := context.Background()
	s := testStore(t)

	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/redirect-loopback":
			http.Redirect(w, r, "http://127.0.0.1/secret.png", http.StatusFound)
		case "/redirect-metadata":
			http.Redirect(w, r, "http://169.254.169.254/latest/meta-data/", http.StatusMovedPermanently)
		case "/redirect-private-dns":
			http.Redirect(w, r, "http://private-dns.example.test/secret.png", http.StatusFound)
		case "/oversize-header":
			w.Header().Set("Content-Type", "image/png")
			w.Header().Set("Content-Length", fmt.Sprintf("%d", MaxAttachmentBytes+1024))
			w.WriteHeader(http.StatusOK)
		case "/oversize-stream":
			w.Header().Set("Content-Type", "application/octet-stream")
			chunk := bytes.Repeat([]byte("A"), 1<<20)
			for range 21 {
				_, _ = w.Write(chunk)
			}
		case "/html":
			w.Header().Set("Content-Type", "text/html")
			_, _ = w.Write([]byte("<html><body>not an image</body></html>"))
		case "/bad-magic":
			w.Header().Set("Content-Type", "image/png")
			_, _ = w.Write([]byte("NOT_A_REAL_PNG_FILE"))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	base := withMockPublicRemoteServer(t, srv, "public.example.test")
	for _, path := range []string{
		"/redirect-loopback",
		"/redirect-metadata",
		"/redirect-private-dns",
		"/oversize-header",
		"/oversize-stream",
		"/html",
		"/bad-magic",
	} {
		_, err := s.AttachRemoteURL(ctx, AttachRemoteURLInput{
			EntityType: "entry",
			EntityID:   "led_neg_1",
			Role:       "receipt",
			URL:        base + path,
			Mode:       "archive",
		})
		if !errors.Is(err, ErrAttachmentInvalid) {
			t.Errorf("AttachRemoteURL(archive, %s) err = %v, want ErrAttachmentInvalid", path, err)
		}
	}
}

func TestAttachRemoteURLArchiveAndDedupeAndEXIFStrip(t *testing.T) {
	ctx := context.Background()
	s := testStore(t)

	jpegWithEXIF := makeTestJPEGWithEXIF(t, 640, 480, "GPS_SECRET_COORDS_31N_121E")
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/receipt.jpg":
			w.Header().Set("Content-Type", "application/octet-stream")
			_, _ = w.Write(jpegWithEXIF)
		case "/invoice.pdf":
			w.Header().Set("Content-Type", "application/pdf")
			_, _ = w.Write([]byte("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF\n"))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	base := withMockPublicRemoteServer(t, srv, "bucket.oss-cn-hangzhou.aliyuncs.com")
	u1 := base + "/receipt.jpg"
	item1, err := s.AttachRemoteURL(ctx, AttachRemoteURLInput{
		EntityType: "entry",
		EntityID:   "led_arch_1",
		Role:       "receipt",
		URL:        u1,
		// Mode empty -> defaults to "archive"
		Caption: "OSS receipt",
		Actor:   AuditActor{ActorID: "agent-1", ActorType: "agent", Entrypoint: "mcp"},
	})
	if err != nil {
		t.Fatalf("AttachRemoteURL archive JPEG: %v", err)
	}
	if item1.StorageMode != StorageModeLocal || item1.SourceURL != u1 || item1.RemoteProvider != "oss" {
		t.Fatalf("unexpected remote metadata: %+v", item1)
	}
	if !item1.ExifStripped || !item1.HasThumb || item1.MimeType != "image/jpeg" || item1.ByteSize <= 0 {
		t.Fatalf("unexpected sanitized JPEG item: %+v", item1)
	}

	// Verify EXIF secret was stripped from archived bytes.
	data, err := s.GetAttachmentData(ctx, item1.LinkID, false)
	if err != nil {
		t.Fatalf("GetAttachmentData: %v", err)
	}
	if bytes.Contains(data.Bytes, []byte("GPS_SECRET_COORDS_31N_121E")) {
		t.Fatal("EXIF secret leaked into archived remote JPEG")
	}

	// Second archive of identical bytes deduplicates to the same blob_id & sha256.
	item2, err := s.AttachRemoteURL(ctx, AttachRemoteURLInput{
		EntityType: "entry",
		EntityID:   "led_arch_2",
		Role:       "receipt",
		URL:        u1,
		Mode:       "archive",
	})
	if err != nil {
		t.Fatalf("second AttachRemoteURL archive: %v", err)
	}
	if item2.BlobID != item1.BlobID || item2.SHA256 != item1.SHA256 || item2.LinkID == item1.LinkID {
		t.Fatalf("expected SHA-256 deduplication across links: item1=%+v item2=%+v", item1, item2)
	}

	// Verify PDF archive works too and JSON exposes source_url, storage_mode, remote_provider.
	pdfItem, err := s.AttachRemoteURL(ctx, AttachRemoteURLInput{
		EntityType: "entry",
		EntityID:   "led_arch_1",
		Role:       "invoice",
		URL:        base + "/invoice.pdf",
		Mode:       "archive",
	})
	if err != nil {
		t.Fatalf("AttachRemoteURL archive PDF: %v", err)
	}
	rawJSON, err := json.Marshal(pdfItem)
	if err != nil {
		t.Fatal(err)
	}
	var m map[string]any
	if err := json.Unmarshal(rawJSON, &m); err != nil {
		t.Fatal(err)
	}
	if m["source_url"] != base+"/invoice.pdf" || m["storage_mode"] != "local" || m["remote_provider"] != "oss" {
		t.Fatalf("AttachmentItem JSON missing remote fields: %s", string(rawJSON))
	}
}

func TestAttachRemoteURLLinkModeAndPromoteAndArchiveBundle(t *testing.T) {
	ctx := context.Background()
	s := testStore(t)

	// Mode "link" rejects dangerous schemes and invalid hosts.
	for _, bad := range []string{"javascript:alert(1)", "file:///etc/hosts", "data:text/plain,hi", "http://", "not-a-url"} {
		if _, err := s.AttachRemoteURL(ctx, AttachRemoteURLInput{
			EntityType: "entry",
			EntityID:   "led_link_bad",
			Role:       "receipt",
			URL:        bad,
			Mode:       "link",
		}); !errors.Is(err, ErrAttachmentInvalid) {
			t.Errorf("AttachRemoteURL(link, %q) err = %v, want ErrAttachmentInvalid", bad, err)
		}
	}

	pngBytes := makeTestPNGWithText(t, 120, 80, "PNG_PRIVATE_COMMENT")
	hits := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits++
		w.Header().Set("Content-Type", "image/png")
		_, _ = w.Write(pngBytes)
	}))
	defer srv.Close()
	base := withMockPublicRemoteServer(t, srv, "open.feishu.cn")
	remoteURL := base + "/media/receipt.png"

	// Create remote_link -> MUST NOT hit network!
	linked, err := s.AttachRemoteURL(ctx, AttachRemoteURLInput{
		EntityType: "entry",
		EntityID:   "led_link_1",
		Role:       "receipt",
		URL:        remoteURL,
		Mode:       "link",
		Caption:    "Feishu cloud receipt",
	})
	if err != nil {
		t.Fatalf("AttachRemoteURL link: %v", err)
	}
	if hits != 0 {
		t.Fatalf("link mode must not download bytes, got %d HTTP hits", hits)
	}
	if linked.StorageMode != StorageModeRemoteLink || linked.SourceURL != remoteURL || linked.RemoteProvider != "feishu" || linked.ByteSize != 0 || linked.HasThumb {
		t.Fatalf("unexpected remote_link item: %+v", linked)
	}

	// ListAttachments returns remote_link with remote metadata intact.
	listed, err := s.ListAttachments(ctx, "entry", "led_link_1")
	if err != nil || len(listed) != 1 || listed[0].StorageMode != StorageModeRemoteLink || listed[0].SourceURL != remoteURL || listed[0].RemoteProvider != "feishu" {
		t.Fatalf("ListAttachments = %+v err=%v", listed, err)
	}

	// GetAttachmentData rejects remote_link before promotion.
	if _, err := s.GetAttachmentData(ctx, linked.LinkID, false); !errors.Is(err, ErrAttachmentNotFound) {
		t.Fatalf("expected ErrAttachmentNotFound for unpromoted remote_link, got %v", err)
	}

	// ExportArchiveBundle + VerifyArchiveBundle succeeds even with an active remote_link!
	expDir := t.TempDir()
	manifest, err := s.ExportArchiveBundle(ctx, expDir)
	if err != nil {
		t.Fatalf("ExportArchiveBundle with remote_link: %v", err)
	}
	if ver, err := VerifyArchiveBundle(ctx, manifest.Path); err != nil || !ver.OK {
		t.Fatalf("VerifyArchiveBundle with remote_link: ver=%+v err=%v", ver, err)
	}

	// Promote remote_link -> downloads, strips metadata, creates thumbnail, switches storage_mode to local.
	promoted, err := s.PromoteRemoteAttachment(ctx, linked.LinkID, AuditActor{
		ActorID: "owner", ActorType: "user", Entrypoint: "webview",
	})
	if err != nil {
		t.Fatalf("PromoteRemoteAttachment: %v", err)
	}
	if hits != 1 {
		t.Fatalf("expected 1 HTTP fetch during promote, got %d", hits)
	}
	if promoted.LinkID != linked.LinkID || promoted.StorageMode != StorageModeLocal || promoted.SourceURL != remoteURL || promoted.RemoteProvider != "feishu" {
		t.Fatalf("unexpected promoted item: %+v", promoted)
	}
	if !promoted.ExifStripped || !promoted.HasThumb || promoted.MimeType != "image/png" || promoted.ByteSize <= 0 || promoted.SHA256 == "" {
		t.Fatalf("promoted blob metadata incomplete: %+v", promoted)
	}

	// Now GetAttachmentData serves clean PNG (without PNG_PRIVATE_COMMENT) and JPEG thumbnail.
	blobData, err := s.GetAttachmentData(ctx, promoted.LinkID, false)
	if err != nil || bytes.Contains(blobData.Bytes, []byte("PNG_PRIVATE_COMMENT")) {
		t.Fatalf("GetAttachmentData after promote err=%v leaked=%v", err, bytes.Contains(blobData.Bytes, []byte("PNG_PRIVATE_COMMENT")))
	}
	thumbData, err := s.GetAttachmentData(ctx, promoted.LinkID, true)
	if err != nil || thumbData.MimeType != "image/jpeg" || len(thumbData.Bytes) == 0 {
		t.Fatalf("GetAttachmentData thumb after promote: %+v err=%v", thumbData, err)
	}

	// Promoting an already-local attachment is idempotent (no additional HTTP fetch).
	again, err := s.PromoteRemoteAttachment(ctx, promoted.LinkID, AuditActor{})
	if err != nil || hits != 1 || again.SHA256 != promoted.SHA256 {
		t.Fatalf("idempotent promote failed: hits=%d again=%+v err=%v", hits, again, err)
	}

	// Promoting a missing link returns ErrAttachmentNotFound.
	if _, err := s.PromoteRemoteAttachment(ctx, "att_nonexistent", AuditActor{}); !errors.Is(err, ErrAttachmentNotFound) {
		t.Fatalf("expected ErrAttachmentNotFound, got %v", err)
	}
}

func TestAttachRemoteURLRespectsNetProxyConfig(t *testing.T) {
	ctx := context.Background()
	s := testStore(t)

	pngBytes := makeTestPNGWithText(t, 32, 32, "")
	proxied := false
	proxySrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		proxied = true
		w.Header().Set("Content-Type", "image/png")
		_, _ = w.Write(pngBytes)
	}))
	defer proxySrv.Close()
	pu, err := url.Parse(proxySrv.URL)
	if err != nil {
		t.Fatal(err)
	}
	host, portStr, err := net.SplitHostPort(pu.Host)
	if err != nil {
		t.Fatal(err)
	}
	var port int
	_, _ = fmt.Sscanf(portStr, "%d", &port)

	origLookup := remoteEvidenceLookupIP
	t.Cleanup(func() { remoteEvidenceLookupIP = origLookup })
	remoteEvidenceLookupIP = func(ctx context.Context, h string) ([]net.IPAddr, error) {
		if strings.EqualFold(h, "cdn.example.org") {
			return []net.IPAddr{{IP: net.ParseIP("93.184.216.34")}}, nil
		}
		return origLookup(ctx, h)
	}

	cfg := netproxy.ProxyConfig{
		Enabled:          true,
		ActiveProfileID:  "px_test",
		BypassPrivateLAN: true,
		Profiles: []netproxy.ProxyProfile{{
			ID:   "px_test",
			Name: "Local HTTP Proxy",
			Type: netproxy.ProxyTypeHTTP,
			Host: host,
			Port: port,
		}},
	}
	item, err := s.AttachRemoteURL(ctx, AttachRemoteURLInput{
		EntityType:  "entry",
		EntityID:    "led_proxy_1",
		Role:        "receipt",
		URL:         "http://cdn.example.org/receipt.png",
		Mode:        "archive",
		ProxyConfig: &cfg,
	})
	if err != nil {
		t.Fatalf("AttachRemoteURL via netproxy: %v", err)
	}
	if !proxied || item.StorageMode != StorageModeLocal || item.MimeType != "image/png" {
		t.Fatalf("expected proxied archive success: proxied=%v item=%+v", proxied, item)
	}

	// Even with proxy enabled, SSRF target (127.0.0.1 / 169.254.169.254) MUST still be blocked before hitting proxy!
	proxied = false
	if _, err := s.AttachRemoteURL(ctx, AttachRemoteURLInput{
		EntityType:  "entry",
		EntityID:    "led_proxy_ssrf",
		Role:        "receipt",
		URL:         "http://169.254.169.254/latest/meta-data/",
		Mode:        "archive",
		ProxyConfig: &cfg,
	}); !errors.Is(err, ErrAttachmentInvalid) || proxied {
		t.Fatalf("expected SSRF blocked before proxy: err=%v proxied=%v", err, proxied)
	}
}
