package main

import (
	"go/ast"
	"go/constant"
	"go/token"
	"go/types"
	"strconv"
	"strings"
)

type clockUse struct {
	path, function, line string
}

var clockExceptions = []clockUse{
	// Injected system-clock defaults and their existing fallbacks. The owning
	// clock or caller supplies the UTC instant or Shanghai business context.
	{"internal/app/app.go", "New", "clock:       time.Now,"},
	{"internal/app/app.go", "now", "return time.Now()"},
	{"internal/store/store.go", "OpenStore", "s := &Store{db: db, path: path, now: time.Now}"},
	{"internal/store/store.go", "OpenMaintenance", "return &Store{db: db, path: path, now: time.Now}, nil"},
	{"internal/syncclient/client.go", "New", "clock = time.Now"},
	{"internal/backup/backup.go", "NewManager", "return &Manager{Objects: objects, Clock: time.Now, Retention: defaultRetention}, nil"},
	{"internal/backup/backup.go", "now", "return time.Now().UTC()"},

	// AWS request signing uses a UTC protocol timestamp via sign(req, now.UTC()).
	{"internal/backup/object_store.go", "NewS3ObjectStore", "return &S3ObjectStore{Endpoint: strings.TrimRight(endpoint, \"/\"), Bucket: bucket, Region: \"us-east-1\", Client: http.DefaultClient, Now: time.Now}, nil"},
	{"internal/backup/object_store.go", "request", "now := time.Now()"},
	{"internal/backup/object_store.go", "List", "now := time.Now()"},

	// Legacy audit metadata is serialized as a UTC instant, separate from
	// a source transaction's business day.
	{"internal/importsvc/legacy.go", "recordAudit", "event.OccurredAt = time.Now().UTC().Format(time.RFC3339Nano)"},

	// Entropy-read failure fallbacks use epoch nanos only as ID suffixes.
	{"internal/importsvc/legacy.go", "randomToken", "return fmt.Sprintf(\"fallback-%d\", time.Now().UnixNano())"},
	{"internal/store/venture.go", "randomVentureID", "return fmt.Sprintf(\"%s%d\", prefix, time.Now().UnixNano())"},

	// CLI clock already normalizes to the shared Shanghai zone.
	{"internal/cli/cli.go", "Run", "clock = func() time.Time { return time.Now().In(model.Shanghai) }"},

	// Existing invalid-remote-timestamp fallback normalizes to Shanghai.
	// Replacing this legacy behavior with a rejected import needs a product change.
	{"internal/syncclient/apply.go", "applyLedgerEntryTx", "occTime = time.Now().In(model.Shanghai)"},

	// Legacy planning fallbacks feed ReadError or snapshot builders that
	// normalize the response timestamp through the shared Shanghai zone.
	{"internal/planning/envelope.go", "GoalsEnvelope", "return ledger.ReadError[GoalsPayload](time.Now(), \"plan; dataset=demo\", planFormula, err)"},
	{"internal/planning/envelope.go", "SnapshotEnvelope", "return ledger.ReadError[BalancePayload](time.Now(), \"plan; dataset=demo\", balanceFormula, err)"},
	{"internal/planning/envelope.go", "SimulateEnvelope", "return ledger.ReadError[SimulateResult](time.Now(), \"plan; dataset=demo\", planFormula, s.err)"},
	{"internal/planning/envelope.go", "CoordinateEnvelope", "return ledger.ReadError[CoordinateResult](time.Now(), \"plan; dataset=demo\", coordinateFormula, s.err)"},
	{"internal/planning/shock.go", "ShockRunwayEnvelope", "at = time.Now()"},
}

func timeImports(f *ast.File) map[string]bool {
	names := make(map[string]bool)
	for _, imp := range f.Imports {
		if imp.Path.Value == `"time"` || imp.Path.Value == "`time`" {
			name := "time"
			if imp.Name != nil {
				name = imp.Name.Name
			}
			names[name] = true
		}
	}
	return names
}

