package netproxy

import (
	"errors"
	"fmt"
	"strings"
	"syscall"
	"testing"
)

func TestDiagnoseConnectionHandlesWindowsAndUnixRefused(t *testing.T) {
	cases := []struct {
		name string
		err  error
	}{
		{name: "unix-econnrefused", err: fmt.Errorf("dial tcp 127.0.0.1:1: %w", syscall.ECONNREFUSED)},
		{name: "windows-wsa-errno-10061", err: fmt.Errorf("dial tcp 127.0.0.1:1: %w", syscall.Errno(10061))},
		{name: "windows-connectex-text", err: errors.New("dial tcp 127.0.0.1:1: connectex: No connection could be made because the target machine actively refused it.")},
		{name: "unix-text", err: errors.New("dial tcp 127.0.0.1:1: connect: connection refused")},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := diagnoseConnection(tc.err).Error()
			if !strings.Contains(got, "连接被拒绝") {
				t.Fatalf("diagnoseConnection(%v) = %q, want 连接被拒绝", tc.err, got)
			}
		})
	}
}
