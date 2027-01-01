package bridge

import (
	"bufio"
	"encoding/json"
	"io"
	"testing"
)

func TestSessionRoundTripSequential(t *testing.T) {
	reqR, reqW := io.Pipe()
	respR, respW := io.Pipe()
	defer reqW.Close()
	defer respR.Close()
	go func() {
		defer respW.Close()
		scanner := bufio.NewScanner(reqR)
		for scanner.Scan() {
			var req struct {
				ID     any    `json:"id"`
				Method string `json:"method"`
			}
			if err := json.Unmarshal(scanner.Bytes(), &req); err != nil {
				continue
			}
			if req.ID == nil {
				continue
			}
			raw, _ := json.Marshal(map[string]any{
				"jsonrpc": "2.0",
				"id":      req.ID,
				"result":  map[string]any{"method": req.Method},
			})
			_, _ = respW.Write(append(raw, '\n'))
		}
	}()
	rw := struct {
		io.Reader
		io.Writer
	}{Reader: respR, Writer: reqW}
	session := NewSession(rw)
	first, err := session.RoundTrip([]byte(`{"jsonrpc":"2.0","id":1,"method":"initialize"}`))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := session.RoundTrip([]byte(`{"jsonrpc":"2.0","method":"notifications/initialized"}`)); err != nil {
		t.Fatal(err)
	}
	second, err := session.RoundTrip([]byte(`{"jsonrpc":"2.0","id":2,"method":"tools/list"}`))
	if err != nil {
		t.Fatal(err)
	}
	if string(first) == "" || string(second) == "" {
		t.Fatalf("empty responses first=%s second=%s", first, second)
	}
	var env struct {
		Result map[string]any `json:"result"`
	}
	if err := json.Unmarshal(second, &env); err != nil {
		t.Fatal(err)
	}
	if env.Result["method"] != "tools/list" {
		t.Fatalf("second=%s", second)
	}
}
