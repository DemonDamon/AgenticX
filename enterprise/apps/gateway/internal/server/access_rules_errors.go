package server

import "errors"

var (
	errAccessDenied      = errors.New("mcp:access_denied")
	errAccessUnavailable = errors.New("mcp:access_unavailable")
	errApprovalRequired  = errors.New("mcp:approval_required")
)
