package render

const editorialFontStack = "-apple-system, 'PingFang SC', 'Hiragino Sans GB', 'Noto Sans CJK SC', 'Helvetica Neue', sans-serif"

// Palette defines Editorial Studio visual tokens for light and dark themes.
type Palette struct {
	Name          string
	Canvas        string
	Card          string
	CardSubtle    string
	Border        string
	GridLine      string
	Ink           string
	InkSecondary  string
	Muted         string
	Track         string
	Emerald       string
	EmeraldSoft   string
	Rose          string
	RoseSoft      string
	Cobalt        string
	CobaltSoft    string
	Amber         string
	AmberSoft     string
	Violet        string
	Teal          string
	Slate         string
	SeriesPalette []string
}

// ThemePalette returns the Editorial Studio palette for "light" or "dark".
func ThemePalette(theme string) Palette {
	if theme == ThemeDark {
		return Palette{
			Name:         ThemeDark,
			Canvas:       "#0F1115",
			Card:         "#171A21",
			CardSubtle:   "#1D212B",
			Border:       "#262B36",
			GridLine:     "#232833",
			Ink:          "#F4F4F5",
			InkSecondary: "#D4D4D8",
			Muted:        "#9CA3AF",
			Track:        "#252A35",
			Emerald:      "#34D399",
			EmeraldSoft:  "#122B24",
			Rose:         "#FB7185",
			RoseSoft:     "#2F1820",
			Cobalt:       "#60A5FA",
			CobaltSoft:   "#17253B",
			Amber:        "#FBBF24",
			AmberSoft:    "#2E2414",
			Violet:       "#A78BFA",
			Teal:         "#2DD4BF",
			Slate:        "#94A3B8",
			SeriesPalette: []string{
				"#60A5FA", // cobalt
				"#34D399", // emerald
				"#FBBF24", // amber
				"#FB7185", // rose
				"#A78BFA", // violet
				"#2DD4BF", // teal
				"#94A3B8", // slate
			},
		}
	}
	return Palette{
		Name:         ThemeLight,
		Canvas:       "#FCFBFA",
		Card:         "#FFFFFF",
		CardSubtle:   "#F7F6F3",
		Border:       "#E7E5E4",
		GridLine:     "#ECEAE6",
		Ink:          "#18181B",
		InkSecondary: "#3F3F46",
		Muted:        "#71717A",
		Track:        "#EFECE8",
		Emerald:      "#059669",
		EmeraldSoft:  "#ECFDF5",
		Rose:         "#E11D48",
		RoseSoft:     "#FFF1F2",
		Cobalt:       "#2563EB",
		CobaltSoft:   "#EFF6FF",
		Amber:        "#D97706",
		AmberSoft:    "#FFFBEB",
		Violet:       "#7C3AED",
		Teal:         "#0D9488",
		Slate:        "#64748B",
		SeriesPalette: []string{
			"#2563EB", // cobalt
			"#059669", // emerald
			"#D97706", // amber
			"#E11D48", // rose
			"#7C3AED", // violet
			"#0D9488", // teal
			"#64748B", // slate
		},
	}
}
