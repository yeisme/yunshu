package mcpserver

import (
	"errors"
	"strings"
	"time"

	"yunshu/internal/agentauth"
)

func tokenScopes(scopes []string) map[string]bool {
	allowed := map[string]bool{}
	for _, scope := range scopes {
		if lvl := strings.ToUpper(strings.TrimSpace(scope)); lvl == "R" || lvl == "D" || lvl == "C" {
			allowed[lvl] = true
		}
	}
	return allowed
}

// ResolveMCPPolicy enforces agentauth v2 encrypted vault policy gates while preserving
// legacy agent_tokens.json fallback (handled by agentauth.Authenticate) when v2 is absent.
func ResolveMCPPolicy(vaultDir string, base Policy, rawToken string, requireAuth bool, now time.Time) (Policy, *agentauth.AuthenticateResult, error) {
	return ResolveMCPPolicyWithRequest(vaultDir, base, agentauth.AuthenticateRequest{
		RawToken: rawToken,
		Channel:  agentauth.ChannelMCP,
		Now:      now,
	}, requireAuth)
}

// ResolveMCPPolicyWithRequest validates an agent authentication request (including optional
// Ed25519 verification index pinning) and intersects the authenticated key with base Policy.
func ResolveMCPPolicyWithRequest(vaultDir string, base Policy, req agentauth.AuthenticateRequest, requireAuth bool) (Policy, *agentauth.AuthenticateResult, error) {
	if strings.TrimSpace(req.Channel) == "" {
		req.Channel = agentauth.ChannelMCP
	}
	st, stErr := agentauth.Status(vaultDir, req.Now)
	v2Present := stErr == nil && (st.VaultInitialized || !st.IndexValid)
	if !v2Present && !requireAuth && strings.TrimSpace(req.RawToken) == "" {
		return base, nil, nil
	}
	res, err := agentauth.AuthenticateWithRequest(vaultDir, req)
	if err != nil {
		return Policy{}, nil, err
	}
	if !v2Present && (!res.Authenticated || res.Key == nil) {
		return Policy{}, nil, agentauth.ErrAuthRequired
	}
	if !res.Authenticated {
		if requireAuth {
			return Policy{}, nil, agentauth.ErrAuthRequired
		}
		return base, &res, nil
	}
	policy, err := ApplyAgentAuthToPolicy(base, res)
	return policy, &res, err
}

// ApplyAgentAuthToPolicy intersects an authenticated Agent Key's effective scopes,
// allowed tools, account resource scopes, and sensitivity flags onto base Policy.
// A key can never expand base Policy ceilings (levels, tools, or account scopes).
func ApplyAgentAuthToPolicy(base Policy, res agentauth.AuthenticateResult) (Policy, error) {
	out := base
	out.Role = "agent"
	if res.Key != nil {
		out.KeyID = strings.TrimSpace(res.Key.KeyID)
		if name := strings.TrimSpace(res.Key.Name); name != "" {
			out.ActorID = name
		} else if id := strings.TrimSpace(res.Key.KeyID); id != "" {
			out.ActorID = id
		}
	}
	if len(res.EffectiveScopes) > 0 {
		keyLevels := tokenScopes(res.EffectiveScopes)
		if len(out.AllowedLevels) == 0 {
			out.AllowedLevels = keyLevels
		} else {
			intersected := make(map[string]bool, len(keyLevels))
			for lvl, ok := range keyLevels {
				if ok && out.AllowedLevels[lvl] {
					intersected[lvl] = true
				}
			}
			out.AllowedLevels = intersected
		}
	}
	if tools := toSet(res.AllowedTools); len(tools) > 0 {
		if len(out.AllowedTools) == 0 {
			out.AllowedTools = tools
		} else {
			intersected := make(map[string]bool, len(tools))
			for name := range tools {
				if out.AllowedTools[name] {
					intersected[name] = true
				}
			}
			out.AllowedTools = intersected
		}
	}
	if len(res.AccountIDs) > 0 {
		if len(out.ResourceScope.AccountIDs) == 0 {
			out.ResourceScope.AccountIDs = append([]string(nil), res.AccountIDs...)
		} else {
			allowed := toSet(res.AccountIDs)
			var intersected []string
			for _, id := range out.ResourceScope.AccountIDs {
				if allowed[id] {
					intersected = append(intersected, id)
				}
			}
			if len(intersected) == 0 {
				return Policy{}, errors.New("MCP session and agent key have no accounts in common")
			}
			out.ResourceScope.AccountIDs = intersected
		}
	}
	if !res.Legacy {
		out.AllowSensitive = res.AllowSensitive
		allowRender := res.AllowRender
		out.AllowRender = &allowRender
	}
	return out, nil
}
