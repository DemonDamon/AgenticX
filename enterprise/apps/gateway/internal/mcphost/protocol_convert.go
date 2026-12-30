package mcphost

import (
	"bytes"
	"encoding/json"
	"fmt"
)

// rejectUnconvertibleResult fails closed when an upstream result needs another
// client round-trip. Dropping inputRequests would hide required fields.
func rejectUnconvertibleResult(raw json.RawMessage) error {
	if len(bytes.TrimSpace(raw)) == 0 || string(bytes.TrimSpace(raw)) == "null" {
		return nil
	}
	var probe struct {
		ResultType    string          `json:"resultType"`
		InputRequests json.RawMessage `json:"inputRequests"`
	}
	if err := json.Unmarshal(raw, &probe); err != nil {
		return nil
	}
	if probe.ResultType == "input_required" {
		return fmt.Errorf("mcp:unconvertible_input_required")
	}
	trimmed := bytes.TrimSpace(probe.InputRequests)
	if len(trimmed) > 0 && string(trimmed) != "null" && string(trimmed) != "{}" && string(trimmed) != "[]" {
		return fmt.Errorf("mcp:unconvertible_input_required")
	}
	return nil
}
