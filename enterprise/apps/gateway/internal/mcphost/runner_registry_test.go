package mcphost

import (
	"context"
	"strings"
	"testing"
)

func TestUnregisteredRunnerNameNotFound(t *testing.T) {
	reg := NewRegistry(nil, nil)
	_, err := reg.GetByName(context.Background(), "tenant-a", "hosted-echo")
	if err == nil || !strings.Contains(err.Error(), "mcp:server_not_found") {
		t.Fatalf("unregistered name should be missing, err=%v", err)
	}
	listed, err := reg.ListActive(context.Background(), "tenant-a")
	if err != nil {
		t.Fatal(err)
	}
	for _, rec := range listed {
		if rec.Name == "hosted-echo" {
			t.Fatal("unregistered runner instance must not appear in ListActive")
		}
	}
}
