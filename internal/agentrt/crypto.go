package agentrt

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"net"
	"net/url"
	"os"
	"path/filepath"
	"strings"
)

// ProviderPresets returns built-in provider presets along with server-side
// environment key availability (never exposing raw secret values).
func ProviderPresets() []ProviderPreset {
	geminiBase := strings.TrimRight(strings.TrimSpace(os.Getenv("GOOGLE_GEMINI_BASE_URL")), "/")
	if geminiBase == "" {
		geminiBase = "https://generativelanguage.googleapis.com"
	}
	deepseekBase := strings.TrimRight(strings.TrimSpace(os.Getenv("DEEPSEEK_BASE_URL")), "/")
	if deepseekBase == "" {
		deepseekBase = "https://api.deepseek.com/v1"
	}
	glmBase := strings.TrimRight(strings.TrimSpace(os.Getenv("GLM_BASE_URL")), "/")
	if glmBase == "" {
		glmBase = "https://open.bigmodel.cn/api/paas/v4"
	}
	return []ProviderPreset{
		{
			Provider:        "deepseek",
			Label:           "DeepSeek",
			DefaultBaseURL:  deepseekBase,
			DefaultModel:    "deepseek-chat",
			RequiresKey:     true,
			EnvKeyAvailable: strings.TrimSpace(os.Getenv("DEEPSEEK_API_KEY")) != "",
			EnvKeyLabel:     "DEEPSEEK_API_KEY",
		},
		{
			Provider:        "glm",
			Label:           "智谱 GLM",
			DefaultBaseURL:  glmBase,
			DefaultModel:    "glm-4.5-air",
			RequiresKey:     true,
			EnvKeyAvailable: strings.TrimSpace(os.Getenv("GLM_API_KEY")) != "",
			EnvKeyLabel:     "GLM_API_KEY",
		},
		{
			Provider:        "openai_compatible",
			Label:           "OpenAI 兼容接口",
			DefaultBaseURL:  "https://api.openai.com/v1",
			DefaultModel:    "gpt-4o-mini",
			RequiresKey:     true,
			EnvKeyAvailable: strings.TrimSpace(os.Getenv("OPENAI_API_KEY")) != "",
			EnvKeyLabel:     "OPENAI_API_KEY",
		},
		{
			Provider:        "ollama",
			Label:           "本机 Ollama",
			DefaultBaseURL:  "http://127.0.0.1:11434/v1",
			DefaultModel:    "qwen2.5:14b",
			RequiresKey:     false,
			EnvKeyAvailable: false,
		},
		{
			Provider:        "gemini",
			Label:           "Gemini API",
			DefaultBaseURL:  geminiBase,
			DefaultModel:    "gemini-2.5-flash",
			RequiresKey:     true,
			EnvKeyAvailable: strings.TrimSpace(os.Getenv("GEMINI_API_KEY")) != "",
			EnvKeyLabel:     "GEMINI_API_KEY",
		},
	}
}

func resolveEnvAPIKey(provider string) string {
	switch strings.ToLower(strings.TrimSpace(provider)) {
	case "deepseek":
		return strings.TrimSpace(os.Getenv("DEEPSEEK_API_KEY"))
	case "glm":
		return strings.TrimSpace(os.Getenv("GLM_API_KEY"))
	case "gemini":
		return strings.TrimSpace(os.Getenv("GEMINI_API_KEY"))
	case "openai_compatible":
		if v := strings.TrimSpace(os.Getenv("OPENAI_API_KEY")); v != "" {
			return v
		}
		return strings.TrimSpace(os.Getenv("LITELLM_API_KEY"))
	default:
		return ""
	}
}

