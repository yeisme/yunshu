package updater

import (
	"crypto/ed25519"
	"crypto/sha256"
	"fmt"
	"slices"
	"strings"
)

// Build-time metadata injected via -ldflags "-X yunshu/internal/updater.<Var>=<Val>".
var (
	EngineVersion     = "1.1.0"
	BuiltInWebVersion = "1.1.0"
	RPCContractHash   = "dev"
	BuildCommit       = "dev"
	BuildDate         = ""
	// DisableWebOTA disables runtime web OTA when set to "1" (e.g. App Store iOS builds).
	DisableWebOTA = ""
)

// Channel identifies an update release track.
type Channel string

const (
	ChannelStable Channel = "stable"
	ChannelBeta   Channel = "beta"
)

// NormalizeChannel coerces unknown values to stable.
func NormalizeChannel(raw string) Channel {
	if strings.EqualFold(strings.TrimSpace(raw), string(ChannelBeta)) {
		return ChannelBeta
	}
	return ChannelStable
}

// WebBundleArtifact describes a signed frontend static bundle archive.
type WebBundleArtifact struct {
	URL       string `json:"url"`
	Size      int64  `json:"size"`
	SHA256    string `json:"sha256"`
	Signature string `json:"signature"`
}

// WebManifest describes the latest OTA frontend bundle for a channel.
type WebManifest struct {
	Schema                  int               `json:"schema"`
	Channel                 string            `json:"channel"`
	WebVersion              string            `json:"web_version"`
	EngineVersion           string            `json:"engine_version"`
	MinEngineVersion        string            `json:"min_engine_version"`
	SupportedContractHashes []string          `json:"supported_contract_hashes"`
	PublishedAt             string            `json:"published_at"`
	Notes                   string            `json:"notes,omitempty"`
	Bundle                  WebBundleArtifact `json:"bundle"`
	// ManifestSignature is the base64 Ed25519 signature over CanonicalPayloadDigest(),
	// preventing metadata spoofing or cross-version mix-and-match attacks.
	ManifestSignature string `json:"manifest_signature"`
}

// CanonicalPayloadDigest computes the deterministic SHA-256 digest of security-sensitive manifest fields.
func (m WebManifest) CanonicalPayloadDigest() []byte {
	hashes := slices.Clone(m.SupportedContractHashes)
	slices.Sort(hashes)
	canonical := strings.Join([]string{
		fmt.Sprintf("schema=%d", m.Schema),
		"channel=" + strings.TrimSpace(m.Channel),
		"web_version=" + strings.TrimSpace(m.WebVersion),
		"engine_version=" + strings.TrimSpace(m.EngineVersion),
		"min_engine_version=" + strings.TrimSpace(m.MinEngineVersion),
		"supported_contract_hashes=" + strings.Join(hashes, ","),
		"bundle_sha256=" + strings.ToLower(strings.TrimSpace(m.Bundle.SHA256)),
		fmt.Sprintf("bundle_size=%d", m.Bundle.Size),
	}, "\n")
	sum := sha256.Sum256([]byte(canonical))
	return sum[:]
}

// VerifyManifestSignature validates ManifestSignature using pub.
func (m WebManifest) VerifyManifestSignature(pub ed25519.PublicKey) error {
	if m.Schema != 1 {
		return fmt.Errorf("updater: unsupported web manifest schema %d", m.Schema)
	}
	if strings.TrimSpace(m.WebVersion) == "" || strings.TrimSpace(m.Bundle.URL) == "" || strings.TrimSpace(m.Bundle.SHA256) == "" {
		return fmt.Errorf("updater: incomplete web manifest")
	}
	return VerifyDigest(pub, m.CanonicalPayloadDigest(), m.ManifestSignature)
}

// UpdateDecisionKind classifies what action the client should take after checking a WebManifest.
type UpdateDecisionKind string

const (
	DecisionUpToDate             UpdateDecisionKind = "up_to_date"
	DecisionApplyWebOTA          UpdateDecisionKind = "apply_web_ota"
	DecisionRequireEngineUpgrade UpdateDecisionKind = "require_engine_upgrade"
	DecisionQuarantined          UpdateDecisionKind = "quarantined"
)

// WebCompatibilityDecision explains why a frontend OTA is allowed, skipped, or escalated to an engine update.
type WebCompatibilityDecision struct {
	Kind   UpdateDecisionKind `json:"kind"`
	Reason string             `json:"reason"`
}

// EvaluateWebCompatibility enforces the automatic RPC contract & engine version gate.
func EvaluateWebCompatibility(
	manifest WebManifest,
	localEngineVersion string,
	localContractHash string,
	localWebVersion string,
	quarantined []string,
) WebCompatibilityDecision {
	if slices.Contains(quarantined, manifest.WebVersion) {
		return WebCompatibilityDecision{
			Kind:   DecisionQuarantined,
			Reason: fmt.Sprintf("界面版本 %s 曾启动异常，已自动隔离跳过", manifest.WebVersion),
		}
	}
	if CompareVersions(manifest.WebVersion, localWebVersion) <= 0 {
		return WebCompatibilityDecision{
			Kind:   DecisionUpToDate,
			Reason: "当前界面已是最新版本",
		}
	}
	// If the manifest requires a newer Go engine, escalate to native Delta/full engine upgrade.
	if manifest.MinEngineVersion != "" && CompareVersions(localEngineVersion, manifest.MinEngineVersion) < 0 {
		return WebCompatibilityDecision{
			Kind:   DecisionRequireEngineUpgrade,
			Reason: fmt.Sprintf("新界面需要客户端引擎 %s 及以上（当前 %s）", manifest.MinEngineVersion, localEngineVersion),
		}
	}
	// If local engine has a real contract hash, it MUST appear in supported_contract_hashes.
	trimmedLocal := strings.TrimSpace(localContractHash)
	if trimmedLocal != "" && trimmedLocal != "dev" {
		matched := false
		for _, h := range manifest.SupportedContractHashes {
			if strings.EqualFold(strings.TrimSpace(h), trimmedLocal) {
				matched = true
				break
			}
		}
		if !matched {
			return WebCompatibilityDecision{
				Kind:   DecisionRequireEngineUpgrade,
				Reason: "新界面包含新增后端接口，需要升级客户端原生引擎",
			}
		}
	}
	return WebCompatibilityDecision{
		Kind:   DecisionApplyWebOTA,
		Reason: fmt.Sprintf("发现兼容的界面更新 %s，可免重装快速生效", manifest.WebVersion),
	}
}
