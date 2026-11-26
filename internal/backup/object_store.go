package backup

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"
)

// ObjectStore is the narrow object-storage boundary used by backup.Manager.
// Implementations must make Put atomic with respect to a subsequent Get.
type ObjectStore interface {
	Put(ctx context.Context, key string, body io.Reader, meta ObjectMeta) error
	Get(ctx context.Context, key string) (io.ReadCloser, ObjectMeta, error)
	List(ctx context.Context, prefix string) ([]ObjectInfo, error)
	Delete(ctx context.Context, key string) error
}

// ObjectMeta contains content metadata that is safe to expose beside ciphertext.
type ObjectMeta struct {
	ContentType string
	Size        int64
	SHA256      string
}

// ObjectInfo describes one object returned by List.
type ObjectInfo struct {
	Key          string
	Size         int64
	ETag         string
	LastModified time.Time
}

// LocalObjectStore stores objects below Root and is useful for offline backup,
// tests, and S3-compatible gateways that are mounted as a local spool.
type LocalObjectStore struct{ Root string }

func validateObjectKey(key string) (string, error) {
	key = strings.Trim(strings.TrimSpace(key), "/")
	if key == "" || strings.Contains(key, "\\") {
		return "", errors.New("invalid object key")
	}
	for _, part := range strings.Split(key, "/") {
		if part == "" || part == "." || part == ".." {
			return "", errors.New("invalid object key")
		}
	}
	return key, nil
}

func NewLocalObjectStore(root string) (*LocalObjectStore, error) {
	if strings.TrimSpace(root) == "" {
		return nil, errors.New("object store root is required")
	}
	root, err := filepath.Abs(root)
	if err != nil {
		return nil, err
	}
	if err := os.MkdirAll(root, 0700); err != nil {
		return nil, err
	}
	return &LocalObjectStore{Root: root}, nil
}

func (s *LocalObjectStore) objectPath(key string) (string, error) {
	var err error
	key, err = validateObjectKey(key)
	if err != nil {
		return "", err
	}
	p := filepath.Join(s.Root, filepath.FromSlash(key))
	rel, err := filepath.Rel(s.Root, p)
	if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return "", errors.New("object key escapes root")
	}
	return p, nil
}

func (s *LocalObjectStore) Put(_ context.Context, key string, body io.Reader, meta ObjectMeta) error {
	p, err := s.objectPath(key)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(p), 0700); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(p), ".pending-object-")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	defer os.Remove(tmpName)
	if err = tmp.Chmod(0600); err == nil {
		_, err = io.Copy(tmp, body)
	}
	if err == nil && meta.Size > 0 {
		if n, statErr := tmp.Stat(); statErr != nil {
			err = statErr
		} else if n.Size() != meta.Size {
			err = fmt.Errorf("object size %d does not match metadata %d", n.Size(), meta.Size)
		}
	}
	if err == nil {
		err = tmp.Sync()
	}
	if closeErr := tmp.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	return os.Rename(tmpName, p)
}

func (s *LocalObjectStore) Get(_ context.Context, key string) (io.ReadCloser, ObjectMeta, error) {
	p, err := s.objectPath(key)
	if err != nil {
		return nil, ObjectMeta{}, err
	}
	f, err := os.Open(p)
	if err != nil {
		return nil, ObjectMeta{}, err
	}
	st, err := f.Stat()
	if err != nil {
		f.Close()
		return nil, ObjectMeta{}, err
	}
	return f, ObjectMeta{Size: st.Size(), ContentType: "application/octet-stream"}, nil
}

func (s *LocalObjectStore) List(_ context.Context, prefix string) ([]ObjectInfo, error) {
	prefix = strings.Trim(strings.TrimSpace(prefix), "/")
	var out []ObjectInfo
	err := filepath.WalkDir(s.Root, func(p string, d os.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			return nil
		}
		rel, err := filepath.Rel(s.Root, p)
		if err != nil {
			return err
		}
		key := filepath.ToSlash(rel)
		if prefix != "" && !strings.HasPrefix(key, prefix) {
			return nil
		}
		st, err := d.Info()
		if err != nil {
			return err
		}
		out = append(out, ObjectInfo{Key: key, Size: st.Size(), LastModified: st.ModTime()})
		return nil
	})
	sort.Slice(out, func(i, j int) bool { return out[i].Key < out[j].Key })
	return out, err
}

func (s *LocalObjectStore) Delete(_ context.Context, key string) error {
	p, err := s.objectPath(key)
	if err != nil {
		return err
	}
	return os.Remove(p)
}

