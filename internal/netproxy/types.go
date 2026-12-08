package netproxy

import (
	"errors"
	"fmt"
	"net"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"
)

// ProxyType identifies the transport protocol of a proxy profile.
type ProxyType string

const (
	ProxyTypeDirect ProxyType = "direct"
	ProxyTypeSOCKS5 ProxyType = "socks5"
	ProxyTypeHTTP   ProxyType = "http"
	ProxyTypeHTTPS  ProxyType = "https"
)

const (
	// MaxProfileNameRunes bounds proxy profile display names.
	MaxProfileNameRunes = 64
)

// ProxyProfile defines a single Telegram-like proxy configuration entry.
// Password is persisted only in 0600 local storage and never exposed in ProxyProfileView.
type ProxyProfile struct {
	ID        string    `json:"id"`
	Name      string    `json:"name"`
	Type      ProxyType `json:"type"`
	Host      string    `json:"host"`
	Port      int       `json:"port"`
	Username  string    `json:"username,omitempty"`
	Password  string    `json:"password,omitempty"`
	CreatedAt string    `json:"created_at"`
	UpdatedAt string    `json:"updated_at"`
}

// ProxyConfig is the persisted native proxy configuration stored in sync_proxy.json (mode 0600).
type ProxyConfig struct {
	Enabled          bool           `json:"enabled"`
	ActiveProfileID  string         `json:"active_profile_id"`
	BypassPrivateLAN bool           `json:"bypass_private_lan"`
	BypassHosts      []string       `json:"bypass_hosts"`
	ProxyForLANHub   bool           `json:"proxy_for_lan_hub"`
	Profiles         []ProxyProfile `json:"profiles"`
	UpdatedAt        string         `json:"updated_at"`
}

// ProxyProfileView is the sanitized read model returned to frontends without plaintext passwords.
type ProxyProfileView struct {
	ID          string    `json:"id"`
	Name        string    `json:"name"`
	Type        ProxyType `json:"type"`
	Host        string    `json:"host"`
	Port        int       `json:"port"`
	Username    string    `json:"username,omitempty"`
	HasPassword bool      `json:"has_password"`
	CreatedAt   string    `json:"created_at"`
	UpdatedAt   string    `json:"updated_at"`
}

// ProxyConfigView is the sanitized configuration read model returned to frontends.
type ProxyConfigView struct {
	Enabled          bool               `json:"enabled"`
	ActiveProfileID  string             `json:"active_profile_id"`
	BypassPrivateLAN bool               `json:"bypass_private_lan"`
	BypassHosts      []string           `json:"bypass_hosts"`
	ProxyForLANHub   bool               `json:"proxy_for_lan_hub"`
	Profiles         []ProxyProfileView `json:"profiles"`
	UpdatedAt        string             `json:"updated_at"`
}

// SaveProxyProfileRequest creates or updates a proxy profile.
type SaveProxyProfileRequest struct {
	ID            string    `json:"id,omitempty"`
	Name          string    `json:"name"`
	Type          ProxyType `json:"type"`
	Host          string    `json:"host"`
	Port          int       `json:"port"`
	Username      string    `json:"username,omitempty"`
	Password      string    `json:"password,omitempty"`
	ClearPassword bool      `json:"clear_password,omitempty"`
	SetActive     bool      `json:"set_active,omitempty"`
}

// UpdateProxySettingsRequest updates global proxy routing toggles and active selection.
type UpdateProxySettingsRequest struct {
	Enabled          bool     `json:"enabled"`
	ActiveProfileID  string   `json:"active_profile_id"`
	BypassPrivateLAN bool     `json:"bypass_private_lan"`
	BypassHosts      []string `json:"bypass_hosts"`
	ProxyForLANHub   bool     `json:"proxy_for_lan_hub"`
}

// TestProxyRequest requests a connectivity and route classification probe.
type TestProxyRequest struct {
	ProfileID string `json:"profile_id,omitempty"`
	TargetURL string `json:"target_url,omitempty"`
	ForLANHub bool   `json:"for_lan_hub,omitempty"`
}

// ProxyTestResult reports the outcome of a proxy connectivity probe.
type ProxyTestResult struct {
	OK            bool   `json:"ok"`
	RouteDecision string `json:"route_decision"`
	TargetHost    string `json:"target_host"`
	ProxySummary  string `json:"proxy_summary,omitempty"`
	StatusCode    int    `json:"status_code,omitempty"`
	LatencyMs     int64  `json:"latency_ms"`
	Error         string `json:"error,omitempty"`
}

