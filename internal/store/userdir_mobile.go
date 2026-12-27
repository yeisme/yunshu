//go:build ios || android

package store

import "github.com/egoist/mygo"

func defaultMobileSafeUserConfigDir() (string, error) {
	return mygo.App.Path(mygo.PathUserData)
}
