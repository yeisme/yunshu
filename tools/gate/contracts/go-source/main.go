// Command go-source checks contracts in Go syntax without loading dependencies.
package main

import (
	"errors"
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
)

type source struct {
	path string
	file *ast.File
	text string
}

type check struct {
	positions *token.FileSet
	sources   []source
	failed    bool
}

func (c *check) report(pos token.Pos, format string, args ...any) {
	c.failed = true
	p := c.positions.PositionFor(pos, false)
	fmt.Printf("%s:%d: %s\n", p.Filename, p.Line, fmt.Sprintf(format, args...))
}

func (c *check) read(module string) error {
	return filepath.WalkDir(module, func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if entry.IsDir() {
			switch entry.Name() {
			case "node_modules", "dist", "build", "vendor", "testdata":
				return filepath.SkipDir
			}
			if strings.HasPrefix(entry.Name(), ".") {
				return filepath.SkipDir
			}
			return nil
		}
		if !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
			return nil
		}
		path = filepath.ToSlash(path)
		data, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		f, err := parser.ParseFile(c.positions, path, data, parser.SkipObjectResolution)
		if err != nil {
			return err
		}
		c.sources = append(c.sources, source{path, f, string(data)})
		return nil
	})
}

func main() {
	if len(os.Args) != 2 || !slices.Contains([]string{"money", "timezone"}, os.Args[1]) {
		fmt.Fprintln(os.Stderr, "usage: go-source money|timezone")
		os.Exit(2)
	}
	c := check{positions: token.NewFileSet()}
	modules := []string{"internal"}
	optional := map[string]bool{"app": true, "server": true}
	if os.Args[1] == "money" {
		modules = []string{"app", "cmd/yunshu", "cmd/yunshu-mcp", "internal", "server", "web"}
	}
	for _, module := range modules {
		if _, err := os.Stat(module); errors.Is(err, os.ErrNotExist) && optional[module] {
			continue
		}
		if err := c.read(module); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
	}
	if os.Args[1] == "money" {
		c.money()
	} else {
		c.timezone()
	}
	if c.failed {
		os.Exit(1)
	}
}