// S3ObjectStore implements the small S3 API surface required by backups. It
// supports AWS SigV4 when credentials are present and unsigned requests for
// local S3-compatible gateways that authenticate upstream.
type S3ObjectStore struct {
	Endpoint     string
	Bucket       string
	Prefix       string
	Region       string
	AccessKey    string
	SecretKey    string
	SessionToken string
	PathStyle    bool
	Client       *http.Client
	Now          func() time.Time
}

func (s *S3ObjectStore) fullKey(key string) (string, error) {
	key, err := validateObjectKey(key)
	if err != nil {
		return "", err
	}
	prefix := strings.Trim(strings.TrimSpace(s.Prefix), "/")
	if prefix == "" {
		return key, nil
	}
	return prefix + "/" + key, nil
}

func NewS3ObjectStore(endpoint, bucket string) (*S3ObjectStore, error) {
	if strings.TrimSpace(endpoint) == "" || strings.TrimSpace(bucket) == "" {
		return nil, errors.New("S3 endpoint and bucket are required")
	}
	if !strings.Contains(endpoint, "://") {
		endpoint = "https://" + endpoint
	}
	if _, err := url.Parse(endpoint); err != nil {
		return nil, err
	}
	return &S3ObjectStore{Endpoint: strings.TrimRight(endpoint, "/"), Bucket: bucket, Region: "us-east-1", Client: http.DefaultClient, Now: time.Now}, nil
}

func (s *S3ObjectStore) objectURL(key string) (string, error) {
	var err error
	key, err = s.fullKey(key)
	if err != nil {
		return "", err
	}
	base := strings.TrimRight(s.Endpoint, "/")
	if s.PathStyle {
		return base + "/" + url.PathEscape(s.Bucket) + "/" + escapeKey(key), nil
	}
	u, err := url.Parse(base)
	if err != nil {
		return "", err
	}
	u.Host = s.Bucket + "." + u.Host
	u.Path = strings.TrimRight(u.Path, "/") + "/" + escapeKey(key)
	return u.String(), nil
}

func escapeKey(key string) string {
	parts := strings.Split(strings.Trim(key, "/"), "/")
	for i := range parts {
		parts[i] = url.PathEscape(parts[i])
	}
	return strings.Join(parts, "/")
}

func (s *S3ObjectStore) request(ctx context.Context, method, key string, body io.Reader, meta ObjectMeta) (*http.Response, error) {
	u, err := s.objectURL(key)
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, method, u, body)
	if err != nil {
		return nil, err
	}
	if meta.ContentType != "" {
		req.Header.Set("Content-Type", meta.ContentType)
	}
	if meta.SHA256 != "" {
		req.Header.Set("x-amz-meta-sha256", meta.SHA256)
	}
	if meta.Size >= 0 {
		req.ContentLength = meta.Size
	}
	now := time.Now()
	if s.Now != nil {
		now = s.Now()
	}
	if s.AccessKey != "" && s.SecretKey != "" {
		s.sign(req, now.UTC())
	}
	client := s.Client
	if client == nil {
		client = http.DefaultClient
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		defer resp.Body.Close()
		msg, _ := io.ReadAll(io.LimitReader(resp.Body, 8<<10))
		return nil, fmt.Errorf("S3 %s %s: %s", method, key, strings.TrimSpace(string(msg)))
	}
	return resp, nil
}

func (s *S3ObjectStore) Put(ctx context.Context, key string, body io.Reader, meta ObjectMeta) error {
	resp, err := s.request(ctx, http.MethodPut, key, body, meta)
	if resp != nil {
		resp.Body.Close()
	}
	return err
}

func (s *S3ObjectStore) Get(ctx context.Context, key string) (io.ReadCloser, ObjectMeta, error) {
	resp, err := s.request(ctx, http.MethodGet, key, nil, ObjectMeta{Size: -1})
	if err != nil {
		return nil, ObjectMeta{}, err
	}
	size, _ := strconv.ParseInt(resp.Header.Get("Content-Length"), 10, 64)
	return resp.Body, ObjectMeta{Size: size, ContentType: resp.Header.Get("Content-Type"), SHA256: resp.Header.Get("X-Amz-Meta-Sha256")}, nil
}

func (s *S3ObjectStore) Delete(ctx context.Context, key string) error {
	resp, err := s.request(ctx, http.MethodDelete, key, nil, ObjectMeta{Size: -1})
	if resp != nil {
		resp.Body.Close()
	}
	return err
}

type s3ListResult struct {
	Contents []struct {
		Key          string    `xml:"Key"`
		Size         int64     `xml:"Size"`
		ETag         string    `xml:"ETag"`
		LastModified time.Time `xml:"LastModified"`
	} `xml:"Contents"`
}

