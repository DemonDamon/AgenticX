package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/agenticx/enterprise/gateway/internal/mcphost"
)

func TestInternalDirectorySearchUsesSharedFilter(t *testing.T) {
	dir := mcphost.NewDirectoryWithStore(mcphost.ExportFakeStore(
		[]mcphost.ExportAgent{{ID: "visible-1", DisplayName: "合同审阅", Status: "active", Lifecycle: "published", AssignmentKeys: []string{"all"}}},
		nil, nil,
	), nil)
	s := &Server{directory: dir}
	t.Setenv("GATEWAY_INTERNAL_TOKEN", "test-internal-token")
	req := httptest.NewRequest(http.MethodGet, "/internal/directory/search?tenant_id=t1&user_id=u1&kind=agents&q=合同", nil)
	req.Header.Set("Authorization", "Bearer test-internal-token")
	rec := httptest.NewRecorder()
	s.handleInternalDirectorySearch(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d body=%s", rec.Code, rec.Body.String())
	}
	var body struct {
		Data struct {
			Items []struct {
				ID string `json:"id"`
			} `json:"items"`
		} `json:"data"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if len(body.Data.Items) != 1 || body.Data.Items[0].ID != "visible-1" {
		t.Fatalf("items = %#v", body.Data.Items)
	}
}

func TestInternalDirectoryRequiresToken(t *testing.T) {
	s := &Server{directory: mcphost.NewDirectoryWithStore(mcphost.ExportFakeStore(nil, nil, nil), nil)}
	t.Setenv("GATEWAY_INTERNAL_TOKEN", "test-internal-token")
	req := httptest.NewRequest(http.MethodGet, "/internal/directory/search?tenant_id=t1&user_id=u1&kind=agents", nil)
	rec := httptest.NewRecorder()
	s.handleInternalDirectorySearch(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("status = %d", rec.Code)
	}
}

func TestInternalDirectoryDetailHidesInvisible(t *testing.T) {
	dir := mcphost.NewDirectoryWithStore(mcphost.ExportFakeStore(
		[]mcphost.ExportAgent{{ID: "hidden-1", DisplayName: "内部薪酬", Status: "active", Lifecycle: "published", AssignmentKeys: []string{"dept:secret"}}},
		nil, nil,
	), nil)
	s := &Server{directory: dir}
	t.Setenv("GATEWAY_INTERNAL_TOKEN", "test-internal-token")
	req := httptest.NewRequest(http.MethodGet, "/internal/directory/detail?tenant_id=t1&user_id=u1&kind=agent&id=hidden-1", nil)
	req.Header.Set("Authorization", "Bearer test-internal-token")
	rec := httptest.NewRecorder()
	s.handleInternalDirectoryDetail(rec, req)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("status = %d body=%s", rec.Code, rec.Body.String())
	}
	if contains := rec.Body.String(); contains != "" && (stringContains(contains, "薪酬") || stringContains(contains, "内部")) {
		t.Fatalf("leaked body %s", rec.Body.String())
	}
}

func stringContains(s, sub string) bool {
	return len(s) >= len(sub) && (s == sub || len(sub) == 0 || (len(s) > 0 && (func() bool {
		for i := 0; i+len(sub) <= len(s); i++ {
			if s[i:i+len(sub)] == sub {
				return true
			}
		}
		return false
	})()))
}
