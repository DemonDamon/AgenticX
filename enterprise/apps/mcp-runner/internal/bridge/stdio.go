package bridge

import (
	"bufio"
	"encoding/json"
	"fmt"
	"io"
)

// RoundTrip 把一条 JSON-RPC 请求写入 stdio，并读取一行 JSON-RPC 响应。
func RoundTrip(rw io.ReadWriter, payload []byte) ([]byte, error) {
	if _, err := rw.Write(append(append([]byte{}, payload...), '\n')); err != nil {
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
	reader := bufio.NewReader(rw)
	line, err := reader.ReadBytes('\n')
	if err != nil && err != io.EOF {
		return nil, err
	}
	if len(line) == 0 {
		return nil, fmt.Errorf("mcp-runner:empty_stdio")
	}
	return line, nil
}
