package a2a

import "encoding/json"

const (
	CodeParseError                 = -32700
	CodeInvalidRequest             = -32600
	CodeMethodNotFound             = -32601
	CodeInvalidParams              = -32602
	CodeInternal                   = -32603
	CodeTaskNotFound               = -32001
	CodeTaskNotCancelable          = -32002
	CodePushNotificationNotSupport = -32003
	CodeUnsupportedOperation       = -32004
	CodeContentTypeNotSupported    = -32005
	CodeVersionNotSupported        = -32009
)

// Request is a JSON-RPC 2.0 envelope.
type Request struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      any             `json:"id"`
	Method  string          `json:"method"`
	Params  json.RawMessage `json:"params"`
}

// ErrorInfo is the A2A ErrorInfo payload.
type ErrorInfo struct {
	Type     string         `json:"@type"`
	Reason   string         `json:"reason"`
	Domain   string         `json:"domain"`
	Metadata map[string]any `json:"metadata,omitempty"`
}

// ErrorObject is a JSON-RPC error.
type ErrorObject struct {
	Code    int         `json:"code"`
	Message string      `json:"message"`
	Data    []ErrorInfo `json:"data,omitempty"`
}

// Response is a JSON-RPC 2.0 response.
type Response struct {
	JSONRPC string       `json:"jsonrpc"`
	ID      any          `json:"id"`
	Result  any          `json:"result,omitempty"`
	Error   *ErrorObject `json:"error,omitempty"`
}

func ErrorResponse(id any, code int, message, reason string) Response {
	return Response{
		JSONRPC: "2.0",
		ID:      id,
		Error: &ErrorObject{
			Code:    code,
			Message: message,
			Data: []ErrorInfo{{
				Type:   "type.googleapis.com/google.rpc.ErrorInfo",
				Reason: reason,
				Domain: "a2a-protocol.org",
			}},
		},
	}
}

func ResultResponse(id any, result any) Response {
	return Response{JSONRPC: "2.0", ID: id, Result: result}
}

func VersionError(id any) Response {
	return ErrorResponse(id, CodeVersionNotSupported, "Version not supported", "VERSION_NOT_SUPPORTED")
}

func TaskNotFound(id any) Response {
	return ErrorResponse(id, CodeTaskNotFound, "Task not found", "TASK_NOT_FOUND")
}
