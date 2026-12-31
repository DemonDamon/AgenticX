package mcphost

import (
	"encoding/json"
	"io"
	"net/http"
	"strings"
)

// StreamableHTTPTransport implements MCP streamable HTTP (single POST endpoint).
type StreamableHTTPTransport struct{}

func (StreamableHTTPTransport) Name() string { return "streamable-http" }

func writeRPCResponse(w http.ResponseWriter, resp jsonRPCResponse) {
	writeRPCStatus(w, resp, 0)
}

func writeRPCStatus(w http.ResponseWriter, resp jsonRPCResponse, status int) {
	if status == 0 {
		if resp.Error != nil && resp.Error.Code == -32029 {
			status = http.StatusTooManyRequests
		} else {
			status = http.StatusOK
		}
	}
	w.Header().Set("Content-Type", "application/json")
	if status != http.StatusOK {
		w.WriteHeader(status)
	}
	_ = json.NewEncoder(w).Encode(resp)
}

func (t StreamableHTTPTransport) Handle(w http.ResponseWriter, r *http.Request, host *Host, rec *ServerRecord, identity Identity) error {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return nil
	}
	body, err := io.ReadAll(io.LimitReader(r.Body, 4<<20))
	if err != nil {
		http.Error(w, "bad request", http.StatusBadRequest)
		return err
	}
	req, err := parseJSONRPC(body)
	if err != nil {
		writeRPC(w, rpcErr(nil, -32700, "parse error"))
		return nil
	}
	headerVersion := strings.TrimSpace(r.Header.Get("MCP-Protocol-Version"))
	ver, verErr := resolveInboundVersion(req, headerVersion)
	if verErr != nil {
		status := 0
		if verErr.Error != nil && (verErr.Error.Code == -32022 || verErr.Error.Code == -32020) {
			status = http.StatusBadRequest
		}
		writeRPCStatus(w, *verErr, status)
		return nil
	}
	if ver.Modern {
		if hdrErr := validateModernHeaders(req, headerVersion, r.Header.Get("Mcp-Method"), r.Header.Get("Mcp-Name")); hdrErr != nil {
			writeRPCStatus(w, *hdrErr, http.StatusBadRequest)
			return nil
		}
	} else if headerVersion != "" && !isSupportedInboundVersion(headerVersion) {
		writeRPCStatus(w, unsupportedVersionError(req.ID, headerVersion), http.StatusBadRequest)
		return nil
	}
	resp := host.dispatchRPCVersioned(withApprovalHeaders(r), rec, identity, req, headerVersion)
	if req.Method == "notifications/initialized" {
		w.WriteHeader(http.StatusAccepted)
		return nil
	}
	if ver.Modern {
		writeRPCStatus(w, resp, modernHTTPStatus(resp))
		return nil
	}
	writeRPCResponse(w, resp)
	return nil
}

func writeRPC(w http.ResponseWriter, resp jsonRPCResponse) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(resp)
}

// SSETransport implements legacy MCP SSE + POST /messages flow.
type SSETransport struct {
	sessions *sseSessionStore
}

func NewSSETransport() *SSETransport {
	warnIfMCPSessionSecretUnset()
	return &SSETransport{sessions: newSSESessionStore()}
}

func (SSETransport) Name() string { return "sse" }

func (t *SSETransport) Handle(w http.ResponseWriter, r *http.Request, host *Host, rec *ServerRecord, identity Identity) error {
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return nil
	}
	flusher, ok := w.(http.Flusher)
	if !ok {
		http.Error(w, "streaming unsupported", http.StatusInternalServerError)
		return nil
	}
	sessionID := t.sessions.Create(rec.Name, identity)
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-MCP-Session-Id", sessionID)
	base := strings.TrimSuffix(r.URL.Path, "/sse")
	msgURL := base + "/messages?session=" + sessionID
	_, _ = w.Write([]byte("event: endpoint\ndata: " + msgURL + "\n\n"))
	flusher.Flush()
	// Keep connection open briefly; real clients reconnect as needed.
	select {
	case <-r.Context().Done():
		t.sessions.Remove(sessionID)
	}
	return nil
}

func (t *SSETransport) HandleMessages(w http.ResponseWriter, r *http.Request, host *Host, rec *ServerRecord, identity Identity) error {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return nil
	}
	sessionID := strings.TrimSpace(r.URL.Query().Get("session"))
	if sessionID != "" && !t.sessions.Valid(sessionID, rec.Name, identity) {
		http.Error(w, "invalid session", http.StatusBadRequest)
		return nil
	}
	body, err := io.ReadAll(io.LimitReader(r.Body, 4<<20))
	if err != nil {
		http.Error(w, "bad request", http.StatusBadRequest)
		return err
	}
	req, err := parseJSONRPC(body)
	if err != nil {
		writeRPC(w, rpcErr(nil, -32700, "parse error"))
		return nil
	}
	resp := host.dispatchRPC(withApprovalHeaders(r), rec, identity, req)
	if req.Method == "notifications/initialized" {
		w.WriteHeader(http.StatusAccepted)
		return nil
	}
	writeRPCResponse(w, resp)
	return nil
}
