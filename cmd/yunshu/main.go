package main

import (
	"context"
	"os"

	"yunshu/internal/app"
	"yunshu/internal/cli"
)

func main() {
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