// RelayRequest represents a strictly allowlisted HTTP relay call from the desktop webview.
type RelayRequest struct {
	Method      string `json:"method"`
	URL         string `json:"url"`
	Body        string `json:"body,omitempty"`
	BearerToken string `json:"bearer_token,omitempty"`
}

// RelayResponse represents the sanitized HTTP response returned by RelayAuthRequest.
type RelayResponse struct {
	StatusCode  int    `json:"status_code"`
	ContentType string `json:"content_type,omitempty"`
	RetryAfter  string `json:"retry_after,omitempty"`
	Body        string `json:"body"`
}

// TransportOptions controls context-specific proxy routing behavior.
type TransportOptions struct {
	IsLANHub bool
}

// DefaultConfig returns the safe default proxy configuration (disabled, LAN bypass enabled).
func DefaultConfig() ProxyConfig {
	return ProxyConfig{
		Enabled:          false,
		ActiveProfileID:  "",
		BypassPrivateLAN: true,
		BypassHosts:      []string{},
		ProxyForLANHub:   false,
		Profiles:         []ProxyProfile{},
	}
}

// View returns a credential-free ProxyProfileView.
func (p ProxyProfile) View() ProxyProfileView {
	return ProxyProfileView{
		ID:          p.ID,
		Name:        p.Name,
		Type:        p.Type,
		Host:        p.Host,
		Port:        p.Port,
		Username:    p.Username,
		HasPassword: p.Password != "",
		CreatedAt:   p.CreatedAt,
		UpdatedAt:   p.UpdatedAt,
	}
}

// Summary returns a credential-free human-readable endpoint summary (never contains username/password).
func (p ProxyProfile) Summary() string {
	switch p.Type {
	case ProxyTypeDirect:
		return string(ProxyTypeDirect)
	case ProxyTypeSOCKS5, ProxyTypeHTTP, ProxyTypeHTTPS:
		if p.Host == "" || p.Port <= 0 {
			return string(p.Type)
		}
		return fmt.Sprintf("%s://%s", p.Type, net.JoinHostPort(p.Host, strconv.Itoa(p.Port)))
	default:
		return ""
	}
}

// View returns a credential-free ProxyConfigView.
func (c ProxyConfig) View() ProxyConfigView {
	bypass := make([]string, len(c.BypassHosts))
	copy(bypass, c.BypassHosts)
	profiles := make([]ProxyProfileView, 0, len(c.Profiles))
	for _, p := range c.Profiles {
		profiles = append(profiles, p.View())
	}
	return ProxyConfigView{
		Enabled:          c.Enabled,
		ActiveProfileID:  c.ActiveProfileID,
		BypassPrivateLAN: c.BypassPrivateLAN,
		BypassHosts:      bypass,
		ProxyForLANHub:   c.ProxyForLANHub,
		Profiles:         profiles,
		UpdatedAt:        c.UpdatedAt,
	}
}

// ActiveProfile returns the selected active profile if present.
func (c ProxyConfig) ActiveProfile() (ProxyProfile, bool) {
	if c.ActiveProfileID == "" {
		return ProxyProfile{}, false
	}
	for _, p := range c.Profiles {
		if p.ID == c.ActiveProfileID {
			return p, true
		}
	}
	return ProxyProfile{}, false
}

// Clone returns a deep copy of ProxyConfig.
func (c ProxyConfig) Clone() ProxyConfig {
	out := c
	if c.BypassHosts == nil {
		out.BypassHosts = []string{}
	} else {
		out.BypassHosts = make([]string, len(c.BypassHosts))
		copy(out.BypassHosts, c.BypassHosts)
	}
	if c.Profiles == nil {
		out.Profiles = []ProxyProfile{}
	} else {
		out.Profiles = make([]ProxyProfile, len(c.Profiles))
		copy(out.Profiles, c.Profiles)
	}
	return out
}

// ValidProxyType reports whether t is a supported ProxyType.
func ValidProxyType(t ProxyType) bool {
	switch t {
	case ProxyTypeDirect, ProxyTypeSOCKS5, ProxyTypeHTTP, ProxyTypeHTTPS:
		return true
	default:
		return false
	}
}