func timeSymbol(node ast.Node, imports map[string]bool) string {
	switch v := node.(type) {
	case *ast.SelectorExpr:
		if base, ok := v.X.(*ast.Ident); ok && imports[base.Name] {
			return v.Sel.Name
		}
	case *ast.Ident:
		if imports["."] {
			return v.Name
		}
	}
	return ""
}

func (c *check) timezone() {
	exceptions := make(map[clockUse]bool)
	for _, entry := range clockExceptions {
		exceptions[entry] = true
	}

	const zoneFile = "internal/model/model.go"
	var zoneFilePos, zoneDeclPos token.Pos
	for _, s := range c.sources {
		imports := timeImports(s.file)
		lines := strings.Split(s.text, "\n")
		for _, decl := range s.file.Decls {
			function := ""
			if f, ok := decl.(*ast.FuncDecl); ok {
				function = f.Name.Name
			}
			ast.Inspect(decl, func(node ast.Node) bool {
				switch timeSymbol(node, imports) {
				case "Local":
					c.report(node.Pos(), "业务时区不能依赖 time.Local；请使用 model.Shanghai")
					return false
				case "Now":
					line := c.positions.PositionFor(node.Pos(), false).Line
					entry := clockUse{s.path, function, strings.TrimSpace(lines[line-1])}
					if exceptions[entry] {
						delete(exceptions, entry)
					} else {
						c.report(node.Pos(), "禁止直接使用 time.Now；请复用 App.now()/已注入时钟并用 model.Shanghai 计算业务日期")
					}
					return false
				}
				return true
			})
		}
		if s.path != zoneFile {
			continue
		}
		zoneFilePos = s.file.Pos()
		for _, decl := range s.file.Decls {
			gen, ok := decl.(*ast.GenDecl)
			if !ok || gen.Tok != token.VAR {
				continue
			}
			for _, spec := range gen.Specs {
				v := spec.(*ast.ValueSpec)
				for i, name := range v.Names {
					if name.Name == "Shanghai" {
						zoneDeclPos = name.Pos()
						if i >= len(v.Values) || !c.shanghaiZone(v.Values[i], imports, s.text) {
							c.report(name.Pos(), "model.Shanghai 必须使用 Asia/Shanghai（现有 FixedZone 的偏移须为 UTC+08:00）")
						}
					}
				}
			}
		}
	}
	if !zoneFilePos.IsValid() {
		c.failed = true
		println(zoneFile + ":1: 找不到 model.Shanghai 的源文件")
	} else if !zoneDeclPos.IsValid() {
		c.report(zoneFilePos, "找不到 model.Shanghai；请保留共享 Asia/Shanghai 时区")
	}
}

func (c *check) shanghaiZone(expr ast.Expr, imports map[string]bool, text string) bool {
	call, ok := expr.(*ast.CallExpr)
	if !ok || len(call.Args) == 0 {
		return false
	}
	literal, ok := call.Args[0].(*ast.BasicLit)
	if !ok || literal.Kind != token.STRING {
		return false
	}
	name, _ := strconv.Unquote(literal.Value)
	if name != "Asia/Shanghai" {
		return false
	}
	switch timeSymbol(call.Fun, imports) {
	case "LoadLocation":
		return len(call.Args) == 1
	case "FixedZone":
		if len(call.Args) != 2 {
			return false
		}
		start := c.positions.PositionFor(call.Args[1].Pos(), false).Offset
		end := c.positions.PositionFor(call.Args[1].End(), false).Offset
		val, err := types.Eval(token.NewFileSet(), nil, token.NoPos, text[start:end])
		if err != nil || val.Value == nil || val.Value.Kind() != constant.Int {
			return false
		}
		seconds, exact := constant.Int64Val(val.Value)
		return exact && seconds == 8*3600
	default:
		return false
	}
}
