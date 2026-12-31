package server

import (
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/agenticx/enterprise/gateway/internal/audit"
	"github.com/agenticx/enterprise/gateway/internal/mcphost"
)

func evidenceServer(t *testing.T) (*Server, string) {
	t.Helper()
	dir := t.TempDir()
	return &Server{
		logger: slog.New(slog.NewTextHandler(io.Discard, nil)),
		audit:  audit.NewFileWriter(dir),
	}, dir
}

func readEvidenceEvents(t *testing.T, dir string) []audit.Event {
	t.Helper()
	events, err := audit.ReadDirEvents(dir)
	if err != nil {
		t.Fatal(err)
	}
	return events
}

func TestModelAndToolShareTaskID(t *testing.T) {
	srv, dir := evidenceServer(t)
	id := requestIdentity{TenantID: "T1", SessionID: "S1", SessionVerified: true, AuthViaAgentToken: true}
	srv.ensureTaskID(&id)
	if err := srv.writeAuditEvent(srv.attachTask(id, audit.Event{
		ID: "m1", TenantID: "T1", EventTime: "2026-12-31T00:00:00Z", EventType: "chat_call",
		ClientType: "web-portal", Route: "local", Model: "gpt",
	})); err != nil {
		t.Fatal(err)
	}
	host := &mcphost.Host{}
	host.SetAuditWriter(audit.NewFileWriter(dir))
	host.WriteToolAuditForTest(mcphost.Identity{TenantID: "T1", TaskID: id.TaskID, SessionID: "S1"}, "echo", "ping")
	events := readEvidenceEvents(t, dir)
	if len(events) < 2 {
		t.Fatalf("events=%d", len(events))
	}
	if events[0].TaskID == "" || events[0].TaskID != events[1].TaskID {
		t.Fatalf("task ids %q %q", events[0].TaskID, events[1].TaskID)
	}
}

func TestToolParentCallID(t *testing.T) {
	srv, dir := evidenceServer(t)
	id := requestIdentity{TenantID: "T1", SessionID: "S1", SessionVerified: true, AuthViaAgentToken: true}
	srv.ensureTaskID(&id)
	_ = srv.writeAuditEvent(srv.attachTask(id, audit.Event{
		ID: "m1", TenantID: "T1", EventTime: "2026-12-31T00:00:00Z", EventType: "chat_call",
		ClientType: "web-portal", Route: "local",
	}))
	host := &mcphost.Host{}
	host.SetAuditWriter(audit.NewFileWriter(dir))
	host.WriteToolAuditForTest(mcphost.Identity{TenantID: "T1", TaskID: id.TaskID}, "echo", "ping")
	events := readEvidenceEvents(t, dir)
	if events[1].ParentCallID != events[0].CallID {
		t.Fatalf("parent=%q call=%q", events[1].ParentCallID, events[0].CallID)
	}
}

func TestTaskIDIgnoresClientHeader(t *testing.T) {
	srv, _ := evidenceServer(t)
	id := requestIdentity{TenantID: "T1", SessionID: "SPOOF-HEADER"}
	srv.ensureTaskID(&id)
	if id.TaskID == "SPOOF-HEADER" {
		t.Fatal("task id must not copy unverified session header")
	}
	if !strings.HasPrefix(id.TaskID, "task_") {
		t.Fatalf("task id=%q", id.TaskID)
	}
}

func TestTokenExchangeWritesDelegation(t *testing.T) {
	dir := t.TempDir()
	srv := testAgentServer(t, defaultLookup())
	srv.audit = audit.NewFileWriter(dir)
	srv.logger = slog.New(slog.NewTextHandler(io.Discard, nil))
	rec := exchangeRequest(t, srv, map[string]any{"session_id": "S1", "agent_id": "MAIN", "audience": "model"})
	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	events := readEvidenceEvents(t, dir)
	found := false
	for _, ev := range events {
		if ev.EventType == "delegation" && strings.TrimSpace(ev.TaskID) != "" {
			found = true
		}
	}
	if !found {
		raw, _ := json.Marshal(events)
		t.Fatalf("missing delegation event: %s files=%v", raw, listDir(dir))
	}
}

func listDir(dir string) []string {
	entries, _ := os.ReadDir(dir)
	var names []string
	for _, e := range entries {
		names = append(names, filepath.Join(dir, e.Name()))
	}
	return names
}
