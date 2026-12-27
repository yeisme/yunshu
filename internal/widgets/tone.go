package widgets

import "unicode/utf16"

// This file ports web/src/lib/category-palette.ts (resolveCategoryColorIndex) to Go
// so the widget snapshot's category_tone always matches the in-app palette.
//
// The JS implementation hashes with FNV-1a over `key.charCodeAt(i)`, i.e. over
// UTF-16 code units — NOT over UTF-8 bytes nor over Unicode code points.  Keys
// containing CJK or other astral-plane characters therefore hash differently in
// Go unless we encode to UTF-16 first, which is what categoryToneHash does.

// toneByIDOrIcon mirrors BY_ID_OR_ICON in category-palette.ts (id keys plus the
// icon-key subset that the palette also accepts).
var toneByIDOrIcon = map[string]int{
	// 0: 居住 / 房屋 / 物业 / 能源
	"cat_housing": 0,
	"housing":     0,
	"home":        0,
	"keyround":    0,
	"flame":       0,
	"droplets":    0,
	// 1: 餐饮 / 咖啡 / 生鲜
	"cat_food": 1,
	"food":     1,
	"coffee":   1,
	"dining":   1,
	"soup":     1,
	"wine":     1,
	// 2: 购物 / 宠物 / 礼赠
	"cat_shopping": 2,
	"shopping":     2,
	"cart":         2,
	"clothing":     2,
	"gift":         2,
	"pet":          2,
	"package":      2,
	// 3: 订阅 / 软件 / 云服务 / 数码 / 效率
	"cat_subscription": 3,
	"cat_cloud":        3,
	"cat_software":     3,
	"subscription":     3,
	"cloud":            3,
	"software":         3,
	"laptop":           3,
	"phone":            3,
	"code":             3,
	"terminal":         3,
	"database":         3,
	"server":           3,
	"tool":             3,
	// 4: 医疗 / 家庭 / 保险 / 人情
	"cat_health": 4,
	"cat_family": 4,
	"health":     4,
	"medical":    4,
	"pill":       4,
	"fitness":    4,
	"family":     4,
	"baby":       4,
	"umbrella":   4,
	"handheart":  4,
	"sparkles":   4,
	// 5: 交通 / 出行 / 车辆 / 加油
	"cat_transport": 5,
	"transport":     5,
	"vehicle":       5,
	"fuel":          5,
	"bus":           5,
	"bike":          5,
	// 6: 教育 / 阅读 / 收入 / 金融
	"cat_education": 6,
	"education":     6,
	"book":          6,
	"salary":        6,
	"bonus":         6,
	"business":      6,
	"invest":        6,
	"chartline":     6,
	"bank":          6,
	"savings":       6,
	"wallet":        6,
	"card":          6,
	// 7: 旅行 / 文娱 / 其他
	"cat_travel": 7,
	"cat_other":  7,
	"travel":     7,
	"film":       7,
	"music":      7,
	"audio":      7,
	"game":       7,
	"camera":     7,
	"ticket":     7,
	"palette":    7,
	"nature":     7,
	"other":      7,
}

// UncategorizedTone is the sentinel tone for uncategorized rows (w.warning colour).
const UncategorizedTone = -1

// IsUncategorizedCategory mirrors isUncategorizedCategory() in category-palette.ts.
func IsUncategorizedCategory(categoryID, iconKey string) bool {
	return categoryID == "uncategorized" || iconKey == "uncategorized"
}

// CategoryToneHash is FNV-1a over the UTF-16 code units of key, modulo 8.
// It is exported so tests and the vector generator can pin the exact JS behaviour.
func CategoryToneHash(key string) int {
	units := utf16.Encode([]rune(key))
	h := uint32(0x811c9dc5)
	for _, u := range units {
		h ^= uint32(u)
		h *= 0x01000193
	}
	return int(h % 8)
}

// ResolveCategoryColorIndex mirrors resolveCategoryColorIndex(): icon key wins
// over id, both are trimmed and lower-cased, and the empty seed falls back to
// "other".
func ResolveCategoryColorIndex(categoryID, iconKey string) int {
	iconNorm := lowerTrim(iconKey)
	if iconNorm != "" {
		if idx, ok := toneByIDOrIcon[iconNorm]; ok {
			return idx
		}
	}
	idNorm := lowerTrim(categoryID)
	if idNorm != "" {
		if idx, ok := toneByIDOrIcon[idNorm]; ok {
			return idx
		}
	}
	seed := idNorm
	if seed == "" {
		seed = iconNorm
	}
	if seed == "" {
		seed = "other"
	}
	return CategoryToneHash(seed)
}

// CategoryTone returns the snapshot tone (-1..7). Uncategorized rows use -1 so
// the renderers fall back to w.warning instead of a palette colour.
func CategoryTone(categoryID, iconKey string) int {
	if IsUncategorizedCategory(categoryID, iconKey) {
		return UncategorizedTone
	}
	return ResolveCategoryColorIndex(categoryID, iconKey)
}

// PresetTone resolves a quick-preset tone. Presets without a category fall back
// to their direction ("income" -> leaf green, "expense" -> violet), matching the
// golden snapshot in design §5.3.6.
func PresetTone(categoryID, direction string) int {
	if categoryID != "" {
		return CategoryTone(categoryID, "")
	}
	if direction != "" {
		return CategoryTone(direction, "")
	}
	return CategoryTone("", "")
}

// lowerTrim normalises like JS `(v ?? "").trim().toLowerCase()` for the ASCII/CJK
// keys this palette uses.
func lowerTrim(s string) string {
	start, end := 0, len(s)
	for start < end && isTrimSpace(s[start]) {
		start++
	}
	for end > start && isTrimSpace(s[end-1]) {
		end--
	}
	out := make([]byte, 0, end-start)
	for i := start; i < end; i++ {
		c := s[i]
		if c >= 'A' && c <= 'Z' {
			c += 'a' - 'A'
		}
		out = append(out, c)
	}
	return string(out)
}

func isTrimSpace(c byte) bool {
	switch c {
	case ' ', '\t', '\n', '\v', '\f', '\r':
		return true
	}
	return false
}
