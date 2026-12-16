package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// TestSendRequestJSONContractKeys pins the sendRequest JSON keys for the
// text branch to the exact payload keys the Python adapter posts:
// {text, context_token, recipient} (ED-029).
func TestSendRequestJSONContractKeys(t *testing.T) {
	req := sendRequest{
		Text:         "你好",
		ContextToken: "ctx",
		Recipient:    "grp-1",
	}
	raw, err := json.Marshal(req)
	if err != nil {
		t.Fatalf("marshal sendRequest: %v", err)
	}
	var asMap map[string]any
	if err := json.Unmarshal(raw, &asMap); err != nil {
		t.Fatalf("unmarshal marshaled sendRequest: %v", err)
	}
	if len(asMap) != 3 {
		t.Fatalf("keys = %v, want exactly {text context_token recipient}", asMap)
	}
	if asMap["text"] != "你好" || asMap["context_token"] != "ctx" || asMap["recipient"] != "grp-1" {
		t.Fatalf("values = %v, want text=你好 context_token=ctx recipient=grp-1", asMap)
	}

	var decoded sendRequest
	pythonPayload := `{"text":"你好","context_token":"ctx","recipient":"grp-1"}`
	if err := json.Unmarshal([]byte(pythonPayload), &decoded); err != nil {
		t.Fatalf("unmarshal python-shaped payload: %v", err)
	}
	if decoded.Text != "你好" || decoded.ContextToken != "ctx" || decoded.Recipient != "grp-1" {
		t.Fatalf("decoded = %+v, want Text/ContextToken/Recipient round-trip", decoded)
	}
}

func TestHandleSendMonitorGateBeforeDecode(t *testing.T) {
	stopMonitor()
	if isMonitorRunning() {
		t.Fatal("expected monitor stopped before gate test")
	}
	req := httptest.NewRequest(http.MethodPost, "/send", strings.NewReader("{invalid json"))
	rec := httptest.NewRecorder()
	handleSend(rec, req)
	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("status = %d, want 503", rec.Code)
	}
	var body sendResponse
	if err := json.NewDecoder(rec.Body).Decode(&body); err != nil {
		t.Fatalf("decode body: %v", err)
	}
	if body.OK || body.Error != "monitor not running" {
		t.Fatalf("body = %+v, want ok=false error=monitor not running", body)
	}
}

func TestHandleHealthOK(t *testing.T) {
	req := httptest.NewRequest(http.MethodGet, "/health", nil)
	rec := httptest.NewRecorder()
	handleHealth(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}
	var body map[string]any
	if err := json.NewDecoder(rec.Body).Decode(&body); err != nil {
		t.Fatalf("decode body: %v", err)
	}
	if body["ok"] != true {
		t.Fatalf("body = %v, want ok=true", body)
	}
}
