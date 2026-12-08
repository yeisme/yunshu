package main

import (
	"go/ast"
	"go/token"
	"path"
	"reflect"
	"regexp"
	"strconv"
	"strings"
)

var (
	acronymBoundary = regexp.MustCompile("([A-Z]+)([A-Z][a-z])")
	wordBoundary    = regexp.MustCompile("([a-z0-9])([A-Z])")
	minorName       = regexp.MustCompile("^[a-z][a-z0-9]*(?:_[a-z0-9]+)*_minor$")
	amountWord      = regexp.MustCompile("(?:^|_)(?:amount|price|balance|cash|revenue|principal|payment|money|cost|salary|expense|income|fee|budget|profit|debt|loss|net_worth)(?:$|_)")
	nonAmountWord   = regexp.MustCompile("(?:^|_)(?:id|code|rate|ratio|percent|pct|count|cnt|source|sources|as_of|days|months|type|kind|mode|include|date|currency|scale|enabled|warning|limit_mode|capability)(?:$|_)")
	moneyTypeName   = regexp.MustCompile("(?:^|_)(?:money|amount)(?:$|_)")
)

func snake(name string) string {
	return strings.ToLower(wordBoundary.ReplaceAllString(acronymBoundary.ReplaceAllString(name, "${1}_${2}"), "${1}_${2}"))
}

func amountName(name string) bool {
	return name == "minor" || strings.HasSuffix(name, "_minor") ||
		amountWord.MatchString(name) && !nonAmountWord.MatchString(name)
}

func jsonName(field *ast.Field) string {
	if field.Tag == nil {
		return ""
	}
	tag, _ := strconv.Unquote(field.Tag.Value)
	name, _, _ := strings.Cut(reflect.StructTag(tag).Get("json"), ",")
	return name
}

func int64Field(expr ast.Expr) bool {
	if ptr, ok := expr.(*ast.StarExpr); ok {
		expr = ptr.X
	}
	id, ok := expr.(*ast.Ident)
	return ok && id.Name == "int64"
}

type fieldKey struct {
	file, owner, field, tag, syntax string
}

func (c *check) money() {
	exceptions := moneyExceptions()
	type scope struct {
		dir, pkg string
	}
	types := make(map[scope]map[string]ast.Expr)
	for _, s := range c.sources {
		key := scope{path.Dir(s.path), s.file.Name.Name}
		if types[key] == nil {
			types[key] = make(map[string]ast.Expr)
		}
		for _, decl := range s.file.Decls {
			gen, ok := decl.(*ast.GenDecl)
			if !ok || gen.Tok != token.TYPE {
				continue
			}
			for _, spec := range gen.Specs {
				t := spec.(*ast.TypeSpec)
				types[key][t.Name.Name] = t.Type
			}
		}
	}

	for _, s := range c.sources {
		defs := types[scope{path.Dir(s.path), s.file.Name.Name}]
		// Record named structs so the same AST visit also checks anonymous payloads.
		names := make(map[*ast.StructType]string)
		ast.Inspect(s.file, func(node ast.Node) bool {
			switch v := node.(type) {
			case *ast.TypeSpec:
				if st, ok := v.Type.(*ast.StructType); ok {
					names[st] = v.Name.Name
				} else if moneyTypeName.MatchString(snake(v.Name.Name)) && usesFloat(v.Type, defs, make(map[string]bool)) {
					c.report(v.Pos(), "金额类型 %s 使用 float32/float64；请以 int64 整数分存储", v.Name.Name)
				}
			case *ast.StructType:
				c.moneyStruct(s, names[v], v, defs, exceptions)
			}
			return true
		})
	}
}

