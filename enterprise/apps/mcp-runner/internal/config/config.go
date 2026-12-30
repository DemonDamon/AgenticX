package config

import (
	"os"
	"strings"
)

type Config struct {
	Addr     string
	Token    string
	Prefixes []string
	Executor string
}

func Load() Config {
	addr := strings.TrimSpace(os.Getenv("MCP_RUNNER_ADDR"))
	if addr == "" {
		addr = ":8093"
	}
	raw := strings.TrimSpace(os.Getenv("MCP_RUNNER_ALLOWED_IMAGE_PREFIXES"))
	var prefixes []string
	for _, part := range strings.Split(raw, ",") {
		part = strings.TrimSpace(part)
		if part != "" {
			prefixes = append(prefixes, part)
		}
	}
	exec := strings.TrimSpace(os.Getenv("MCP_RUNNER_EXECUTOR"))
	if exec == "" {
		exec = "fake"
	}
	return Config{
		Addr:     addr,
		Token:    strings.TrimSpace(os.Getenv("MCP_RUNNER_INTERNAL_TOKEN")),
		Prefixes: prefixes,
		Executor: exec,
	}
}
