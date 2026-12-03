//go:build darwin || linux || freebsd || netbsd || openbsd || dragonfly

package profiles

import (
	"errors"
	"os"

	"golang.org/x/sys/unix"
)

// Closing the file releases the lock, including on process exit.
func lockCatalogue(file *os.File) error {
	for {
		err := unix.Flock(int(file.Fd()), unix.LOCK_EX)
		if !errors.Is(err, unix.EINTR) {
			return err
		}
	}
}
