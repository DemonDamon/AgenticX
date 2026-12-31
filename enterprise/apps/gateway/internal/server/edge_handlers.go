package server

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/agenticx/enterprise/gateway/internal/edge"
	"github.com/go-chi/chi/v5"
)

func (s *Server) ensureEdgeManager() *edge.Manager {
	if s.edgeManager == nil {
		s.edgeManager = edge.NewManager(s.database)
	}
	return s.edgeManager
}

func (s *Server) registerEdgeRoutes(r chi.Router) {
	r.Get("/edge/v1/connect", s.handleEdgeConnect)
	r.Post("/edge/v1/register", s.handleEdgeRegister)
	r.Post("/edge/v1/result", s.handleEdgeResult)
	r.Post("/edge/v1/disconnect", s.handleEdgeDisconnect)
	r.Post("/edge/v1/heartbeat", s.handleEdgeHeartbeat)
}

func (s *Server) edgeModeOrHide(w http.ResponseWriter) bool {
	if edge.ModeFromEnv() == edge.ModeOff {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "not_found"})
		return false
	}
	return true
}

func (s *Server) requireEdgePAT(w http.ResponseWriter, r *http.Request) (requestIdentity, bool) {
	identity, err := s.identityFromRequest(r)
	if err != nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return requestIdentity{}, false
	}
	if !identity.AuthViaPAT || !hasScope(identity.Scopes, "desktop:managed") {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "desktop:managed required"})
		return requestIdentity{}, false
	}
	return identity, true
}

func (s *Server) handleEdgeConnect(w http.ResponseWriter, r *http.Request) {
	if !s.edgeModeOrHide(w) {
		return
	}
	identity, ok := s.requireEdgePAT(w, r)
	if !ok {
		return
	}
	deviceID := strings.TrimSpace(r.URL.Query().Get("device_id"))
	if !edge.ValidDeviceID(deviceID) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "edge:invalid_device"})
		return
	}
	mgr := s.ensureEdgeManager()
	sess, err := mgr.Open(edge.NodeInfo{
		TenantID:    identity.TenantID,
		UserID:      identity.UserID,
		DeptID:      identity.DepartmentID,
		DeviceID:    deviceID,
		DisplayName: deviceID,
	})
	if err != nil {
		status := http.StatusBadRequest
		if strings.Contains(err.Error(), "device_owned") {
			status = http.StatusConflict
		}
		writeJSON(w, status, map[string]string{"error": err.Error()})
		return
	}
	flusher, ok := w.(http.Flusher)
	if !ok {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "sse unsupported"})
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	w.WriteHeader(http.StatusOK)
	hello, _ := json.Marshal(edge.Event{Type: "hello", SessionNonce: sess.Nonce, HeartbeatS: 15})
	fmt.Fprintf(w, "data: %s\n\n", hello)
	flusher.Flush()

	ticker := time.NewTicker(15 * time.Second)
	defer ticker.Stop()
	defer mgr.Close(deviceID, sess.Nonce, "offline")
	for {
		select {
		case <-r.Context().Done():
			return
		case ev, open := <-sess.Events:
			if !open {
				return
			}
			raw, _ := json.Marshal(ev)
			fmt.Fprintf(w, "data: %s\n\n", raw)
			flusher.Flush()
		case <-ticker.C:
			fmt.Fprintf(w, ": ping\n\n")
			flusher.Flush()
			_ = mgr.Heartbeat(identity.TenantID, identity.UserID, deviceID, sess.Nonce)
		}
	}
}

func (s *Server) handleEdgeRegister(w http.ResponseWriter, r *http.Request) {
	if !s.edgeModeOrHide(w) {
		return
	}
	identity, ok := s.requireEdgePAT(w, r)
	if !ok {
		return
	}
	raw, err := io.ReadAll(io.LimitReader(r.Body, 1<<20))
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid_json"})
		return
	}
	if edge.ContainsForbiddenField(raw) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "edge:forbidden_field"})
		return
	}
	var body struct {
		DeviceID     string           `json:"device_id"`
		SessionNonce string           `json:"session_nonce"`
		DisplayName  string           `json:"display_name"`
		Shares       []edge.ShareSpec `json:"shares"`
	}
	if err := json.Unmarshal(raw, &body); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid_json"})
		return
	}
	for _, share := range body.Shares {
		if strings.EqualFold(strings.TrimSpace(share.Kind), "agent") {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "edge:agent_unsupported"})
			return
		}
	}
	hosted, err := s.ensureEdgeManager().Register(edge.RegisterInput{
		TenantID:     identity.TenantID,
		UserID:       identity.UserID,
		DeptID:       identity.DepartmentID,
		DeviceID:     body.DeviceID,
		SessionNonce: body.SessionNonce,
		DisplayName:  body.DisplayName,
		Shares:       body.Shares,
	})
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"hosted_names": hosted})
}

func (s *Server) handleEdgeResult(w http.ResponseWriter, r *http.Request) {
	if !s.edgeModeOrHide(w) {
		return
	}
	identity, ok := s.requireEdgePAT(w, r)
	if !ok {
		return
	}
	var body struct {
		DeviceID     string `json:"device_id"`
		SessionNonce string `json:"session_nonce"`
		RequestID    string `json:"request_id"`
		OK           bool   `json:"ok"`
		Content      string `json:"content"`
		IsError      bool   `json:"is_error"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&body); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid_json"})
		return
	}
	err := s.ensureEdgeManager().SubmitResult(edge.ResultInput{
		TenantID:     identity.TenantID,
		UserID:       identity.UserID,
		DeviceID:     body.DeviceID,
		SessionNonce: body.SessionNonce,
		RequestID:    body.RequestID,
		OK:           body.OK,
		Content:      body.Content,
		IsError:      body.IsError,
	})
	if err != nil {
		status := http.StatusBadRequest
		switch err.Error() {
		case "edge:nonce_mismatch":
			status = http.StatusUnauthorized
		case "edge:unknown_request":
			status = http.StatusNotFound
		case "edge:duplicate_result":
			status = http.StatusConflict
		case "edge:device_mismatch":
			status = http.StatusForbidden
		}
		writeJSON(w, status, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"accepted": true})
}

func (s *Server) handleEdgeDisconnect(w http.ResponseWriter, r *http.Request) {
	if !s.edgeModeOrHide(w) {
		return
	}
	identity, ok := s.requireEdgePAT(w, r)
	if !ok {
		return
	}
	var body struct {
		DeviceID     string `json:"device_id"`
		SessionNonce string `json:"session_nonce"`
	}
	_ = json.NewDecoder(io.LimitReader(r.Body, 1<<16)).Decode(&body)
	if err := s.ensureEdgeManager().Disconnect(identity.TenantID, identity.UserID, body.DeviceID, body.SessionNonce); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"disconnected": true})
}

func (s *Server) handleEdgeHeartbeat(w http.ResponseWriter, r *http.Request) {
	if !s.edgeModeOrHide(w) {
		return
	}
	identity, ok := s.requireEdgePAT(w, r)
	if !ok {
		return
	}
	var body struct {
		DeviceID     string `json:"device_id"`
		SessionNonce string `json:"session_nonce"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<16)).Decode(&body); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid_json"})
		return
	}
	if err := s.ensureEdgeManager().Heartbeat(identity.TenantID, identity.UserID, body.DeviceID, body.SessionNonce); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}