func usesFloat(expr ast.Expr, defs map[string]ast.Expr, visited map[string]bool) bool {
	found := false
	ast.Inspect(expr, func(node ast.Node) bool {
		switch v := node.(type) {
		case *ast.SelectorExpr:
			return false
		case *ast.Field:
			found = found || usesFloat(v.Type, defs, visited)
			return false
		case *ast.Ident:
			if !visited[v.Name] && defs[v.Name] != nil {
				visited[v.Name] = true
				found = found || usesFloat(defs[v.Name], defs, visited)
			} else if v.Name == "float32" || v.Name == "float64" {
				found = true
			}
		}
		return !found
	})
	return found
}

func (c *check) moneyStruct(s source, typeName string, st *ast.StructType, defs map[string]ast.Expr, exceptions map[fieldKey]bool) {
	moneyType := moneyTypeName.MatchString(snake(typeName))
	for _, field := range st.Fields.List {
		tag := jsonName(field)
		if len(field.Names) == 0 && moneyType && usesFloat(field.Type, defs, make(map[string]bool)) {
			c.report(field.Pos(), "金额类型 %s 的嵌入字段包含 float32/float64；请以 int64 整数分存储", typeName)
		}
		for _, fieldName := range field.Names {
			goName := snake(fieldName.Name)
			start := c.positions.PositionFor(field.Type.Pos(), false).Offset
			end := c.positions.PositionFor(field.Type.End(), false).Offset
			key := fieldKey{s.path, typeName, fieldName.Name, tag, s.text[start:end]}
			if exceptions[key] {
				delete(exceptions, key)
				continue
			}
			if moneyType && usesFloat(field.Type, defs, make(map[string]bool)) {
				c.report(field.Pos(), "金额类型 %s.%s 包含 float32/float64；金额字段请使用 int64 和 *_minor", typeName, fieldName.Name)
				continue
			}
			if !amountName(goName) && !amountName(tag) {
				continue
			}
			if !int64Field(field.Type) {
				c.report(field.Pos(), "金额字段 %s 必须是 int64（可空用 *int64）；请用整数分存储", fieldName.Name)
			}
			// The spec explicitly names the field Money.Minor. Other Go fields
			// use a Minor suffix, serialized as snake_case *_minor.
			validGo := minorName.MatchString(goName) || typeName == "Money" && fieldName.Name == "Minor"
			validTag := tag == "" || tag == "-" || minorName.MatchString(tag)
			if !validGo || !validTag {
				c.report(field.Pos(), "金额字段 %s 命名不符合 *_minor；请统一 Go 字段的 Minor 后缀及 JSON 标签的 _minor 后缀", fieldName.Name)
			}
		}
	}
}

