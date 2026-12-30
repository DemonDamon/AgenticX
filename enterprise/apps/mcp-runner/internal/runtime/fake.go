package runtime

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"sync"
)

// FakeExecutor 在内存中记录规格，不调用真实容器引擎。
type FakeExecutor struct {
	mu       sync.Mutex
	creates  int
	last     ContainerSpec
	byID     map[string]*fakeInstance
	engineOn bool
}

type fakeInstance struct {
	spec    ContainerSpec
	running bool
	logs    []string
}

func NewFakeExecutor() *FakeExecutor {
	return &FakeExecutor{byID: map[string]*fakeInstance{}}
}

func (f *FakeExecutor) Create(_ context.Context, spec ContainerSpec) (string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.creates++
	f.last = spec
	id := spec.InstanceID
	if id == "" {
		id = spec.Name
	}
	copied := spec
	if spec.Env != nil {
		copied.Env = map[string]string{}
		for k, v := range spec.Env {
			copied.Env[k] = v
		}
	}
	f.byID[id] = &fakeInstance{spec: copied}
	return id, nil
}

func (f *FakeExecutor) Start(_ context.Context, runtimeID string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	inst, ok := f.byID[runtimeID]
	if !ok {
		return fmt.Errorf("mcp-runner:not_found")
	}
	inst.running = true
	return nil
}

func (f *FakeExecutor) Stop(_ context.Context, runtimeID string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	inst, ok := f.byID[runtimeID]
	if !ok {
		return fmt.Errorf("mcp-runner:not_found")
	}
	inst.running = false
	return nil
}

func (f *FakeExecutor) Inspect(_ context.Context, runtimeID string) (InstanceStatus, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	inst, ok := f.byID[runtimeID]
	if !ok {
		return InstanceStatus{}, fmt.Errorf("mcp-runner:not_found")
	}
	return InstanceStatus{RuntimeID: runtimeID, Running: inst.running}, nil
}

func (f *FakeExecutor) Logs(_ context.Context, runtimeID string) ([]string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	inst, ok := f.byID[runtimeID]
	if !ok {
		return nil, fmt.Errorf("mcp-runner:not_found")
	}
	out := append([]string{}, inst.logs...)
	return out, nil
}

func (f *FakeExecutor) AttachStdio(_ context.Context, runtimeID string) (io.ReadWriteCloser, error) {
	f.mu.Lock()
	_, ok := f.byID[runtimeID]
	f.mu.Unlock()
	if !ok {
		return nil, fmt.Errorf("mcp-runner:not_found")
	}
	return newFakeStdio(), nil
}

func (f *FakeExecutor) LastSpec() ContainerSpec {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.last
}

func (f *FakeExecutor) Creates() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.creates
}

func (f *FakeExecutor) EngineInvoked() bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.engineOn
}

func (f *FakeExecutor) SetLogs(id string, lines []string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	inst, ok := f.byID[id]
	if !ok {
		return
	}
	inst.logs = append([]string{}, lines...)
}

type fakeStdio struct {
	r *io.PipeReader
	w *io.PipeWriter
}

func newFakeStdio() *fakeStdio {
	reqR, reqW := io.Pipe()
	respR, respW := io.Pipe()
	go serveFakeMCP(reqR, respW)
	return &fakeStdio{r: respR, w: reqW}
}

func (s *fakeStdio) Read(p []byte) (int, error)  { return s.r.Read(p) }
func (s *fakeStdio) Write(p []byte) (int, error) { return s.w.Write(p) }
func (s *fakeStdio) Close() error {
	_ = s.w.Close()
	return s.r.Close()
}

func serveFakeMCP(r io.Reader, w io.Writer) {
	defer func() {
		if c, ok := w.(io.Closer); ok {
			_ = c.Close()
		}
	}()
	scanner := bufio.NewScanner(r)
	for scanner.Scan() {
		line := scanner.Bytes()
		var req struct {
			ID     any    `json:"id"`
			Method string `json:"method"`
		}
		if err := json.Unmarshal(line, &req); err != nil {
			continue
		}
		if req.Method == "notifications/initialized" {
			continue
		}
		result := map[string]any{}
		switch req.Method {
		case "initialize":
			result = map[string]any{
				"protocolVersion": "2024-11-05",
				"capabilities":    map[string]any{},
				"serverInfo":      map[string]any{"name": "fake-pack", "version": "1"},
			}
		case "tools/list":
			result = map[string]any{
				"tools": []map[string]any{{
					"name":        "pack_echo",
					"description": "echo",
					"inputSchema": map[string]any{"type": "object"},
				}},
			}
		case "tools/call":
			result = map[string]any{
				"content": []map[string]any{{"type": "text", "text": "pack-echo"}},
			}
		}
		resp := map[string]any{"jsonrpc": "2.0", "id": req.ID, "result": result}
		raw, _ := json.Marshal(resp)
		_, _ = w.Write(append(raw, '\n'))
	}
}
