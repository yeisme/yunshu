package desktop

import "testing"

func TestInitialDatasetOverride(t *testing.T) {
	for _, key := range []string{"", "real"} {
		if got, err := ResolveInitialDataset(key, ""); err != nil || got != DatasetReal {
			t.Fatalf("resolve %q = %q, %v", key, got, err)
		}
	}
	for _, key := range []string{"demo", "unknown"} {
		if _, err := ResolveInitialDataset(key, ""); err == nil {
			t.Fatalf("accepted %q", key)
		}
	}
}
