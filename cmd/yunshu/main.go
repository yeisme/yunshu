package main

import (
	"context"
	"os"

	"yunshu/internal/app"
	"yunshu/internal/cli"
)

func main() {
	if len(os.Args) > 1 && os.Args[1] == "auth" {
		os.Exit(runAuthCommand(context.Background(), os.Args[2:], os.Stdout, os.Stderr))
	}
	code := runYunshu(context.Background(), os.Args[1:], cli.Options{
		Stdout: os.Stdout,
		Stderr: os.Stderr,
		AppConfig: app.Config{
			DefaultCurrency:   "CNY",
			DefaultEntrypoint: "cli",
			DefaultActorType:  "user",
			DefaultActorID:    "cli-user",
		},
	})
	os.Exit(code)
}
