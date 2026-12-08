package desktop

import (
	"fmt"
	"strings"
)

const memoryStorePath = ":memory:"

// ResolveInitialDataset ignores saved workspace selectors left by earlier releases.
func ResolveInitialDataset(envVal, _ string) (string, error) {
	if v := strings.TrimSpace(envVal); v != "" && v != DatasetReal {
		return "", fmt.Errorf("unknown dataset %q", v)
	}
	return DatasetReal, nil
}