func normalizeProxyHost(raw string) (string, error) {
	host := strings.TrimSpace(raw)
	if host == "" {
		return "", nil
	}
	if strings.Contains(host, "://") {
		return "", errors.New("proxy host must not include a URL scheme")
	}
	if strings.ContainsAny(host, " \t\r\n") {
		return "", errors.New("proxy host must not contain whitespace")
	}
	if strings.ContainsAny(host, "/?#@\\") {
		return "", errors.New("proxy host must not contain path, query, fragment, or userinfo")
	}
	if strings.HasPrefix(host, "[") && strings.HasSuffix(host, "]") {
		inner := strings.TrimSuffix(strings.TrimPrefix(host, "["), "]")
		if ip := net.ParseIP(inner); ip != nil {
			host = inner
		} else {
			return "", errors.New("invalid bracketed proxy host")
		}
	}
	if ip := net.ParseIP(host); ip == nil && strings.Contains(host, ":") {
		return "", errors.New("proxy host must not include a port")
	}
	return host, nil
}

// NormalizeAndValidateProfile validates and normalizes fields of a ProxyProfile.
func NormalizeAndValidateProfile(p ProxyProfile) (ProxyProfile, error) {
	p.ID = strings.TrimSpace(p.ID)
	p.Name = strings.TrimSpace(p.Name)
	p.Type = ProxyType(strings.ToLower(strings.TrimSpace(string(p.Type))))
	p.Username = strings.TrimSpace(p.Username)

	if p.Name == "" {
		return ProxyProfile{}, errors.New("proxy profile name is required")
	}
	if utf8.RuneCountInString(p.Name) > MaxProfileNameRunes {
		return ProxyProfile{}, fmt.Errorf("proxy profile name exceeds %d characters", MaxProfileNameRunes)
	}
	if !ValidProxyType(p.Type) {
		return ProxyProfile{}, fmt.Errorf("unsupported proxy type %q", p.Type)
	}

	host, err := normalizeProxyHost(p.Host)
	if err != nil {
		return ProxyProfile{}, err
	}
	p.Host = host

	if p.Type == ProxyTypeDirect {
		if p.Port < 0 || p.Port > 65535 {
			return ProxyProfile{}, errors.New("proxy port must be between 1 and 65535")
		}
		return p, nil
	}

	if p.Host == "" {
		return ProxyProfile{}, errors.New("proxy host is required")
	}
	if p.Port < 1 || p.Port > 65535 {
		return ProxyProfile{}, errors.New("proxy port must be between 1 and 65535")
	}
	return p, nil
}

// SanitizeError scrubs embedded proxy credentials or *url.Error URLs from err strings.
func SanitizeError(err error, profiles ...ProxyProfile) string {
	if err == nil {
		return ""
	}
	var ue *url.Error
	if errors.As(err, &ue) && ue.URL != "" {
		if parsed, parseErr := url.Parse(ue.URL); parseErr == nil && parsed.User != nil {
			parsed.User = nil
			// Replace the raw URL with its credential-stripped version if present.
			msg := strings.ReplaceAll(err.Error(), ue.URL, parsed.String())
			return scrubProfileSecrets(msg, profiles...)
		}
	}
	return scrubProfileSecrets(err.Error(), profiles...)
}

var urlUserinfoPattern = regexp.MustCompile(`(?i)(https?|socks5)://[^/\s@]+@`)

func scrubProfileSecrets(msg string, profiles ...ProxyProfile) string {
	msg = urlUserinfoPattern.ReplaceAllString(msg, "$1://***@")
	for _, p := range profiles {
		if len(p.Password) >= 3 {
			msg = strings.ReplaceAll(msg, p.Password, "***")
			if qe := url.QueryEscape(p.Password); len(qe) >= 3 {
				msg = strings.ReplaceAll(msg, qe, "***")
			}
			if pe := url.PathEscape(p.Password); len(pe) >= 3 {
				msg = strings.ReplaceAll(msg, pe, "***")
			}
		}
		if len(p.Username) >= 3 {
			msg = strings.ReplaceAll(msg, p.Username+":", "***:")
			msg = strings.ReplaceAll(msg, p.Username+"@", "***@")
		}
	}
	return msg
}
