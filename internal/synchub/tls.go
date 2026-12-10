package synchub

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/hex"
	"encoding/pem"
	"fmt"
	"math/big"
	"net"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// CertFingerprintDER formats a DER-encoded X.509 certificate's SHA-256 fingerprint as "sha256:<hex>".
func CertFingerprintDER(der []byte) string {
	sum := sha256.Sum256(der)
	return "sha256:" + hex.EncodeToString(sum[:])
}

// CertFingerprintPEM reads the leaf certificate from a PEM file and returns its "sha256:<hex>" fingerprint.
func CertFingerprintPEM(certPath string) (string, error) {
	raw, err := os.ReadFile(certPath)
	if err != nil {
		return "", err
	}
	block, _ := pem.Decode(raw)
	if block == nil || block.Type != "CERTIFICATE" {
		return "", fmt.Errorf("%w: invalid PEM certificate in %s", ErrInvalidArgument, certPath)
	}
	if _, err := x509.ParseCertificate(block.Bytes); err != nil {
		return "", err
	}
	return CertFingerprintDER(block.Bytes), nil
}

// EnsureSelfSignedTLS loads an existing valid ECDSA P-256 self-signed cert in dir or generates a new one
// containing loopback, discovered LAN/Tailscale IPs, extraIPs, and DNS SANs.
func EnsureSelfSignedTLS(dir string, extraIPs []net.IP, extraHosts []string, clock func() time.Time) (certPath, keyPath, certFP string, err error) {
	if clock == nil {
		return "", "", "", ErrClockRequired
	}
	if strings.TrimSpace(dir) == "" {
		return "", "", "", fmt.Errorf("%w: tls directory is required", ErrInvalidArgument)
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", "", "", err
	}
	certPath = filepath.Join(dir, "hub-cert.pem")
	keyPath = filepath.Join(dir, "hub-key.pem")

	now := clock().UTC()
	wantedIPs, wantedHosts := collectTLSNames(extraIPs, extraHosts)

	if fp, ok := validExistingCert(certPath, keyPath, wantedIPs, wantedHosts, now); ok {
		return certPath, keyPath, fp, nil
	}

	priv, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return "", "", "", err
	}
	serialLimit := new(big.Int).Lsh(big.NewInt(1), 128)
	serial, err := rand.Int(rand.Reader, serialLimit)
	if err != nil {
		return "", "", "", err
	}

	tmpl := &x509.Certificate{
		SerialNumber: serial,
		Subject: pkix.Name{
			CommonName:   "yunshu-hub",
			Organization: []string{"Yunshu Personal Sync Hub"},
		},
		NotBefore:             now.Add(-5 * time.Minute),
		NotAfter:              now.Add(825 * 24 * time.Hour),
		KeyUsage:              x509.KeyUsageKeyEncipherment | x509.KeyUsageDigitalSignature | x509.KeyUsageCertSign,
		ExtKeyUsage:           []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		BasicConstraintsValid: true,
		IsCA:                  true,
		IPAddresses:           wantedIPs,
		DNSNames:              wantedHosts,
	}

	derBytes, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &priv.PublicKey, priv)
	if err != nil {
		return "", "", "", err
	}
	keyDER, err := x509.MarshalECPrivateKey(priv)
	if err != nil {
		return "", "", "", err
	}

	certPEM := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: derBytes})
	keyPEM := pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: keyDER})

	if err := os.WriteFile(keyPath, keyPEM, 0o600); err != nil {
		return "", "", "", err
	}
	if err := os.WriteFile(certPath, certPEM, 0o644); err != nil {
		return "", "", "", err
	}
	return certPath, keyPath, CertFingerprintDER(derBytes), nil
}

func collectTLSNames(extraIPs []net.IP, extraHosts []string) ([]net.IP, []string) {
	ipSeen := map[string]struct{}{}
	var ips []net.IP
	addIP := func(ip net.IP) {
		if ip == nil {
			return
		}
		s := ip.String()
		if _, ok := ipSeen[s]; ok {
			return
		}
		ipSeen[s] = struct{}{}
		ips = append(ips, ip)
	}
	addIP(net.ParseIP("127.0.0.1"))
	addIP(net.ParseIP("::1"))
	for _, ip := range DiscoverLANIPs() {
		addIP(ip)
	}
	for _, ip := range extraIPs {
		addIP(ip)
	}

	hostSeen := map[string]struct{}{}
	var hosts []string
	addHost := func(h string) {
		h = strings.TrimSpace(h)
		if h == "" {
			return
		}
		if ip := net.ParseIP(h); ip != nil {
			addIP(ip)
			return
		}
		if _, ok := hostSeen[h]; ok {
			return
		}
		hostSeen[h] = struct{}{}
		hosts = append(hosts, h)
	}
	addHost("localhost")
	for _, h := range extraHosts {
		addHost(h)
	}
	return ips, hosts
}

func validExistingCert(certPath, keyPath string, wantedIPs []net.IP, wantedHosts []string, now time.Time) (string, bool) {
	if _, err := os.Stat(keyPath); err != nil {
		return "", false
	}
	raw, err := os.ReadFile(certPath)
	if err != nil {
		return "", false
	}
	block, _ := pem.Decode(raw)
	if block == nil || block.Type != "CERTIFICATE" {
		return "", false
	}
	cert, err := x509.ParseCertificate(block.Bytes)
	if err != nil {
		return "", false
	}
	if now.Before(cert.NotBefore) || now.Add(7*24*time.Hour).After(cert.NotAfter) {
		return "", false
	}
	haveIPs := map[string]bool{}
	for _, ip := range cert.IPAddresses {
		haveIPs[ip.String()] = true
	}
	for _, ip := range wantedIPs {
		if !haveIPs[ip.String()] {
			return "", false
		}
	}
	haveHosts := map[string]bool{}
	for _, h := range cert.DNSNames {
		haveHosts[h] = true
	}
	for _, h := range wantedHosts {
		if !haveHosts[h] {
			return "", false
		}
	}
	return CertFingerprintDER(block.Bytes), true
}