// ValidateBaseURL accepts https endpoints and local/private HTTP endpoints
// (loopback or RFC1918 LAN) while rejecting embedded credentials or non-HTTP schemes.
func ValidateBaseURL(raw string) (string, error) {
	trimmed := strings.TrimRight(strings.TrimSpace(raw), "/")
	u, err := url.Parse(trimmed)
	if err != nil || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return "", errors.New("AI 接口地址格式无效，请使用不带查询参数和凭据的 http(s) URL")
	}
	switch u.Scheme {
	case "https":
		return trimmed, nil
	case "http":
		host := strings.ToLower(u.Hostname())
		if host == "localhost" {
			return trimmed, nil
		}
		ip := net.ParseIP(host)
		if ip != nil && (ip.IsLoopback() || ip.IsPrivate()) {
			return trimmed, nil
		}
		return "", errors.New("明文 HTTP 仅允许本机回环或局域网私有地址，公网接口必须使用 HTTPS")
	default:
		return "", errors.New("仅支持 https 或本地 http 接口地址")
	}
}

// MaskAPIKey returns a short safe hint without revealing secret entropy.
func MaskAPIKey(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	if len(s) <= 8 {
		return "****"
	}
	return s[:3] + "…" + s[len(s)-4:]
}

// SanitizeSecretError strips any API key substring from error strings before returning or persisting.
func SanitizeSecretError(err error, secrets ...string) string {
	if err == nil {
		return ""
	}
	msg := err.Error()
	for _, sec := range secrets {
		s := strings.TrimSpace(sec)
		if len(s) >= 6 {
			msg = strings.ReplaceAll(msg, s, "[redacted]")
		}
	}
	return msg
}

// keySeal manages the local per-workspace AES-256-GCM key file outside SQLite.
type keySeal struct {
	keyPath string
	memKey  []byte
}

func newKeySeal(dbPath string) *keySeal {
	trimmed := strings.TrimSpace(dbPath)
	if trimmed == "" || trimmed == ":memory:" {
		k := sha256.Sum256([]byte("yunshu-memory-ephemeral-agent-key-v1"))
		return &keySeal{memKey: k[:]}
	}
	return &keySeal{keyPath: trimmed + ".ai.key"}
}

func (k *keySeal) loadOrCreateKey() ([]byte, error) {
	if len(k.memKey) == 32 {
		return k.memKey, nil
	}
	if raw, err := os.ReadFile(k.keyPath); err == nil && len(raw) == 32 {
		return raw, nil
	}
	if err := os.MkdirAll(filepath.Dir(k.keyPath), 0o700); err != nil {
		return nil, fmt.Errorf("create ai key directory: %w", err)
	}
	buf := make([]byte, 32)
	if _, err := io.ReadFull(rand.Reader, buf); err != nil {
		return nil, fmt.Errorf("generate ai master key: %w", err)
	}
	if err := os.WriteFile(k.keyPath, buf, 0o600); err != nil {
		return nil, fmt.Errorf("write ai master key: %w", err)
	}
	return buf, nil
}

func (k *keySeal) encrypt(plaintext string) ([]byte, error) {
	if strings.TrimSpace(plaintext) == "" {
		return nil, nil
	}
	key, err := k.loadOrCreateKey()
	if err != nil {
		return nil, err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	nonce := make([]byte, gcm.NonceSize())
	if _, err := io.ReadFull(rand.Reader, nonce); err != nil {
		return nil, err
	}
	return gcm.Seal(nonce, nonce, []byte(plaintext), []byte("yunshu.agent.provider.key.v1")), nil
}

func (k *keySeal) decrypt(ciphertext []byte) (string, error) {
	if len(ciphertext) == 0 {
		return "", nil
	}
	key, err := k.loadOrCreateKey()
	if err != nil {
		return "", err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return "", err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return "", err
	}
	if len(ciphertext) < gcm.NonceSize() {
		return "", errors.New("加密密钥数据损坏，请重新保存 API Key")
	}
	nonce := ciphertext[:gcm.NonceSize()]
	plain, err := gcm.Open(nil, nonce, ciphertext[gcm.NonceSize():], []byte("yunshu.agent.provider.key.v1"))
	if err != nil {
		return "", errors.New("无法解密 API Key（本机密钥文件已变更），请重新配置")
	}
	return string(plain), nil
}
