package main

import (
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/cli"
	"yunshu/internal/profiles"
	"yunshu/internal/store"
)

func usesActiveProfile(command []string) bool {
	switch command[0] {
	case "profile", "proxy", "version", "-h", "backups", "verify", "restore":
		return false
	case "backup":
		// Backup restore must always receive its database target explicitly.
		return len(command) > 1 && command[1] == "create"
	default:
		return true
	}
}

// The catalogue belongs to the user's configuration directory, independently
// of any --db or YUNSHU_DB override for individual ledger operations.
func profileManager(clock func() time.Time) (*profiles.Manager, error) {
	dir, err := os.UserConfigDir()
	if err != nil {
		return nil, err
	}
	dir = filepath.Join(dir, store.AppName)
	return profiles.NewManager(dir, filepath.Join(dir, "yunshu.db"), clock), nil
}

func activeProfileDB(clock func() time.Time) (string, error) {
	mgr, err := profileManager(clock)
	if err != nil {
		return "", err
	}
	state, err := mgr.List()
	if err != nil {
		return "", err
	}
	for _, p := range state.Profiles {
		if p.ProfileID == state.ActiveProfileID {
			return p.DBPath, checkProfileDB(p)
		}
	}
	return "", fmt.Errorf("找不到当前账本 %q", state.ActiveProfileID)
}

// The legacy default database is created on first use. Additional ledgers
// were created with their profile and must never be silently recreated.
func checkProfileDB(p profiles.ProfileRecord) error {
	if p.IsDefault {
		return nil
	}
	info, err := os.Stat(p.DBPath)
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() {
		return fmt.Errorf("账本数据库不是普通文件: %s", p.DBPath)
	}
	return nil
}

func (r *completeRunner) cmdProfile(args []string) int {
	sub := args[0]
	fs := flag.NewFlagSet("profile "+sub, flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	var name, icon string
	switch sub {
	case "create":
		fs.StringVar(&name, "name", "", "账本名称")
		fs.StringVar(&icon, "icon", "", "账本图标")
	case "switch", "list":
	default:
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "未知 profile 子命令"))
	}
	if handled, code := r.parseCompleteFlags(fs, args[1:], nil, func() { r.usage("profile") }); handled {
		return code
	}
	if sub == "switch" && fs.NArg() != 1 || sub != "switch" && fs.NArg() != 0 {
		return r.fail(app.NewError(app.CodeInvalidArgument, false, "profile switch 需要一个账本 ID，list 和 create 不接受位置参数"))
	}
	mgr, err := profileManager(r.clock)
	if err != nil {
		return r.fail(err)
	}
	if sub == "list" {
		state, err := mgr.List()
		if err != nil {
			return r.fail(err)
		}
		if r.json {
			return r.emit(state, "profile.list")
		}
		for _, p := range state.Profiles {
			status := ""
			if p.ProfileID == state.ActiveProfileID {
				status = "当前"
			} else if p.ArchivedAt != "" {
				status = "已归档"
			}
			fmt.Fprintf(r.stdout, "%s\t%s\t%s\t%s\n", p.ProfileID, p.Name, p.Icon, status)
		}
		return cli.ExitOK
	}
	var p profiles.ProfileRecord
	if sub == "create" {
		p, err = mgr.Create(name, icon)
	} else {
		p, err = mgr.SetActiveWith(fs.Arg(0), checkProfileDB)
	}
	if err != nil {
		// Manager validation errors are plain errors. Preserve I/O and domain
		// errors as storage failures, and return client errors for invalid input.
		msg := err.Error()
		if strings.HasPrefix(msg, "profile name ") || strings.HasPrefix(msg, "unknown profile ") || strings.HasSuffix(msg, " is archived") {
			return r.fail(app.NewError(app.CodeInvalidArgument, false, err.Error()))
		}
		return r.fail(err)
	}
	if r.json {
		return r.emit(p, "profile."+sub, p.ProfileID)
	}
	fmt.Fprintf(r.stdout, "%s\t%s\t%s\n", p.ProfileID, p.Name, p.Icon)
	return cli.ExitOK
}
