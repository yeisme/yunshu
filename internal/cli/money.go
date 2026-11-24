package cli

import (
	"fmt"
	"math"
	"strings"

	"yunshu/internal/app"
)

// ParseYuanToMinor converts a decimal Yuan string (e.g. "88.5", "88.50", "100")
// into exact positive int64 minor units (cents) using strictly integer arithmetic.
// Floating-point math is never used; values <= 0, non-numeric inputs, or >2 decimal
// places return an app.CodeInvalidArgument error.
func ParseYuanToMinor(raw string) (int64, error) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return 0, app.NewError(app.CodeInvalidArgument, false, "金额不能为空").WithDetail("field", "amount")
	}
	if strings.HasPrefix(s, "-") {
		return 0, app.NewError(app.CodeInvalidArgument, false, fmt.Sprintf("金额必须为正数: %q", raw)).WithDetail("field", "amount")
	}
	if strings.HasPrefix(s, "+") {
		s = s[1:]
		if s == "" {
			return 0, app.NewError(app.CodeInvalidArgument, false, fmt.Sprintf("金额格式无效: %q", raw)).WithDetail("field", "amount")
		}
	}

	parts := strings.Split(s, ".")
	if len(parts) > 2 {
		return 0, app.NewError(app.CodeInvalidArgument, false, fmt.Sprintf("金额格式无效（多余小数点）: %q", raw)).WithDetail("field", "amount")
	}

	intPart := parts[0]
	fracPart := ""
	if len(parts) == 2 {
		fracPart = parts[1]
	}
	if intPart == "" && fracPart == "" {
		return 0, app.NewError(app.CodeInvalidArgument, false, fmt.Sprintf("金额格式无效: %q", raw)).WithDetail("field", "amount")
	}
	if len(fracPart) > 2 {
		return 0, app.NewError(app.CodeInvalidArgument, false, fmt.Sprintf("金额最多支持两位小数（分）: %q", raw)).WithDetail("field", "amount")
	}

	var yuan int64
	for i := 0; i < len(intPart); i++ {
		c := intPart[i]
		if c < '0' || c > '9' {
			return 0, app.NewError(app.CodeInvalidArgument, false, fmt.Sprintf("金额包含非法字符: %q", raw)).WithDetail("field", "amount")
		}
		d := int64(c - '0')
		if yuan > (math.MaxInt64-d)/10 {
			return 0, app.NewError(app.CodeInvalidArgument, false, fmt.Sprintf("金额超出范围: %q", raw)).WithDetail("field", "amount")
		}
		yuan = yuan*10 + d
	}

	var cents int64
	for i := 0; i < len(fracPart); i++ {
		c := fracPart[i]
		if c < '0' || c > '9' {
			return 0, app.NewError(app.CodeInvalidArgument, false, fmt.Sprintf("金额小数部分包含非法字符: %q", raw)).WithDetail("field", "amount")
		}
		cents = cents*10 + int64(c-'0')
	}
	if len(fracPart) == 1 {
		cents *= 10
	}

	if yuan > (math.MaxInt64-cents)/100 {
		return 0, app.NewError(app.CodeInvalidArgument, false, fmt.Sprintf("金额超出 int64 分上限: %q", raw)).WithDetail("field", "amount")
	}
	total := yuan*100 + cents
	if total <= 0 {
		return 0, app.NewError(app.CodeInvalidArgument, false, fmt.Sprintf("金额必须大于 0: %q", raw)).WithDetail("field", "amount")
	}
	return total, nil
}

// FormatMinor formats an integer minor-unit amount without floating-point arithmetic.
func FormatMinor(minor int64, currency string) string {
	sign := ""
	u := uint64(minor)
	if minor < 0 {
		sign = "-"
		u = uint64(-(minor + 1)) + 1
	}
	yuan := u / 100
	cents := u % 100
	return fmt.Sprintf("%s%s%d.%02d", sign, currencyPrefix(currency), yuan, cents)
}

// FormatOptionalMinor renders nil as "—" (never 0) per Yunshu honesty rules.
func FormatOptionalMinor(minor *int64, currency string) string {
	if minor == nil {
		return "—"
	}
	return FormatMinor(*minor, currency)
}

func currencyPrefix(currency string) string {
	switch strings.ToUpper(strings.TrimSpace(currency)) {
	case "", "CNY":
		return "¥"
	case "USD":
		return "$"
	case "EUR":
		return "€"
	case "HKD":
		return "HK$"
	default:
		return strings.ToUpper(strings.TrimSpace(currency)) + " "
	}
}
