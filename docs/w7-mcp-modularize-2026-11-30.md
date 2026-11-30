# W7-2 MCP modularization

Task `T-yunshu-w7-mcp-modularize` split the workflow MCP implementation by domain while preserving the existing tool definitions, schemas, permission annotations, handlers, response envelopes, and registration order.

## File mapping

| File | Domain and contents |
| --- | --- |
| `cmd/yunshu-mcp/tools_workflows.go` | Shared workflow constants, `confirmReceipt`, central assembly, and shared scope and confirmation helpers |
| `cmd/yunshu-mcp/tools_ledger.go` | `yunshu.ledger.confirm` and `yunshu.ledger.reverse` definitions and handlers |
| `cmd/yunshu-mcp/tools_subscriptions.go` | `yunshu.subscriptions.draft_change` and `yunshu.subscriptions.confirm_change` definitions and handlers |
| `cmd/yunshu-mcp/tools_anomalies.go` | `yunshu.anomalies.list`, `yunshu.anomalies.triage_draft`, and `yunshu.anomalies.confirm_triage` definitions and handlers |
| `cmd/yunshu-mcp/tools_amortization.go` | `yunshu.amortization.preview` and `yunshu.amortization.draft_apply` definitions and handlers |
| `cmd/yunshu-mcp/tools_investments.go` | `yunshu.investments.positions` and `yunshu.investments.reconcile_draft` definitions and handlers |
| `cmd/yunshu-mcp/tools_backup_conflicts.go` | Adapter for the existing backup and sync-conflict registry in `tools_backup.go` |
| `cmd/yunshu-mcp/tools_reports_audit.go` | Adapter for the existing report and audit registry entries in `tools.go` |

The two adapter files keep the existing v1 and backup registries as their source of truth. They introduce no new registered tools and do not alter runtime behavior.

## Size reduction

`cmd/yunshu-mcp/tools_workflows.go` reduced from 1,475 lines to 100 lines. The extracted domain files contain the original schemas, annotations, payload types, and handlers without behavioral edits. Three strict integer argument structs remain in the shared file because the repository money contract allowlists their original source path.

## Verification

- `cd cmd/yunshu-mcp && go build ./...` passed.
- `cd cmd/yunshu-mcp && go vet ./...` passed.
- `cd cmd/yunshu-mcp && go test -race -v ./...` passed. The suite covered the 21-tool catalog, permission enforcement, confirmation-token lifecycle, red-team checks, subprocess stdio, idempotency, and response redaction.
- `cd cmd/yunshu-mcp && GOOS=windows GOARCH=amd64 CGO_ENABLED=0 go build ./...` passed.
- `cd cmd/yunshu-mcp && GOOS=windows GOARCH=amd64 CGO_ENABLED=0 go vet ./...` passed.
- `cd cmd/yunshu-mcp && GOOS=windows GOARCH=amd64 CGO_ENABLED=0 go test -exec=true ./...` passed.
- No Windows executable remained in `cmd/yunshu-mcp/` after cross-build verification.
