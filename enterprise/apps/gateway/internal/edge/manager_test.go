package edge

import (
	"context"
	"strings"
	"testing"
	"time"
)

func testManager() *Manager {
	return NewManager(nil)
}

func openDevice(t *testing.T, m *Manager, user, device string) *Session {
	t.Helper()
	sess, err := m.Open(NodeInfo{
		TenantID:    "tenant-1",
		UserID:      user,
		DeptID:      "dept-1",
		DeviceID:    device,
		DisplayName: device,
	})
	if err != nil {
		t.Fatalf("open %s: %v", device, err)
	}
	return sess
}

func registerShare(t *testing.T, m *Manager, sess *Session, local string) string {
	t.Helper()
	hosted, err := m.Register(RegisterInput{
		TenantID:     sess.TenantID,
		UserID:       sess.UserID,
		DeptID:       sess.DeptID,
		DeviceID:     sess.DeviceID,
		SessionNonce: sess.Nonce,
		DisplayName:  sess.DeviceID,
		Shares: []ShareSpec{{
			Kind:        "mcp",
			LocalName:   local,
			CallerScope: "self",
			ExpiresAt:   time.Now().Add(time.Hour),
			Tools: []ToolSpec{{
				Name:        "read_file",
				Description: "read",
				InputSchema: []byte(`{"type":"object"}`),
			}},
		}},
	})
	if err != nil {
		t.Fatalf("register: %v", err)
	}
	if len(hosted) != 1 {
		t.Fatalf("hosted names = %#v", hosted)
	}
	return hosted[0]
}

func TestCallOfflineDoesNotPickAnotherDevice(t *testing.T) {
	m := testManager()
	online := openDevice(t, m, "user-1", "near-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")
	_ = registerShare(t, m, online, "files-a")
	offline := openDevice(t, m, "user-1", "near-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb")
	hostedB := registerShare(t, m, offline, "files-b")
	m.Close(offline.DeviceID, offline.Nonce, "offline")

	_, err := m.Call(context.Background(), CallRequest{
		TenantID:   "tenant-1",
		UserID:     "user-1",
		HostedName: hostedB,
		Tool:       "read_file",
		Arguments:  map[string]any{"path": "a.txt"},
		Timeout:    200 * time.Millisecond,
	})
	if err == nil || !strings.Contains(err.Error(), "edge:device_offline") {
		t.Fatalf("offline call err = %v", err)
	}
	select {
	case ev := <-online.Events:
		t.Fatalf("online device received unexpected event %#v", ev)
	case <-time.After(50 * time.Millisecond):
	}
}

func TestDisconnectCancelsPendingCall(t *testing.T) {
	m := testManager()
	sess := openDevice(t, m, "user-1", "near-cccccccccccccccccccccccccccccccc")
	hosted := registerShare(t, m, sess, "files")

	errCh := make(chan error, 1)
	go func() {
		_, err := m.Call(context.Background(), CallRequest{
			TenantID:   "tenant-1",
			UserID:     "user-1",
			HostedName: hosted,
			Tool:       "read_file",
			Timeout:    2 * time.Second,
		})
		errCh <- err
	}()

	select {
	case ev := <-sess.Events:
		if ev.Type != "tool_call" || ev.RequestID == "" {
			t.Fatalf("event = %#v", ev)
		}
	case <-time.After(time.Second):
		t.Fatal("timed out waiting for tool_call")
	}

	if err := m.Disconnect(sess.TenantID, sess.UserID, sess.DeviceID, sess.Nonce); err != nil {
		t.Fatalf("disconnect: %v", err)
	}
	select {
	case err := <-errCh:
		if err == nil || !strings.Contains(err.Error(), "edge:disconnected") {
			t.Fatalf("pending call err = %v", err)
		}
	case <-time.After(time.Second):
		t.Fatal("pending call was not cancelled")
	}
}

func TestDuplicateResultReturnsConflict(t *testing.T) {
	m := testManager()
	sess := openDevice(t, m, "user-1", "near-dddddddddddddddddddddddddddddddd")
	hosted := registerShare(t, m, sess, "files")

	done := make(chan CallResult, 1)
	go func() {
		res, err := m.Call(context.Background(), CallRequest{
			TenantID:   "tenant-1",
			UserID:     "user-1",
			HostedName: hosted,
			Tool:       "read_file",
			Timeout:    2 * time.Second,
		})
		if err != nil {
			t.Errorf("call: %v", err)
		}
		done <- res
	}()

	var requestID string
	select {
	case ev := <-sess.Events:
		requestID = ev.RequestID
	case <-time.After(time.Second):
		t.Fatal("no tool_call")
	}

	first := ResultInput{
		TenantID:     sess.TenantID,
		UserID:       sess.UserID,
		DeviceID:     sess.DeviceID,
		SessionNonce: sess.Nonce,
		RequestID:    requestID,
		OK:           true,
		Content:      "first",
	}
	if err := m.SubmitResult(first); err != nil {
		t.Fatalf("first result: %v", err)
	}
	if err := m.SubmitResult(ResultInput{
		TenantID:     sess.TenantID,
		UserID:       sess.UserID,
		DeviceID:     sess.DeviceID,
		SessionNonce: sess.Nonce,
		RequestID:    requestID,
		OK:           true,
		Content:      "second",
	}); err == nil || !strings.Contains(err.Error(), "edge:duplicate_result") {
		t.Fatalf("duplicate err = %v", err)
	}
	select {
	case res := <-done:
		if res.Content != "first" {
			t.Fatalf("result overwritten: %#v", res)
		}
	case <-time.After(time.Second):
		t.Fatal("call did not finish")
	}
}

func TestSharePersistNodeIDRejectsDeviceID(t *testing.T) {
	deviceID := "near-acc03edgefixture000000000001"
	if got := sharePersistNodeID(deviceID); got != "" {
		t.Fatalf("device_id must not be used as node_id, got %q", got)
	}
	if got := sharePersistNodeID("N8F2Z2E4KZ2PRZPA5RZJFJYM3F"); got != "N8F2Z2E4KZ2PRZPA5RZJFJYM3F" {
		t.Fatalf("node primary key = %q", got)
	}
	if got := sharePersistNodeID("  "); got != "" {
		t.Fatalf("blank node id = %q", got)
	}
}

func TestStaleNonceRejectedAfterReconnect(t *testing.T) {
	m := testManager()
	device := "near-eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"
	first := openDevice(t, m, "user-1", device)
	hosted := registerShare(t, m, first, "files")
	oldNonce := first.Nonce
	m.Close(device, oldNonce, "offline")
	second := openDevice(t, m, "user-1", device)
	if second.Nonce == oldNonce {
		t.Fatal("reconnect reused nonce")
	}
	_ = hosted
	err := m.SubmitResult(ResultInput{
		TenantID:     "tenant-1",
		UserID:       "user-1",
		DeviceID:     device,
		SessionNonce: oldNonce,
		RequestID:    "01JREQUESTIDXXXXXXXXXXXXXX",
		OK:           true,
		Content:      "replay",
	})
	if err == nil || !strings.Contains(err.Error(), "edge:nonce_mismatch") {
		t.Fatalf("stale nonce err = %v", err)
	}
}
