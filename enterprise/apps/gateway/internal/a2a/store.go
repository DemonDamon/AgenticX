package a2a

import (
	"bufio"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

// TaskBinding ties an A2A task id to tenant, caller, and agent.
type TaskBinding struct {
	TaskID         string `json:"taskId"`
	TenantID       string `json:"tenantId"`
	UserID         string `json:"userId"`
	AgentID        string `json:"agentId"`
	Kind           string `json:"kind"`
	UpstreamTaskID string `json:"upstreamTaskId"`
	UpstreamURL    string `json:"upstreamUrl,omitempty"`
	UpdatedAt      string `json:"updatedAt"`
}

// FileStore persists bindings as JSONL. Tests may point Path at a temp file.
type FileStore struct {
	Path string
	mu   sync.Mutex
	mem  map[string]TaskBinding
}

func NewFileStore(path string) *FileStore {
	s := &FileStore{Path: path, mem: map[string]TaskBinding{}}
	_ = s.load()
	return s
}

func (s *FileStore) Put(b TaskBinding) error {
	if s == nil {
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.mem == nil {
		s.mem = map[string]TaskBinding{}
	}
	b.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
	s.mem[b.TaskID] = b
	return s.persistLocked()
}

func (s *FileStore) Get(taskID string) (TaskBinding, bool) {
	if s == nil {
		return TaskBinding{}, false
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	b, ok := s.mem[taskID]
	return b, ok
}

func (s *FileStore) List(tenantID, userID, agentID string) []TaskBinding {
	if s == nil {
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]TaskBinding, 0)
	for _, b := range s.mem {
		if b.TenantID == tenantID && b.UserID == userID && (agentID == "" || b.AgentID == agentID) {
			out = append(out, b)
		}
	}
	return out
}

func (s *FileStore) load() error {
	if s.Path == "" {
		return nil
	}
	f, err := os.Open(s.Path)
	if err != nil {
		return err
	}
	defer f.Close()
	if s.mem == nil {
		s.mem = map[string]TaskBinding{}
	}
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" {
			continue
		}
		var b TaskBinding
		if json.Unmarshal([]byte(line), &b) == nil && b.TaskID != "" {
			s.mem[b.TaskID] = b
		}
	}
	return sc.Err()
}

func (s *FileStore) persistLocked() error {
	if s.Path == "" {
		return nil
	}
	if err := os.MkdirAll(filepath.Dir(s.Path), 0o700); err != nil {
		return err
	}
	tmp := s.Path + ".tmp"
	f, err := os.OpenFile(tmp, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	enc := json.NewEncoder(f)
	for _, b := range s.mem {
		if err := enc.Encode(b); err != nil {
			_ = f.Close()
			return err
		}
	}
	if err := f.Close(); err != nil {
		return err
	}
	return os.Rename(tmp, s.Path)
}
