package httpapi

import (
	"encoding/json"
	"io"
	"net/http"
	"strings"

	"github.com/agenticx/enterprise/mcp-runner/internal/instance"
	"github.com/agenticx/enterprise/mcp-runner/internal/runtime"
)

// Server 提供运行器控制面与转发口。
type Server struct {
	mgr   *instance.Manager
	token string
}

func NewServer(mgr *instance.Manager, token string) *Server {
	return &Server{mgr: mgr, token: token}
}

func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/healthz", s.handleHealthz)
	mux.HandleFunc("/v1/instances", s.handleInstances)
	mux.HandleFunc("/v1/instances/", s.handleInstance)
	return mux
}

func (s *Server) handleHealthz(w http.ResponseWriter, _ *http.Request) {
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte("ok"))
}

func (s *Server) authorized(r *http.Request) bool {
	got := strings.TrimSpace(strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer "))
	return s.token != "" && got == s.token
}

func (s *Server) handleInstances(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path != "/v1/instances" {
		http.NotFound(w, r)
		return
	}
	if !s.authorized(r) {
		writeErr(w, http.StatusUnauthorized, "mcp-runner:unauthorized")
		return
	}
	if r.Method != http.MethodPost {
		writeErr(w, http.StatusMethodNotAllowed, "mcp-runner:method")
		return
	}
	var req runtime.DeployRequest
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "mcp-runner:invalid_json")
		return
	}
	view, err := s.mgr.Deploy(r.Context(), req)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, view)
}

func (s *Server) handleInstance(w http.ResponseWriter, r *http.Request) {
	if !s.authorized(r) {
		writeErr(w, http.StatusUnauthorized, "mcp-runner:unauthorized")
		return
	}
	path := strings.TrimPrefix(r.URL.Path, "/v1/instances/")
	parts := strings.Split(strings.Trim(path, "/"), "/")
	if len(parts) == 0 || parts[0] == "" {
		http.NotFound(w, r)
		return
	}
	id := parts[0]
	action := ""
	if len(parts) > 1 {
		action = parts[1]
	}
	switch {
	case action == "" && r.Method == http.MethodGet:
		view, err := s.mgr.Get(id)
		if err != nil {
			writeErr(w, http.StatusNotFound, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, view)
	case action == "start" && r.Method == http.MethodPost:
		view, err := s.mgr.Start(r.Context(), id)
		if err != nil {
			writeErr(w, statusOf(err), err.Error())
			return
		}
		writeJSON(w, http.StatusOK, view)
	case action == "stop" && r.Method == http.MethodPost:
		view, err := s.mgr.Stop(r.Context(), id)
		if err != nil {
			writeErr(w, statusOf(err), err.Error())
			return
		}
		writeJSON(w, http.StatusOK, view)
	case action == "health" && r.Method == http.MethodGet:
		body, err := s.mgr.Health(r.Context(), id)
		if err != nil {
			writeErr(w, http.StatusNotFound, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, body)
	case action == "logs" && r.Method == http.MethodGet:
		lines, err := s.mgr.Logs(r.Context(), id)
		if err != nil {
			writeErr(w, http.StatusNotFound, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"lines": lines})
	case action == "mcp" && r.Method == http.MethodPost:
		raw, err := io.ReadAll(io.LimitReader(r.Body, 4<<20))
		if err != nil {
			writeErr(w, http.StatusBadRequest, "mcp-runner:invalid_json")
			return
		}
		out, err := s.mgr.MCP(r.Context(), id, raw)
		if err != nil {
			if strings.Contains(err.Error(), "not_running") {
				writeErr(w, http.StatusConflict, err.Error())
				return
			}
			writeErr(w, statusOf(err), err.Error())
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(out)
	default:
		http.NotFound(w, r)
	}
}

func statusOf(err error) int {
	if err != nil && strings.Contains(err.Error(), "not_found") {
		return http.StatusNotFound
	}
	return http.StatusBadRequest
}

func writeErr(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}