func moneyExceptions() map[fieldKey]bool {
	exceptions := map[fieldKey]bool{
		// ImportMapping names a source CSV column before decimal parsing.
		{"internal/store/import.go", "ImportMapping", "Amount", "amount", "string"}: true,

		// These MCP args store int64 inside strictInt64. The wrapper rejects
		// non-integer JSON and distinguishes omission from an explicit zero.
		{"cmd/yunshu-mcp/tools.go", "ledgerDraftArgs", "AmountMinor", "amount_minor", "strictInt64"}:                           true,
		{"cmd/yunshu-mcp/tools_workflows.go", "subscriptionsDraftChangeArgs", "PriceMinor", "price_minor", "*strictInt64"}:     true,
		{"cmd/yunshu-mcp/tools_workflows.go", "amortizationSliceArg", "AmountMinor", "amount_minor", "strictInt64"}:            true,
		{"cmd/yunshu-mcp/tools_workflows.go", "amortizationSliceArg", "RemainderMinor", "remainder_minor", "*strictInt64"}:     true,
		{"cmd/yunshu-mcp/tools_workflows.go", "observedPositionArg", "MarketValueMinor", "market_value_minor", "*strictInt64"}: true,

		// Existing requests and their anonymous hash inputs carry clear switches.
		{"internal/app/goal.go", "GoalWriteRequest", "ClearTargetAmount", "clear_target_amount", "bool"}:             true,
		{"internal/app/goal.go", "", "ClearTargetAmount", "clear_target_amount", "bool"}:                             true,
		{"internal/app/subscription.go", "SubscriptionWriteRequest", "ClearPriceMinor", "clear_price_minor", "bool"}: true,
		{"internal/app/subscription.go", "", "ClearPriceMinor", "clear_price_minor", "bool"}:                         true,
		{"internal/app/venture.go", "VentureWriteRequest", "ClearRevenueTarget", "clear_revenue_target", "bool"}:     true,
		{"internal/app/venture.go", "", "ClearRevenueTarget", "clear_revenue_target", "bool"}:                        true,

		// Explanatory metadata and bcrypt's work factor carry no money.
		{"internal/ledger/dataset.go", "Dataset", "incomeBasis", "", "string"}:               true,
		{"internal/planning/types.go", "Profile", "IncomeBasis", "income_basis", "string"}:   true,
		{"internal/planning/types.go", "Profile", "ExpenseBasis", "expense_basis", "string"}: true,
		{"server/internal/auth/auth.go", "Service", "bcryptCost", "", "int"}:                 true,

		// Struct and slice containers. Their component amount fields are checked.
		{"internal/model/envelope.go", "TodayPayload", "Budget", "budget", "Budget"}:                                  true,
		{"internal/model/model.go", "TodayData", "Budget", "budget", "Budget"}:                                        true,
		{"internal/planning/envelope.go", "BalancePayload", "NetWorthSeries", "net_worth_series", "[]NetWorthPoint"}:  true,
		{"internal/planning/envelope.go", "BalancePayload", "NetWorthChange", "net_worth_change", "NetWorthChange"}:   true,
		{"internal/planning/types.go", "BalanceSheetScreen", "NetWorthSeries", "net_worth_series", "[]NetWorthPoint"}: true,
		{"internal/planning/types.go", "BalanceSheetScreen", "NetWorthChange", "net_worth_change", "NetWorthChange"}:  true,
		{"internal/planning/types.go", "planFixture", "NetWorthSeries", "net_worth_series", "[]NetWorthPoint"}:        true,
		{"internal/planning/types.go", "planFixture", "NetWorthChange", "net_worth_change", "NetWorthChange"}:         true,

		// Existing integer-cent Go names. Renaming the fields needs a business
		// edit; the serialized venture totals already use _minor.
		{"internal/app/category_analytics.go", "merchantAcc", "amount", "", "int64"}:                          true,
		{"internal/ledger/dataset.go", "entrySpec", "minor", "", "int64"}:                                     true,
		{"internal/planning/shock_baseline.go", "shockBaseline", "income", "", "int64"}:                       true,
		{"internal/store/review.go", "reviewSnapshot", "Minor", "", "int64"}:                                  true,
		{"internal/planning/venture.go", "VenturePnLSummary", "TotalRevenue", "total_revenue_minor", "int64"}: true,
		{"internal/planning/venture.go", "VenturePnLSummary", "TotalCost", "total_cost_minor", "int64"}:       true,
		{"internal/planning/venture.go", "VenturePnLSummary", "TotalNet", "total_net_minor", "int64"}:         true,
	}
	// Legacy report names are shared by app and MCP. Both serialize *_minor.
	for _, owner := range []struct{ file, name string }{
		{"internal/app/domain_queries.go", "ReportSnapshot"},
		{"cmd/yunshu-mcp/tools.go", "mcpReportJSONContent"},
	} {
		for name, tag := range map[string]string{
			"ConfirmedExpense":    "confirmed_expense_minor",
			"ConfirmedIncome":     "confirmed_income_minor",
			"PendingAmount":       "pending_amount_minor",
			"MtdExpense":          "mtd_expense_minor",
			"ActiveSubTotal":      "active_subscription_known_total_minor",
			"SecurityMarketTotal": "security_market_value_minor",
		} {
			exceptions[fieldKey{owner.file, owner.name, name, tag, "*int64"}] = true
		}
	}
	return exceptions
}
