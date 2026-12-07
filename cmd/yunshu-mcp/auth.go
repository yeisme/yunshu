package main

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

// resolveMCPPolicy enforces agentauth v2 encrypted vault policy gates while preserving
// legacy agent_tokens.json fallback (handled by agentauth.Authenticate) when v2 is absent.
func resolveMCPPolicy(vaultDir string, base Policy, rawToken string, requireAuth bool, now time.Time) (Policy, *agentauth.AuthenticateResult, error) {
	st, stErr := agentauth.Status(vaultDir, now)
	v2Present := stErr == nil && (st.VaultInitialized || !st.IndexValid)
	if !v2Present && !requireAuth && strings.TrimSpace(rawToken) == "" {
		return base, nil, nil
	}
	res, err := agentauth.Authenticate(vaultDir, rawToken, agentauth.ChannelMCP, now)
	if err != nil {
		return Policy{}, nil, err
	}
	if !v2Present && (!res.Authenticated || res.Key == nil) {
		return Policy{}, nil, agentauth.ErrAuthRequired
	}
	if !res.Authenticated {
		return base, &res, nil
	}
	policy, err := applyAgentAuthToPolicy(base, res)
	return policy, &res, err
}

func applyAgentAuthToPolicy(base Policy, res agentauth.AuthenticateResult) (Policy, error) {
	out := base
	out.Role = "agent"
	if res.Key != nil {
		if name := strings.TrimSpace(res.Key.Name); name != "" {
			out.ActorID = name
		} else if id := strings.TrimSpace(res.Key.KeyID); id != "" {
			out.ActorID = id
		}
	}
	if len(res.EffectiveScopes) > 0 {
		out.AllowedLevels = tokenScopes(res.EffectiveScopes)
	}
	if tools := toSet(res.AllowedTools); len(tools) > 0 {
		out.AllowedTools = tools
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
