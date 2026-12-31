package a2a

import (
	"bytes"
	"context"
	"io"
	"net/http"
	"strings"
)

// ForwardRequest is one outbound JSON-RPC call.
type ForwardRequest struct {
	URL            string
	Body           []byte
	CallerPAT      string
	InjectedBearer string
	Version        string
	LastEventID    string
	Header         http.Header
}

// ForwardResult is the upstream HTTP response body.
type ForwardResult struct {
	Status      int
	ContentType string
	Body        []byte
	Header      http.Header
}

// ForwardJSONRPC posts JSON-RPC to an upstream. Caller PAT is never copied.
func ForwardJSONRPC(ctx context.Context, client *http.Client, req ForwardRequest) (ForwardResult, error) {
	if client == nil {
		client = http.DefaultClient
	}
	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, req.URL, bytes.NewReader(req.Body))
	if err != nil {
		return ForwardResult{}, err
	}
	httpReq.Header.Set("Content-Type", "application/json")
	if req.Version != "" {
		httpReq.Header.Set("A2A-Version", req.Version)
	}
	if req.LastEventID != "" {
		httpReq.Header.Set("Last-Event-ID", req.LastEventID)
	}
	if strings.TrimSpace(req.InjectedBearer) != "" {
		httpReq.Header.Set("Authorization", "Bearer "+strings.TrimSpace(req.InjectedBearer))
	}
	resp, err := client.Do(httpReq)
	if err != nil {
		return ForwardResult{}, err
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		return ForwardResult{}, err
	}
	return ForwardResult{
		Status:      resp.StatusCode,
		ContentType: resp.Header.Get("Content-Type"),
		Body:        raw,
		Header:      resp.Header.Clone(),
	}, nil
}

// StreamJSONRPC posts JSON-RPC and copies the upstream body with per-chunk flush.
func StreamJSONRPC(ctx context.Context, client *http.Client, req ForwardRequest, w http.ResponseWriter) error {
	if client == nil {
		client = http.DefaultClient
	}
	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, req.URL, bytes.NewReader(req.Body))
	if err != nil {
		return err
	}
	httpReq.Header.Set("Content-Type", "application/json")
	httpReq.Header.Set("Accept", "text/event-stream")
	if req.Version != "" {
		httpReq.Header.Set("A2A-Version", req.Version)
	}
	if req.LastEventID != "" {
		httpReq.Header.Set("Last-Event-ID", req.LastEventID)
	}
	if strings.TrimSpace(req.InjectedBearer) != "" {
		httpReq.Header.Set("Authorization", "Bearer "+strings.TrimSpace(req.InjectedBearer))
	}
	resp, err := client.Do(httpReq)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if ct := resp.Header.Get("Content-Type"); ct != "" {
		w.Header().Set("Content-Type", ct)
	} else {
		w.Header().Set("Content-Type", "text/event-stream")
	}
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("X-Accel-Buffering", "no")
	w.WriteHeader(resp.StatusCode)
	flusher, _ := w.(http.Flusher)
	buf := make([]byte, 2048)
	for {
		n, readErr := resp.Body.Read(buf)
		if n > 0 {
			if _, err := w.Write(buf[:n]); err != nil {
				return err
			}
			if flusher != nil {
				flusher.Flush()
			}
		}
		if readErr == io.EOF {
			return nil
		}
		if readErr != nil {
			return readErr
		}
	}
}
