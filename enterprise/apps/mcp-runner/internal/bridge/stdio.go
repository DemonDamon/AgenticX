package bridge

import (
	"bufio"
	"encoding/json"
	"fmt"
	"io"
)

// Session 在同一条 stdio 上连续转发多条 JSON-RPC，复用读缓冲。
type Session struct {
	rw io.ReadWriter
	rd *bufio.Reader
}

func NewSession(rw io.ReadWriter) *Session {
	return &Session{rw: rw, rd: bufio.NewReader(rw)}
}

// RoundTrip 把一条 JSON-RPC 请求写入 stdio，并读取一行 JSON-RPC 响应。
func RoundTrip(rw io.ReadWriter, payload []byte) ([]byte, error) {
	return NewSession(rw).RoundTrip(payload)
}

func (s *Session) RoundTrip(payload []byte) ([]byte, error) {
	if _, err := s.rw.Write(append(append([]byte{}, payload...), '\n')); err != nil {
		return nil, err
	}
	var probe struct {
		Method string `json:"method"`
		ID     any    `json:"id"`
	}
	_ = json.Unmarshal(payload, &probe)
	if probe.Method == "notifications/initialized" || probe.ID == nil {
		return []byte(`{"jsonrpc":"2.0","result":{}}`), nil
	}
	line, err := s.rd.ReadBytes('\n')
	if err != nil && err != io.EOF {
		return nil, err
	}
	if len(line) == 0 {
		return nil, fmt.Errorf("mcp-runner:empty_stdio")
	}
	return line, nil
}