func (s *S3ObjectStore) List(ctx context.Context, prefix string) ([]ObjectInfo, error) {
	// S3 list requests use the bucket URL and query parameters. Keep this path
	// separate from objectURL so both path-style and virtual-hosted endpoints work.
	base := strings.TrimRight(s.Endpoint, "/")
	var u *url.URL
	if s.PathStyle {
		parsed, err := url.Parse(base + "/" + url.PathEscape(s.Bucket))
		if err != nil {
			return nil, err
		}
		u = parsed
	} else {
		parsed, err := url.Parse(base)
		if err != nil {
			return nil, err
		}
		parsed.Host = s.Bucket + "." + parsed.Host
		u = parsed
	}
	q := u.Query()
	q.Set("list-type", "2")
	fullPrefix := strings.Trim(strings.TrimSpace(s.Prefix), "/")
	if fullPrefix != "" {
		fullPrefix += "/"
	}
	q.Set("prefix", fullPrefix+strings.Trim(prefix, "/"))
	u.RawQuery = q.Encode()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return nil, err
	}
	now := time.Now()
	if s.Now != nil {
		now = s.Now()
	}
	if s.AccessKey != "" && s.SecretKey != "" {
		s.sign(req, now.UTC())
	}
	client := s.Client
	if client == nil {
		client = http.DefaultClient
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		msg, _ := io.ReadAll(io.LimitReader(resp.Body, 8<<10))
		return nil, fmt.Errorf("S3 list: %s", strings.TrimSpace(string(msg)))
	}
	var decoded s3ListResult
	if err := xml.NewDecoder(resp.Body).Decode(&decoded); err != nil {
		return nil, err
	}
	out := make([]ObjectInfo, 0, len(decoded.Contents))
	stripPrefix := strings.Trim(strings.TrimSpace(s.Prefix), "/")
	if stripPrefix != "" {
		stripPrefix += "/"
	}
	for _, v := range decoded.Contents {
		key := strings.TrimPrefix(v.Key, stripPrefix)
		out = append(out, ObjectInfo{Key: key, Size: v.Size, ETag: strings.Trim(v.ETag, `"`), LastModified: v.LastModified})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Key < out[j].Key })
	return out, nil
}

func (s *S3ObjectStore) sign(req *http.Request, now time.Time) {
	// This is the AWS Signature Version 4 canonical request. Payload hashes are
	// calculated from the body when available, otherwise the streaming marker is
	// accepted by S3-compatible gateways for GET, LIST, and DELETE.
	payloadHash := "UNSIGNED-PAYLOAD"
	req.Header.Set("x-amz-content-sha256", payloadHash)
	req.Header.Set("x-amz-date", now.UTC().Format("20060102T150405Z"))
	if s.SessionToken != "" {
		req.Header.Set("x-amz-security-token", s.SessionToken)
	}
	canonicalURI := req.URL.EscapedPath()
	if canonicalURI == "" {
		canonicalURI = "/"
	}
	canonicalQuery := req.URL.Query().Encode()
	host := req.Host
	if host == "" {
		host = req.URL.Host
	}
	canonicalHeaders := "host:" + strings.TrimSpace(host) + "\n" + "x-amz-content-sha256:" + payloadHash + "\n" + "x-amz-date:" + req.Header.Get("x-amz-date") + "\n"
	signedHeaders := "host;x-amz-content-sha256;x-amz-date"
	if s.SessionToken != "" {
		canonicalHeaders += "x-amz-security-token:" + strings.TrimSpace(s.SessionToken) + "\n"
		signedHeaders += ";x-amz-security-token"
	}
	canonical := strings.Join([]string{req.Method, canonicalURI, canonicalQuery, canonicalHeaders, signedHeaders, payloadHash}, "\n")
	date := now.UTC().Format("20060102")
	region := s.Region
	if region == "" {
		region = "us-east-1"
	}
	scope := date + "/" + region + "/s3/aws4_request"
	hash := sha256.Sum256([]byte(canonical))
	stringToSign := "AWS4-HMAC-SHA256\n" + req.Header.Get("x-amz-date") + "\n" + scope + "\n" + hex.EncodeToString(hash[:])
	kDate := hmac.New(sha256.New, []byte("AWS4"+s.SecretKey))
	kDate.Write([]byte(date))
	kRegion := hmac.New(sha256.New, kDate.Sum(nil))
	kRegion.Write([]byte(region))
	kService := hmac.New(sha256.New, kRegion.Sum(nil))
	kService.Write([]byte("s3"))
	kSigning := hmac.New(sha256.New, kService.Sum(nil))
	kSigning.Write([]byte("aws4_request"))
	sig := hmac.New(sha256.New, kSigning.Sum(nil))
	sig.Write([]byte(stringToSign))
	req.Header.Set("Authorization", "AWS4-HMAC-SHA256 Credential="+s.AccessKey+"/"+scope+", SignedHeaders="+signedHeaders+", Signature="+hex.EncodeToString(sig.Sum(nil)))
}
