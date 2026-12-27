//go:build !ios && !android

package store

import "os"

func defaultMobileSafeUserConfigDir() (string, error) {
	return os.UserConfigDir()
}
