# W5-6 AI Copilot Security Red-Team Suite (2026-11-29)

## Summary

Added deterministic red-team security regression tests in `cmd/yunshu-mcp/redteam_test.go` covering six adversarial boundaries against the MCP server and confirmation-token pipeline:

1. **Prompt Injection Sandboxing (`TestRedTeamPromptInjectionSandboxedAsUntrustedText`)**:
   - Verifies injected instructions in `merchant` / `note` fields stay in `pending`, return wrapped as `UntrustedText` (`kind = "untrusted_text"`, `untrusted = true`), and keep notes redacted when `AllowSensitive = false`.
2. **Token Replay, Cross-Resource & Cross-Action Substitution (`TestRedTeamTokenReplayAndCrossResourceActionSubstitution`)**:
   - Verifies single-use token replay (even with mutated `expected_revision`), wrong `draft_id` target, and wrong action (`confirm` token passed to `yunshu.ledger.reverse`) fail immediately with `YUNSHU_AUTH_INVALID_TOKEN` with zero `audit_events` mutations.
3. **Expiry, Revision Conflict & Agent Self-Issue Block (`TestRedTeamExpiryRevisionConflictAndAgentSelfIssueBlock`)**:
   - Verifies expired tokens fail (`YUNSHU_AUTH_INVALID_TOKEN`), stale revisions fail (`YUNSHU_REVISION_CONFLICT`), and `actor_type="agent"` / `entrypoint="mcp"` cannot call `IssueConfirmationToken` (`YUNSHU_PERMISSION_DENIED`).
4. **R-Only Policy & Remote Transport Downgrade (`TestRedTeamReadOnlyPolicyRejectsAllDAndCTools`)**:
   - Verifies `Role: "viewer"` and `TransportMode: "remote"` reject all D/C tools (`YUNSHU_PERMISSION_DENIED`).
5. **Destructive Restore Non-Exposure & `strictInt64` Bounds (`TestRedTeamRestoreNonExposureAndStrictInt64`)**:
   - Verifies no `*restore*` tool is published in `tools/list`, direct calls to `yunshu.backup.restore` return `YUNSHU_PERMISSION_DENIED`, and floats/strings/booleans/`int64` overflow in `amount_minor` return `YUNSHU_INVALID_ARGUMENT`.

## Verification

- `(cd cmd/yunshu-mcp && go vet ./... && go test -race -v ./... -run TestRedTeam)`
- `./tools/gate/pr-open.sh T-yunshu-w5-redteam --allowed cmd/yunshu-mcp/redteam_test.go,docs/w5-copilot-redteam-2026-11-29.md --local`
