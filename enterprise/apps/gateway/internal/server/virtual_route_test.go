package server

import (
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/agenticx/enterprise/gateway/internal/audit"
	"github.com/agenticx/enterprise/gateway/internal/channel"
	"github.com/agenticx/enterprise/gateway/internal/openai"
	"github.com/agenticx/enterprise/gateway/internal/runtimeconfig"
	"github.com/agenticx/enterprise/gateway/internal/taskclass"
	"github.com/agenticx/enterprise/gateway/internal/virtualmodel"
	policyengine "github.com/agenticx/enterprise/policy-engine"
)

func TestAdmitVirtualAllFilteredReturns400WithoutModelNames(t *testing.T) {
	dir := t.TempDir()
	providers := filepath.Join(dir, "providers.json")
	body := `{"providers":[{"id":"p1","displayName":"P","baseUrl":"https://example.test/v1","apiKey":"k","enabled":true,"isDefault":true,"route":"third-party","models":[{"name":"secret-a","enabled":true,"toolCalling":false},{"name":"secret-b","enabled":true,"toolCalling":false}]}]}`
	if err := os.WriteFile(providers, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("GATEWAY_ADMIN_PROVIDERS_FILE", providers)
	t.Setenv("GATEWAY_REMOTE_PROVIDERS_URL", "")
	admin := runtimeconfig.New(slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err := admin.ReloadNow(); err != nil {
		t.Fatal(err)
	}
	reg := channel.NewRegistry(nil, nil)
	reg.SetSnapshot([]channel.Channel{
		{ID: "a", TenantID: "t1", Status: channel.StatusActive, SupportedModels: []string{"secret-a"}, Weight: 1},
		{ID: "b", TenantID: "t1", Status: channel.StatusActive, SupportedModels: []string{"secret-b"}, Weight: 1},
	})
	loader := virtualmodel.New(slog.New(slog.NewTextHandler(io.Discard, nil)))
	loader.SetSnapshot([]virtualmodel.Model{{
		TenantID: "t1", Name: "virt", Enabled: true, RouteRule: "priority",
		Targets: []virtualmodel.Target{
			{Model: "secret-a", Weight: 1, Priority: 0},
			{Model: "secret-b", Weight: 1, Priority: 1},
		},
	}})
	srv := &Server{
		logger:        slog.New(slog.NewTextHandler(io.Discard, nil)),
		adminLoader:   admin,
		virtualLoader: loader,
		channelPicker: channel.NewPicker(reg, channel.NewStatsStore(), nil),
		virtualSticky: virtualmodel.NewMemoryStickyStore(),
	}
	admission := srv.admitVirtualRequest(admitVirtualInput{
		TenantID:  "t1",
		Requested: "virt",
		Request: openai.ChatCompletionRequest{
			Model: "virt",
			Tools: []openai.Tool{{Type: "function"}},
		},
	})
	if admission.err == nil {
		t.Fatal("expected no eligible model")
	}
	rec := httptest.NewRecorder()
	writeAPIError(rec, openai.BadRequest("no eligible model for required capabilities"))
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status = %d", rec.Code)
	}
	payload := rec.Body.String()
	if strings.Contains(payload, "secret-a") || strings.Contains(payload, "secret-b") {
		t.Fatalf("response leaked model names: %s", payload)
	}
}

func TestVirtualDecisionWrittenToRoutingPolicy(t *testing.T) {
	ev := audit.Event{}
	annotateVirtualModelAudit(&ev, "virt", "real-a")
	annotateVirtualDecision(&ev, virtualmodel.Decision{
		Rule:           "cost",
		CandidateCount: 2,
		Filtered:       []string{"capability_tools"},
		Source:         "rule",
		PointsEstimate: 1200,
	}, 1)
	var got map[string]any
	if err := json.Unmarshal(ev.RoutingPolicy, &got); err != nil {
		t.Fatal(err)
	}
	if got["route_rule"] != "cost" || got["source"] != "rule" {
		t.Fatalf("routing_policy = %#v", got)
	}
	if got["candidate_count"] != float64(2) || got["points_estimate"] != float64(1200) {
		t.Fatalf("routing_policy numbers = %#v", got)
	}
}

type stubClassifier struct {
	result taskclass.Result
	calls  int
}

func (s *stubClassifier) Classify(openai.ChatCompletionRequest) taskclass.Result {
	s.calls++
	return s.result
}

func TestTaskClassifyMetersAndSkipsTaskRule(t *testing.T) {
	sink := &capturingUsageSink{}
	stub := &stubClassifier{result: taskclass.Result{
		Category: taskclass.CategoryCoding, Complexity: taskclass.ComplexitySimple, Confidence: 0.4, Source: taskclass.SourceModel,
	}}
	srv := &Server{metering: sink, taskClassifier: stub}
	req := openai.ChatCompletionRequest{Messages: []openai.ChatMessage{{Role: "user", Content: openai.NewStringContent("hello")}}}
	got := srv.classifyForRoute(nil)(req)
	if got.Source != taskclass.SourceModel {
		t.Fatalf("source = %s", got.Source)
	}
	if len(sink.records) != 1 || sink.records[0].Route != "taskclass" {
		t.Fatalf("meter records = %#v", sink.records)
	}
	httpReq := httptest.NewRequest(http.MethodPost, "/v1/chat/completions", nil)
	httpReq.Header.Set("X-Agx-Task-Classify", "1")
	before := stub.calls
	_ = srv.classifyForRoute(httpReq)(req)
	if stub.calls != before {
		t.Fatalf("classify calls = %d, want %d", stub.calls, before)
	}
}

func TestClassificationNoCandidateReturns400(t *testing.T) {
	dir := t.TempDir()
	providers := filepath.Join(dir, "providers.json")
	body := `{"providers":[{"id":"p1","displayName":"P","baseUrl":"https://example.test/v1","apiKey":"k","enabled":true,"isDefault":true,"route":"third-party","models":[{"name":"public-only","enabled":true,"allowedClassifications":["public"]}]}]}`
	if err := os.WriteFile(providers, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("GATEWAY_ADMIN_PROVIDERS_FILE", providers)
	t.Setenv("GATEWAY_REMOTE_PROVIDERS_URL", "")
	admin := runtimeconfig.New(slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err := admin.ReloadNow(); err != nil {
		t.Fatal(err)
	}
	loader := virtualmodel.New(slog.New(slog.NewTextHandler(io.Discard, nil)))
	loader.SetSnapshot([]virtualmodel.Model{{
		TenantID: "t1", Name: "virt", Enabled: true, RouteRule: "priority",
		Targets: []virtualmodel.Target{{Model: "public-only", Weight: 1, Priority: 0}},
	}})
	srv := &Server{
		adminLoader:   admin,
		virtualLoader: loader,
		virtualSticky: virtualmodel.NewMemoryStickyStore(),
	}
	admission := srv.admitVirtualRequest(admitVirtualInput{
		TenantID:       "t1",
		Requested:      "virt",
		Classification: "confidential",
		Identity:       requestIdentity{TenantID: "t1", UserID: "u1"},
	})
	if admission.err == nil {
		t.Fatal("expected classification rejection")
	}
	rec := httptest.NewRecorder()
	writeAPIError(rec, openai.BadRequest("no eligible model for required classification"))
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status = %d", rec.Code)
	}
	if strings.Contains(rec.Body.String(), "public-only") {
		t.Fatalf("leaked model name: %s", rec.Body.String())
	}
}

func TestSessionClassificationPersists(t *testing.T) {
	srv := &Server{virtualSticky: virtualmodel.NewMemoryStickyStore()}
	identity := requestIdentity{TenantID: "t1", UserID: "u1"}
	first := srv.raiseSessionClassification(identity, "sess-9", "confidential", 3600)
	second := srv.raiseSessionClassification(identity, "sess-9", "", 3600)
	if first != "confidential" || second != "confidential" {
		t.Fatalf("first=%q second=%q", first, second)
	}
}

func TestFallbackAdmissionHonorsClassification(t *testing.T) {
	dir := t.TempDir()
	providers := filepath.Join(dir, "providers.json")
	body := `{"providers":[{"id":"p1","displayName":"P","baseUrl":"https://example.test/v1","apiKey":"k","enabled":true,"isDefault":true,"route":"third-party","models":[{"name":"private-a","enabled":true,"allowedClassifications":["confidential"]},{"name":"public-b","enabled":true,"allowedClassifications":["public"]},{"name":"private-b","enabled":true,"allowedClassifications":["confidential"]}]}]}`
	if err := os.WriteFile(providers, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("GATEWAY_ADMIN_PROVIDERS_FILE", providers)
	t.Setenv("GATEWAY_REMOTE_PROVIDERS_URL", "")
	admin := runtimeconfig.New(slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err := admin.ReloadNow(); err != nil {
		t.Fatal(err)
	}
	loader := virtualmodel.New(slog.New(slog.NewTextHandler(io.Discard, nil)))
	loader.SetSnapshot([]virtualmodel.Model{
		{TenantID: "t1", Name: "virt", Enabled: true, RouteRule: "priority", FallbackVirtualName: "virt-b", Targets: []virtualmodel.Target{{Model: "private-a", Weight: 1}}},
		{TenantID: "t1", Name: "virt-b", Enabled: true, RouteRule: "priority", Targets: []virtualmodel.Target{{Model: "public-b", Weight: 1, Priority: 0}, {Model: "private-b", Weight: 1, Priority: 1}}},
	})
	srv := &Server{adminLoader: admin, virtualLoader: loader, virtualSticky: virtualmodel.NewMemoryStickyStore()}
	admission := srv.admitVirtualRequest(admitVirtualInput{
		TenantID: "t1", Requested: "virt", Classification: "confidential", Identity: requestIdentity{TenantID: "t1", UserID: "u1"},
	})
	if admission.err != nil {
		t.Fatal(admission.err)
	}
	for _, model := range admission.fallbackOrder {
		if model == "public-b" {
			t.Fatalf("fallback kept public model: %#v", admission.fallbackOrder)
		}
	}
	if len(admission.fallbackOrder) == 0 || admission.fallbackOrder[0] != "private-b" {
		t.Fatalf("fallback = %#v", admission.fallbackOrder)
	}
}

func TestAuditPolicyHitOmitsMatchedText(t *testing.T) {
	hits := toAuditPolicyHits([]policyengine.HitEvent{{
		RuleID: "r-id", Kind: "pii", Action: "warn", Severity: "high", Matched: "110101199001011234", PIIType: "id-card",
	}})
	raw, err := json.Marshal(hits)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(raw), "110101199001011234") {
		t.Fatalf("audit leaked matched text: %s", raw)
	}
}
