package main

import (
	"log"
	"net/http"

	"github.com/agenticx/enterprise/mcp-runner/internal/config"
	"github.com/agenticx/enterprise/mcp-runner/internal/httpapi"
	"github.com/agenticx/enterprise/mcp-runner/internal/instance"
	"github.com/agenticx/enterprise/mcp-runner/internal/runtime"
)

func main() {
	cfg := config.Load()
	var exec runtime.Executor = runtime.NewFakeExecutor()
	if cfg.Executor == "compose" {
		exec = runtime.NewComposeExecutor("")
	}
	mgr := instance.NewManager(exec, cfg.Prefixes, runtime.DefaultLimits())
	srv := httpapi.NewServer(mgr, cfg.Token)
	log.Printf("mcp-runner listening on %s", cfg.Addr)
	if err := http.ListenAndServe(cfg.Addr, srv.Handler()); err != nil {
		log.Fatal(err)
	}
}
