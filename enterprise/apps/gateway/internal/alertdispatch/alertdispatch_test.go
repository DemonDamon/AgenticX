package alertdispatch

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/agenticx/enterprise/gateway/internal/audit"
)

type capture struct {
	mu     sync.Mutex
	bodies []string
}

func (c *capture) add(body string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.bodies = append(c.bodies, body)
}

func (c *capture) count() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return len(c.bodies)
}

func (c *capture) last() string {
	c.mu.Lock()
	defer c.mu.Unlock()
	if len(c.bodies) == 0 {
		return ""
	}
	return c.bodies[len(c.bodies)-1]
}

func newWebhookCapture(t *testing.T) *capture {
	t.Helper()
	c := &capture{}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		buf := make([]byte, 4096)
		n, _ := r.Body.Read(buf)
		c.add(string(buf[:n]))
		w.WriteHeader(200)
	}))
	t.Cleanup(server.Close)
	c.mu.Lock()
	c.bodies = nil
	c.mu.Unlock()
	t.Setenv("_test_hook_url", server.URL)
	return c
}

func writeConfig(t *testing.T, path string, tenants map[string]TenantAlertConfig) {
	t.Helper()
	raw, err := json.Marshal(map[string]any{"tenants": tenants})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, raw, 0o644); err != nil {
		t.Fatal(err)
	}
}

func newTestDispatcher(t *testing.T, cfgPath string, writer audit.EventWriter) (*Dispatcher, *ConfigLoader) {
	t.Helper()
	t.Setenv("GATEWAY_ADMIN_ALERTS_FILE", cfgPath)
	loader := NewConfigLoader(nil)
	if err := loader.Reload(); err != nil {
		t.Fatal(err)
	}
	d := NewDispatcher(loader, writer, nil)
	return d, loader
}

func waitFor(t *testing.T, timeout time.Duration, cond func() bool, msg string) {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if cond() {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("timeout waiting: " + msg)
}

// --- 源→通道端到端：policy_hit 告警经 webhook 真实送达 ---

func TestDispatchPolicyHitToWebhook(t *testing.T) {
	hook := newWebhookCapture(t)
	cfgPath := filepath.Join(t.TempDir(), "alert-channels.json")
	writeConfig(t, cfgPath, map[string]TenantAlertConfig{
		"tenant-1": {Channels: []ChannelConfig{
			{Type: "webhook", URL: os.Getenv("_test_hook_url")},
		}},
	})
	d, _ := newTestDispatcher(t, cfgPath, nil)

	d.Dispatch(Alert{
		TenantID: "tenant-1", Source: "policy_hit", Severity: "CRITICAL",
		Title: "策略命中：请求侧拦截", Summary: "规则: rbac_deny",
		TraceID: "trace-1", DedupKey: "k1",
	})
	waitFor(t, 3*time.Second, func() bool { return hook.count() == 1 }, "webhook 收到告警")

	var body map[string]any
	if err := json.Unmarshal([]byte(hook.last()), &body); err != nil {
		t.Fatalf("payload 不是合法 JSON: %v", err)
	}
	if body["source"] != "policy_hit" || body["severity"] != "CRITICAL" || body["trace_id"] != "trace-1" {
		t.Fatalf("payload 字段错误: %v", body)
	}
}

// --- 飞书卡片格式 ---

func TestDispatchFeishuCard(t *testing.T) {
	hook := newWebhookCapture(t)
	cfgPath := filepath.Join(t.TempDir(), "alert-channels.json")
	writeConfig(t, cfgPath, map[string]TenantAlertConfig{
		"tenant-1": {Channels: []ChannelConfig{
			{Type: "feishu", URL: os.Getenv("_test_hook_url")},
		}},
	})
	d, _ := newTestDispatcher(t, cfgPath, nil)

	d.Dispatch(Alert{TenantID: "tenant-1", Source: "policy_hit", Severity: "HIGH",
		Title: "策略命中", Summary: "rule x", DedupKey: "k2"})
	waitFor(t, 3*time.Second, func() bool { return hook.count() == 1 }, "飞书通道收到卡片")

	var card map[string]any
	if err := json.Unmarshal([]byte(hook.last()), &card); err != nil {
		t.Fatalf("卡片不是合法 JSON: %v", err)
	}
	if card["msg_type"] != "interactive" {
		t.Fatalf("msg_type 应为 interactive: %v", card)
	}
	header := card["card"].(map[string]any)["header"].(map[string]any)
	if header["template"] != "orange" { // HIGH → orange
		t.Fatalf("HIGH 应为 orange 模板: %v", header)
	}
}

// --- 去重窗口 ---

func TestDedupWindow(t *testing.T) {
	hook := newWebhookCapture(t)
	cfgPath := filepath.Join(t.TempDir(), "alert-channels.json")
	writeConfig(t, cfgPath, map[string]TenantAlertConfig{
		"tenant-1": {
			Channels:           []ChannelConfig{{Type: "webhook", URL: os.Getenv("_test_hook_url")}},
			DedupWindowSeconds: 3600,
		},
	})
	d, _ := newTestDispatcher(t, cfgPath, nil)

	for i := 0; i < 3; i++ {
		d.Dispatch(Alert{TenantID: "tenant-1", Source: "policy_hit", Severity: "HIGH",
			Title: "同规则重复命中", DedupKey: "same-key"})
	}
	waitFor(t, 3*time.Second, func() bool { return hook.count() >= 1 }, "首条送达")
	time.Sleep(200 * time.Millisecond)
	if got := hook.count(); got != 1 {
		t.Fatalf("去重窗口内应只发 1 条，实际 %d", got)
	}
}

func TestDedupExpirySendsAgain(t *testing.T) {
	hook := newWebhookCapture(t)
	cfgPath := filepath.Join(t.TempDir(), "alert-channels.json")
	writeConfig(t, cfgPath, map[string]TenantAlertConfig{
		"tenant-1": {
			Channels:           []ChannelConfig{{Type: "webhook", URL: os.Getenv("_test_hook_url")}},
			DedupWindowSeconds: 1,
		},
	})
	d, _ := newTestDispatcher(t, cfgPath, nil)

	d.Dispatch(Alert{TenantID: "tenant-1", Severity: "HIGH", Title: "a", DedupKey: "expire-key"})
	waitFor(t, 3*time.Second, func() bool { return hook.count() == 1 }, "第一条")
	time.Sleep(1100 * time.Millisecond)
	d.Dispatch(Alert{TenantID: "tenant-1", Severity: "HIGH", Title: "a", DedupKey: "expire-key"})
	waitFor(t, 3*time.Second, func() bool { return hook.count() == 2 }, "窗口过期后再发")
}

// --- 通道限流 ---

func TestChannelRateLimit(t *testing.T) {
	hook := newWebhookCapture(t)
	auditDir := t.TempDir()
	writer := audit.NewFileWriter(auditDir)
	cfgPath := filepath.Join(t.TempDir(), "alert-channels.json")
	writeConfig(t, cfgPath, map[string]TenantAlertConfig{
		"tenant-1": {
			Channels:           []ChannelConfig{{Type: "webhook", URL: os.Getenv("_test_hook_url")}},
			RateLimitPerMinute: 2,
		},
	})
	d, _ := newTestDispatcher(t, cfgPath, writer)

	for i := 0; i < 4; i++ {
		d.Dispatch(Alert{TenantID: "tenant-1", Source: "policy_hit", Severity: "HIGH",
			Title: fmt.Sprintf("告警 %d", i), DedupKey: fmt.Sprintf("rl-%d", i)})
	}
	waitFor(t, 3*time.Second, func() bool { return hook.count() == 2 }, "限流 2 条送达")
	time.Sleep(200 * time.Millisecond)
	if got := hook.count(); got != 2 {
		t.Fatalf("限流后应只有 2 条送达，实际 %d", got)
	}

	// rate_limited 落审计：读 audit jsonl 找 alert_dispatch 事件
	waitFor(t, 3*time.Second, func() bool { return findAlertDispatch(t, auditDir, "rate_limited") != nil }, "rate_limited 落审计")
	ev := findAlertDispatch(t, auditDir, "rate_limited")
	if ev.AlertDispatch.Source != "policy_hit" || len(ev.AlertDispatch.Channels) == 0 {
		t.Fatalf("审计事件载荷不完整: %+v", ev.AlertDispatch)
	}
}

func findAlertDispatch(t *testing.T, dir, outcome string) *audit.Event {
	t.Helper()
	files, _ := filepath.Glob(filepath.Join(dir, "audit-*.jsonl"))
	for _, f := range files {
		raw, err := os.ReadFile(f)
		if err != nil {
			continue
		}
		for _, line := range splitLines(string(raw)) {
			var ev audit.Event
			if json.Unmarshal([]byte(line), &ev) != nil {
				continue
			}
			if ev.EventType != "alert_dispatch" || ev.AlertDispatch == nil {
				continue
			}
			for _, ch := range ev.AlertDispatch.Channels {
				if ch.Outcome == outcome {
					return &ev
				}
			}
		}
	}
	return nil
}

func splitLines(s string) []string {
	var out []string
	start := 0
	for i := 0; i < len(s); i++ {
		if s[i] == '\n' {
			if seg := trimSpace(s[start:i]); seg != "" {
				out = append(out, seg)
			}
			start = i + 1
		}
	}
	if seg := trimSpace(s[start:]); seg != "" {
		out = append(out, seg)
	}
	return out
}

func trimSpace(s string) string {
	for len(s) > 0 && (s[0] == ' ' || s[0] == '\r' || s[0] == '\t') {
		s = s[1:]
	}
	for len(s) > 0 && (s[len(s)-1] == ' ' || s[len(s)-1] == '\r' || s[len(s)-1] == '\t') {
		s = s[:len(s)-1]
	}
	return s
}

// --- severity 过滤 ---

func TestSeverityFilter(t *testing.T) {
	hook := newWebhookCapture(t)
	auditDir := t.TempDir()
	writer := audit.NewFileWriter(auditDir)
	cfgPath := filepath.Join(t.TempDir(), "alert-channels.json")
	writeConfig(t, cfgPath, map[string]TenantAlertConfig{
		"tenant-1": {Channels: []ChannelConfig{
			{Type: "webhook", URL: os.Getenv("_test_hook_url"), MinSeverity: "CRITICAL"},
		}},
	})
	d, _ := newTestDispatcher(t, cfgPath, writer)

	d.Dispatch(Alert{TenantID: "tenant-1", Severity: "MEDIUM", Title: "低级别", DedupKey: "f1"})
	time.Sleep(200 * time.Millisecond)
	if hook.count() != 0 {
		t.Fatal("低于门槛不应发送")
	}
	waitFor(t, 3*time.Second, func() bool { return findAlertDispatch(t, auditDir, "filtered") != nil }, "filtered 落审计")
}

// --- 分发动作落审计链（含 checksum 防篡改） ---

func TestDispatchAuditedOnChain(t *testing.T) {
	hook := newWebhookCapture(t)
	auditDir := t.TempDir()
	writer := audit.NewFileWriter(auditDir)
	cfgPath := filepath.Join(t.TempDir(), "alert-channels.json")
	writeConfig(t, cfgPath, map[string]TenantAlertConfig{
		"tenant-1": {Channels: []ChannelConfig{{Type: "webhook", URL: os.Getenv("_test_hook_url")}}},
	})
	d, _ := newTestDispatcher(t, cfgPath, writer)

	d.Dispatch(Alert{TenantID: "tenant-1", Source: "policy_hit", Severity: "CRITICAL",
		Title: "审计链验证", DedupKey: "audit-1"})
	waitFor(t, 3*time.Second, func() bool { return hook.count() == 1 }, "webhook 送达")
	waitFor(t, 3*time.Second, func() bool { return findAlertDispatch(t, auditDir, "sent") != nil }, "sent 落审计")

	if err := VerifyAuditChain(auditDir); err != nil {
		t.Fatalf("分发后审计链应校验通过: %v", err)
	}
}

// --- 审计链自检发现篡改 ---

func TestChainCheckDetectsTampering(t *testing.T) {
	auditDir := t.TempDir()
	writer := audit.NewFileWriter(auditDir)
	for i := 0; i < 3; i++ {
		_ = writer.Write(&audit.Event{ID: fmt.Sprintf("audit_%d", i), TenantID: "t",
			EventTime: time.Now().UTC().Format(time.RFC3339), EventType: "policy_hit", Route: "chat"})
	}
	if err := VerifyAuditChain(auditDir); err != nil {
		t.Fatalf("未篡改前应通过: %v", err)
	}

	// 篡改第 2 行内容
	files, _ := filepath.Glob(filepath.Join(auditDir, "audit-*.jsonl"))
	raw, _ := os.ReadFile(files[0])
	lines := splitLines(string(raw))
	lines[1] = replaceOnce(lines[1], `"policy_hit"`, `"policy_HIT_TAMPERED"`)
	_ = os.WriteFile(files[0], []byte(joinLines(lines)), 0o600)

	err := VerifyAuditChain(auditDir)
	if err == nil {
		t.Fatal("篡改后应校验失败")
	}
	chainErr, ok := err.(*ChainError)
	if !ok || chainErr.Line != 2 {
		t.Fatalf("应定位到第 2 行: %v", err)
	}
}

// --- 链自检失败 → CRITICAL 告警分发 ---

func TestChainCheckDispatchesCritical(t *testing.T) {
	hook := newWebhookCapture(t)
	auditDir := t.TempDir()
	writer := audit.NewFileWriter(auditDir)
	_ = writer.Write(&audit.Event{ID: "a1", TenantID: "default",
		EventTime: time.Now().UTC().Format(time.RFC3339), EventType: "policy_hit"})

	// 篡改
	files, _ := filepath.Glob(filepath.Join(auditDir, "audit-*.jsonl"))
	raw, _ := os.ReadFile(files[0])
	_ = os.WriteFile(files[0], []byte(replaceOnce(string(raw), `"policy_hit"`, `"tampered"`)), 0o600)

	cfgPath := filepath.Join(t.TempDir(), "alert-channels.json")
	writeConfig(t, cfgPath, map[string]TenantAlertConfig{
		"default": {Channels: []ChannelConfig{{Type: "webhook", URL: os.Getenv("_test_hook_url")}}},
	})
	t.Setenv("GATEWAY_ALERT_CHAIN_TENANT", "default")
	d, _ := newTestDispatcher(t, cfgPath, writer)

	stop := make(chan struct{})
	StartChainCheck(stop, auditDir, d, nil, 20*time.Millisecond)
	waitFor(t, 3*time.Second, func() bool { return hook.count() >= 1 }, "链校验失败告警送达")
	close(stop)

	var body map[string]any
	_ = json.Unmarshal([]byte(hook.last()), &body)
	if body["source"] != "chain_check" || body["severity"] != "CRITICAL" {
		t.Fatalf("应为 chain_check/CRITICAL: %v", body)
	}
}

// --- 无配置租户零行为（现状等价） ---

func TestNoConfigNoDispatch(t *testing.T) {
	hook := newWebhookCapture(t)
	cfgPath := filepath.Join(t.TempDir(), "alert-channels.json")
	writeConfig(t, cfgPath, map[string]TenantAlertConfig{}) // 无租户
	d, _ := newTestDispatcher(t, cfgPath, nil)

	d.Dispatch(Alert{TenantID: "unknown-tenant", Severity: "CRITICAL", Title: "x", DedupKey: "z"})
	time.Sleep(200 * time.Millisecond)
	if hook.count() != 0 {
		t.Fatal("无通道配置的租户不应分发")
	}
}

func replaceOnce(s, old, new string) string {
	for i := 0; i+len(old) <= len(s); i++ {
		if s[i:i+len(old)] == old {
			return s[:i] + new + s[i+len(old):]
		}
	}
	return s
}

func joinLines(lines []string) string {
	out := ""
	for i, l := range lines {
		if i > 0 {
			out += "\n"
		}
		out += l
	}
	return out + "\n"
}

// --- ED-107: 缺省 DedupKey 组合与未知类型回退 ---

func TestDispatchDefaultDedupKeyIncludesTitle(t *testing.T) {
	hook := newWebhookCapture(t)
	cfgPath := filepath.Join(t.TempDir(), "alert-channels.json")
	writeConfig(t, cfgPath, map[string]TenantAlertConfig{
		"tenant-1": {
			Channels:           []ChannelConfig{{Type: "webhook", URL: os.Getenv("_test_hook_url")}},
			DedupWindowSeconds: 3600,
		},
	})
	d, _ := newTestDispatcher(t, cfgPath, nil)

	// TraceID 留空仍参与缺省键组合：同 Source/Title 连发两次只送达一次。
	alert := Alert{TenantID: "tenant-1", Source: "policy_hit", Severity: "HIGH", Title: "标题甲"}
	d.Dispatch(alert)
	waitFor(t, 3*time.Second, func() bool { return hook.count() == 1 }, "首条送达")
	d.Dispatch(alert)
	time.Sleep(200 * time.Millisecond)
	if got := hook.count(); got != 1 {
		t.Fatalf("缺省键去重后应为 1 条，实际 %d", got)
	}

	// Title 改变即键改变，再次送达。
	d.Dispatch(Alert{TenantID: "tenant-1", Source: "policy_hit", Severity: "HIGH", Title: "标题乙"})
	waitFor(t, 3*time.Second, func() bool { return hook.count() == 2 }, "标题变化后送达")
}

func TestDispatchUnknownTypeFallbackAndFilteredOutcome(t *testing.T) {
	hook := newWebhookCapture(t)
	auditDir := t.TempDir()
	writer := audit.NewFileWriter(auditDir)
	cfgPath := filepath.Join(t.TempDir(), "alert-channels.json")
	writeConfig(t, cfgPath, map[string]TenantAlertConfig{
		"tenant-1": {Channels: []ChannelConfig{
			{Type: "relay-x", URL: os.Getenv("_test_hook_url")},
			{Type: "feishu", URL: os.Getenv("_test_hook_url"), MinSeverity: "CRITICAL"},
		}},
	})
	d, _ := newTestDispatcher(t, cfgPath, writer)

	d.Dispatch(Alert{TenantID: "tenant-1", Source: "policy_hit", Severity: "HIGH",
		Title: "混合通道", Summary: "s", TraceID: "trace-mix-1", DedupKey: "mix-1"})
	waitFor(t, 3*time.Second, func() bool { return hook.count() == 1 }, "relay-x 收到回退 JSON")
	waitFor(t, 3*time.Second, func() bool { return findAlertDispatch(t, auditDir, "sent") != nil }, "sent 落审计")

	var body map[string]any
	if err := json.Unmarshal([]byte(hook.last()), &body); err != nil {
		t.Fatalf("未知类型应收到合法 JSON: %v", err)
	}
	if body["source"] != "policy_hit" || body["severity"] != "HIGH" || body["trace_id"] != "trace-mix-1" {
		t.Fatalf("回退 JSON 字段不符: %v", body)
	}

	ev := findAlertDispatch(t, auditDir, "sent")
	if ev == nil || ev.AlertDispatch == nil {
		t.Fatal("sent outcome 未落审计")
	}
	outcomes := map[string]string{}
	for _, ch := range ev.AlertDispatch.Channels {
		outcomes[ch.Type] = ch.Outcome
	}
	if outcomes["relay-x"] != "sent" {
		t.Fatalf("relay-x outcome 应为 sent（保留原始 type）: %v", outcomes)
	}
	if outcomes["feishu"] != "filtered" {
		t.Fatalf("HIGH < CRITICAL 时 feishu 应为 filtered: %v", outcomes)
	}
}

// --- ED-107 三档：飞书卡片模板映射与正文行条件 ---

func TestDispatchFeishuCardTemplatesAndBody(t *testing.T) {
	hook := newWebhookCapture(t)
	cfgPath := filepath.Join(t.TempDir(), "alert-channels.json")
	writeConfig(t, cfgPath, map[string]TenantAlertConfig{
		"tenant-1": {Channels: []ChannelConfig{
			// MinSeverity 显式 LOW：空值默认 MEDIUM（config.go）会过滤 LOW 卡片，本例需放行三档模板。
			{Type: "feishu", URL: os.Getenv("_test_hook_url"), MinSeverity: "LOW"},
		}},
	})
	d, _ := newTestDispatcher(t, cfgPath, nil)

	cases := []struct {
		severity string
		template string
	}{
		{"CRITICAL", "red"},
		{"MEDIUM", "yellow"},
		{"LOW", "grey"},
	}
	for i, tc := range cases {
		d.Dispatch(Alert{
			TenantID: "tenant-1", Source: "policy_hit", Severity: tc.severity,
			Title: "模板例", Summary: "摘要正文", TraceID: "trace-tpl",
			UserID: "user-1", SessionID: "sess-1", Model: "model-1",
			DedupKey: fmt.Sprintf("tpl-%d", i),
		})
		want := i + 1
		waitFor(t, 3*time.Second, func() bool { return hook.count() == want }, "飞书卡片送达")

		var card map[string]any
		if err := json.Unmarshal([]byte(hook.last()), &card); err != nil {
			t.Fatalf("卡片不是合法 JSON: %v", err)
		}
		header := card["card"].(map[string]any)["header"].(map[string]any)
		if header["template"] != tc.template {
			t.Fatalf("%s 应为 %s 模板: %v", tc.severity, tc.template, header)
		}
		if header["title"].(map[string]any)["content"] != "[agx 告警] 模板例" {
			t.Fatalf("标题不符: %v", header["title"])
		}
		content := card["card"].(map[string]any)["elements"].([]any)[0].(map[string]any)["text"].(map[string]any)["content"].(string)
		for _, frag := range []string{
			"摘要正文", "trace_id: `trace-tpl`", "tenant: `tenant-1`",
			"user: `user-1`", "session: `sess-1`", "model: `model-1`", "time: ",
		} {
			if !strings.Contains(content, frag) {
				t.Fatalf("%s 正文缺 %q: %s", tc.severity, frag, content)
			}
		}
	}

	// 可选字段全空时对应行必须省略，而不是打印空值。
	d.Dispatch(Alert{
		TenantID: "tenant-1", Source: "policy_hit", Severity: "LOW",
		Title: "空字段例", Summary: "s", DedupKey: "tpl-empty",
	})
	waitFor(t, 3*time.Second, func() bool { return hook.count() == 4 }, "空字段卡片送达")
	var card map[string]any
	if err := json.Unmarshal([]byte(hook.last()), &card); err != nil {
		t.Fatalf("卡片不是合法 JSON: %v", err)
	}
	content := card["card"].(map[string]any)["elements"].([]any)[0].(map[string]any)["text"].(map[string]any)["content"].(string)
	for _, frag := range []string{"trace_id:", "user:", "session:", "model:"} {
		if strings.Contains(content, frag) {
			t.Fatalf("空字段时不应出现 %q: %s", frag, content)
		}
	}
}

// --- ED-107 三档：飞书通道非 2xx → failed 回执落审计 ---

func TestDispatchFeishuNon2xxRecordsFailedOutcome(t *testing.T) {
	hit := &capture{}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hit.add("x")
		w.WriteHeader(http.StatusInternalServerError)
	}))
	t.Cleanup(server.Close)

	auditDir := t.TempDir()
	writer := audit.NewFileWriter(auditDir)
	cfgPath := filepath.Join(t.TempDir(), "alert-channels.json")
	writeConfig(t, cfgPath, map[string]TenantAlertConfig{
		"tenant-1": {Channels: []ChannelConfig{
			{Type: "feishu", URL: server.URL},
		}},
	})
	d, _ := newTestDispatcher(t, cfgPath, writer)

	d.Dispatch(Alert{
		TenantID: "tenant-1", Source: "policy_hit", Severity: "CRITICAL",
		Title: "失败回执例", Summary: "s", TraceID: "trace-fail", DedupKey: "fail-1",
	})
	waitFor(t, 3*time.Second, func() bool { return hit.count() == 1 }, "500 捕获服务收到请求")
	waitFor(t, 3*time.Second, func() bool { return findAlertDispatch(t, auditDir, "failed") != nil }, "failed 落审计")

	ev := findAlertDispatch(t, auditDir, "failed")
	if ev == nil || ev.AlertDispatch == nil || len(ev.AlertDispatch.Channels) != 1 {
		t.Fatalf("failed 审计事件不完整: %+v", ev)
	}
	ch := ev.AlertDispatch.Channels[0]
	if ch.Type != "feishu" || ch.Outcome != "failed" {
		t.Fatalf("outcome 应为 feishu/failed: %+v", ch)
	}
	if len(ch.URLDigest) != 12 || ch.URLDigest == server.URL {
		t.Fatalf("URLDigest 应为 12 位摘要而非 URL 原文: %q", ch.URLDigest)
	}
}

// --- ED-107 短信：通用 HTTP 合同捕获助手（记 body + 关键头 + 状态码可控） ---

type smsCapture struct {
	mu           sync.Mutex
	bodies       []string
	auths        []string
	contentTypes []string
	status       int
}

func (c *smsCapture) count() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return len(c.bodies)
}

func startSMSCapture(t *testing.T, status int) (*smsCapture, *httptest.Server) {
	t.Helper()
	c := &smsCapture{status: status}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		c.mu.Lock()
		c.bodies = append(c.bodies, string(raw))
		c.auths = append(c.auths, r.Header.Get("Authorization"))
		c.contentTypes = append(c.contentTypes, r.Header.Get("Content-Type"))
		c.mu.Unlock()
		w.WriteHeader(c.status)
	}))
	t.Cleanup(server.Close)
	return c, server
}

func smsAuditRaw(t *testing.T, dir string) string {
	t.Helper()
	files, _ := filepath.Glob(filepath.Join(dir, "audit-*.jsonl"))
	raw := ""
	for _, f := range files {
		b, err := os.ReadFile(f)
		if err == nil {
			raw += string(b)
		}
	}
	return raw
}

const syntheticSmsValue = "fake-sms-token-for-test"

func smsTestChannel(endpoint string) ChannelConfig {
	return ChannelConfig{
		Type: "sms", Endpoint: endpoint,
		Recipients:   []string{"13800000000", " 13900000001 "},
		AuthTokenEnv: "AGX_TEST_SMS_TOKEN",
		SignName:     "AgenticX告警", TemplateCode: "SMS_TEST_001",
		MinSeverity: "LOW",
	}
}

// --- ED-107 短信：请求形状 + 鉴权头 + sent 落审计且不回显令牌；去重继承 ---

func TestDispatchSMSRequestShapeAuthAndDedup(t *testing.T) {
	hook, server := startSMSCapture(t, http.StatusOK)
	t.Setenv("AGX_TEST_SMS_TOKEN", syntheticSmsValue)
	auditDir := t.TempDir()
	writer := audit.NewFileWriter(auditDir)
	cfgPath := filepath.Join(t.TempDir(), "alert-channels.json")
	writeConfig(t, cfgPath, map[string]TenantAlertConfig{
		"tenant-1": {Channels: []ChannelConfig{smsTestChannel(server.URL)}},
	})
	d, _ := newTestDispatcher(t, cfgPath, writer)

	alert := Alert{
		TenantID: "tenant-1", Source: "policy_hit", Severity: "CRITICAL",
		Title: "策略命中", Summary: "规则 x", TraceID: "trace-sms-1", DedupKey: "sms-1",
	}
	d.Dispatch(alert)
	waitFor(t, 3*time.Second, func() bool { return hook.count() == 1 }, "短信网关收到请求")
	d.Dispatch(alert) // 同 DedupKey：去重窗口内不重发（既有管线继承）
	time.Sleep(200 * time.Millisecond)
	if got := hook.count(); got != 1 {
		t.Fatalf("去重窗口内 sms 应只发 1 条，实际 %d", got)
	}

	hook.mu.Lock()
	auth, ctype, bodyRaw := hook.auths[0], hook.contentTypes[0], hook.bodies[0]
	hook.mu.Unlock()
	if auth != "Bearer "+syntheticSmsValue {
		t.Fatalf("Authorization 头应为 Bearer 环境变量值: %q", auth)
	}
	if ctype != "application/json" {
		t.Fatalf("Content-Type 应为 application/json: %q", ctype)
	}
	var body map[string]any
	if err := json.Unmarshal([]byte(bodyRaw), &body); err != nil {
		t.Fatalf("sms 请求体不是合法 JSON: %v", err)
	}
	to, _ := body["to"].([]any)
	if len(to) != 2 || to[0] != "13800000000" || to[1] != "13900000001" {
		t.Fatalf("to 应为清洗后号码数组（空格已 trim）: %v", body["to"])
	}
	if body["content"] != "[CRITICAL] 策略命中: 规则 x" {
		t.Fatalf("content 格式不符: %v", body["content"])
	}
	if body["severity"] != "CRITICAL" || body["source"] != "policy_hit" || body["trace_id"] != "trace-sms-1" {
		t.Fatalf("顶层字段不符: %v", body)
	}
	if body["sign_name"] != "AgenticX告警" || body["template_code"] != "SMS_TEST_001" {
		t.Fatalf("sign_name/template_code 应透传: %v", body)
	}
	tp, _ := body["template_params"].(map[string]any)
	if tp["title"] != "策略命中" || tp["tenant_id"] != "tenant-1" {
		t.Fatalf("template_params 不符: %v", tp)
	}

	waitFor(t, 3*time.Second, func() bool { return findAlertDispatch(t, auditDir, "sent") != nil }, "sms sent 落审计")
	ev := findAlertDispatch(t, auditDir, "sent")
	if ev == nil || ev.AlertDispatch == nil || len(ev.AlertDispatch.Channels) != 1 {
		t.Fatalf("sms 审计事件不完整: %+v", ev)
	}
	ch := ev.AlertDispatch.Channels[0]
	sum := sha256.Sum256([]byte(server.URL))
	wantDigest := hex.EncodeToString(sum[:])[:12]
	if ch.Type != "sms" || ch.Outcome != "sent" || ch.URLDigest != wantDigest {
		t.Fatalf("outcome 应为 sms/sent 且摘要按 endpoint 计算: %+v want %s", ch, wantDigest)
	}
	if strings.Contains(smsAuditRaw(t, auditDir), syntheticSmsValue) {
		t.Fatal("审计文件不得出现短信令牌")
	}
}

// --- ED-107 短信：非 2xx → failed，上游不回显令牌 ---

func TestDispatchSMSNon2xxRecordsFailedWithoutTokenEcho(t *testing.T) {
	hook, server := startSMSCapture(t, http.StatusInternalServerError)
	t.Setenv("AGX_TEST_SMS_TOKEN", syntheticSmsValue)
	auditDir := t.TempDir()
	writer := audit.NewFileWriter(auditDir)
	cfgPath := filepath.Join(t.TempDir(), "alert-channels.json")
	writeConfig(t, cfgPath, map[string]TenantAlertConfig{
		"tenant-1": {Channels: []ChannelConfig{smsTestChannel(server.URL)}},
	})
	d, _ := newTestDispatcher(t, cfgPath, writer)

	d.Dispatch(Alert{
		TenantID: "tenant-1", Source: "policy_hit", Severity: "HIGH",
		Title: "失败例", Summary: "s", DedupKey: "sms-fail-1",
	})
	waitFor(t, 3*time.Second, func() bool { return hook.count() == 1 }, "500 捕获服务收到请求")
	waitFor(t, 3*time.Second, func() bool { return findAlertDispatch(t, auditDir, "failed") != nil }, "sms failed 落审计")
	ev := findAlertDispatch(t, auditDir, "failed")
	if ev == nil || ev.AlertDispatch == nil || len(ev.AlertDispatch.Channels) != 1 {
		t.Fatalf("failed 审计事件不完整: %+v", ev)
	}
	if ch := ev.AlertDispatch.Channels[0]; ch.Type != "sms" || ch.Outcome != "failed" {
		t.Fatalf("outcome 应为 sms/failed: %+v", ch)
	}
	if strings.Contains(smsAuditRaw(t, auditDir), syntheticSmsValue) {
		t.Fatal("失败回执不得回显短信令牌")
	}
}

// --- ED-107 短信：令牌环境变量为空 → 发送前失败，上游零请求 ---

func TestDispatchSMSMissingTokenEnvFailsWithoutRequest(t *testing.T) {
	hook, server := startSMSCapture(t, http.StatusOK)
	t.Setenv("AGX_TEST_SMS_TOKEN", "") // AuthTokenEnv 已配置但值为空
	auditDir := t.TempDir()
	writer := audit.NewFileWriter(auditDir)
	cfgPath := filepath.Join(t.TempDir(), "alert-channels.json")
	writeConfig(t, cfgPath, map[string]TenantAlertConfig{
		"tenant-1": {Channels: []ChannelConfig{smsTestChannel(server.URL)}},
	})
	d, _ := newTestDispatcher(t, cfgPath, writer)

	d.Dispatch(Alert{
		TenantID: "tenant-1", Source: "policy_hit", Severity: "HIGH",
		Title: "无令牌例", Summary: "s", DedupKey: "sms-notoken-1",
	})
	waitFor(t, 3*time.Second, func() bool { return findAlertDispatch(t, auditDir, "failed") != nil }, "无令牌 failed 落审计")
	if got := hook.count(); got != 0 {
		t.Fatalf("令牌环境变量为空时不得发出请求，实际 %d 次", got)
	}
}

// --- ED-107 短信：直写配置缺 recipients → 发送前失败，上游零请求 ---

func TestDispatchSMSMissingRecipientsFailsWithoutRequest(t *testing.T) {
	hook, server := startSMSCapture(t, http.StatusOK)
	t.Setenv("AGX_TEST_SMS_TOKEN", syntheticSmsValue)
	auditDir := t.TempDir()
	writer := audit.NewFileWriter(auditDir)
	cfgPath := filepath.Join(t.TempDir(), "alert-channels.json")
	ch := smsTestChannel(server.URL)
	ch.Recipients = nil // 绕过 admin store 直写配置文件时的残缺形态
	writeConfig(t, cfgPath, map[string]TenantAlertConfig{
		"tenant-1": {Channels: []ChannelConfig{ch}},
	})
	d, _ := newTestDispatcher(t, cfgPath, writer)

	d.Dispatch(Alert{
		TenantID: "tenant-1", Source: "policy_hit", Severity: "HIGH",
		Title: "无收件人例", Summary: "s", DedupKey: "sms-norecip-1",
	})
	waitFor(t, 3*time.Second, func() bool { return findAlertDispatch(t, auditDir, "failed") != nil }, "无收件人 failed 落审计")
	if got := hook.count(); got != 0 {
		t.Fatalf("recipients 为空时不得发出请求，实际 %d 次", got)
	}
}

// --- ED-107 短信：限流继承（RateLimitPerMinute=1 时第二条 rate_limited） ---

func TestDispatchSMSRateLimitedInherited(t *testing.T) {
	hook, server := startSMSCapture(t, http.StatusOK)
	t.Setenv("AGX_TEST_SMS_TOKEN", syntheticSmsValue)
	auditDir := t.TempDir()
	writer := audit.NewFileWriter(auditDir)
	cfgPath := filepath.Join(t.TempDir(), "alert-channels.json")
	writeConfig(t, cfgPath, map[string]TenantAlertConfig{
		"tenant-1": {
			Channels:           []ChannelConfig{smsTestChannel(server.URL)},
			RateLimitPerMinute: 1,
		},
	})
	d, _ := newTestDispatcher(t, cfgPath, writer)

	for i := 0; i < 2; i++ {
		d.Dispatch(Alert{
			TenantID: "tenant-1", Source: "policy_hit", Severity: "HIGH",
			Title: fmt.Sprintf("限流例 %d", i), Summary: "s",
			DedupKey: fmt.Sprintf("sms-rl-%d", i),
		})
	}
	waitFor(t, 3*time.Second, func() bool { return hook.count() == 1 }, "限流后仅 1 条送达短信网关")
	waitFor(t, 3*time.Second, func() bool { return findAlertDispatch(t, auditDir, "rate_limited") != nil }, "rate_limited 落审计")
	ev := findAlertDispatch(t, auditDir, "rate_limited")
	if ev == nil || ev.AlertDispatch == nil {
		t.Fatalf("rate_limited 审计事件不完整: %+v", ev)
	}
	found := false
	for _, ch := range ev.AlertDispatch.Channels {
		if ch.Type == "sms" && ch.Outcome == "rate_limited" {
			found = true
		}
	}
	if !found {
		t.Fatalf("应有 sms/rate_limited outcome: %+v", ev.AlertDispatch.Channels)
	}
}

// --- ED-107 电话：通用 HTTP 语音合同捕获助手状态与通道构造（捕获服务复用 smsCapture） ---

const syntheticPhoneValue = "fake-phone-token-for-test"

func phoneTestChannel(endpoint string) ChannelConfig {
	return ChannelConfig{
		Type: "phone", Endpoint: endpoint,
		Recipients:   []string{"13800000000", " 13900000001 "},
		AuthTokenEnv: "AGX_TEST_PHONE_TOKEN",
		SignName:     "AgenticX告警", TemplateCode: "VOICE_TEST_001",
		MinSeverity: "LOW",
	}
}

// --- ED-107 电话：请求形状 + 鉴权头 + sent 落审计且不回显令牌；去重继承 ---

func TestDispatchPhoneRequestShapeAuthAndDedup(t *testing.T) {
	hook, server := startSMSCapture(t, http.StatusOK)
	t.Setenv("AGX_TEST_PHONE_TOKEN", syntheticPhoneValue)
	auditDir := t.TempDir()
	writer := audit.NewFileWriter(auditDir)
	cfgPath := filepath.Join(t.TempDir(), "alert-channels.json")
	writeConfig(t, cfgPath, map[string]TenantAlertConfig{
		"tenant-1": {Channels: []ChannelConfig{phoneTestChannel(server.URL)}},
	})
	d, _ := newTestDispatcher(t, cfgPath, writer)

	alert := Alert{
		TenantID: "tenant-1", Source: "policy_hit", Severity: "CRITICAL",
		Title: "策略命中", Summary: "规则 x", TraceID: "trace-phone-1", DedupKey: "phone-1",
	}
	d.Dispatch(alert)
	waitFor(t, 3*time.Second, func() bool { return hook.count() == 1 }, "语音网关收到请求")
	d.Dispatch(alert) // 同 DedupKey：去重窗口内不重发（既有管线继承）
	time.Sleep(200 * time.Millisecond)
	if got := hook.count(); got != 1 {
		t.Fatalf("去重窗口内 phone 应只发 1 条，实际 %d", got)
	}

	hook.mu.Lock()
	auth, ctype, bodyRaw := hook.auths[0], hook.contentTypes[0], hook.bodies[0]
	hook.mu.Unlock()
	if auth != "Bearer "+syntheticPhoneValue {
		t.Fatalf("Authorization 头应为 Bearer 环境变量值: %q", auth)
	}
	if ctype != "application/json" {
		t.Fatalf("Content-Type 应为 application/json: %q", ctype)
	}
	var body map[string]any
	if err := json.Unmarshal([]byte(bodyRaw), &body); err != nil {
		t.Fatalf("phone 请求体不是合法 JSON: %v", err)
	}
	to, _ := body["to"].([]any)
	if len(to) != 2 || to[0] != "13800000000" || to[1] != "13900000001" {
		t.Fatalf("to 应为清洗后号码数组（空格已 trim）: %v", body["to"])
	}
	if body["content"] != "[CRITICAL] 策略命中: 规则 x" {
		t.Fatalf("content 格式不符: %v", body["content"])
	}
	if body["severity"] != "CRITICAL" || body["source"] != "policy_hit" || body["trace_id"] != "trace-phone-1" {
		t.Fatalf("顶层字段不符: %v", body)
	}
	if body["sign_name"] != "AgenticX告警" || body["template_code"] != "VOICE_TEST_001" {
		t.Fatalf("sign_name/template_code 应透传: %v", body)
	}
	tp, _ := body["template_params"].(map[string]any)
	if tp["title"] != "策略命中" || tp["tenant_id"] != "tenant-1" {
		t.Fatalf("template_params 不符: %v", tp)
	}

	waitFor(t, 3*time.Second, func() bool { return findAlertDispatch(t, auditDir, "sent") != nil }, "phone sent 落审计")
	ev := findAlertDispatch(t, auditDir, "sent")
	if ev == nil || ev.AlertDispatch == nil || len(ev.AlertDispatch.Channels) != 1 {
		t.Fatalf("phone 审计事件不完整: %+v", ev)
	}
	ch := ev.AlertDispatch.Channels[0]
	sum := sha256.Sum256([]byte(server.URL))
	wantDigest := hex.EncodeToString(sum[:])[:12]
	if ch.Type != "phone" || ch.Outcome != "sent" || ch.URLDigest != wantDigest {
		t.Fatalf("outcome 应为 phone/sent 且摘要按 endpoint 计算: %+v want %s", ch, wantDigest)
	}
	if strings.Contains(smsAuditRaw(t, auditDir), syntheticPhoneValue) {
		t.Fatal("审计文件不得出现电话令牌")
	}
}

// --- ED-107 电话：非 2xx → failed，上游不回显令牌 ---

func TestDispatchPhoneNon2xxRecordsFailedWithoutTokenEcho(t *testing.T) {
	hook, server := startSMSCapture(t, http.StatusInternalServerError)
	t.Setenv("AGX_TEST_PHONE_TOKEN", syntheticPhoneValue)
	auditDir := t.TempDir()
	writer := audit.NewFileWriter(auditDir)
	cfgPath := filepath.Join(t.TempDir(), "alert-channels.json")
	writeConfig(t, cfgPath, map[string]TenantAlertConfig{
		"tenant-1": {Channels: []ChannelConfig{phoneTestChannel(server.URL)}},
	})
	d, _ := newTestDispatcher(t, cfgPath, writer)

	d.Dispatch(Alert{
		TenantID: "tenant-1", Source: "policy_hit", Severity: "HIGH",
		Title: "失败例", Summary: "s", DedupKey: "phone-fail-1",
	})
	waitFor(t, 3*time.Second, func() bool { return hook.count() == 1 }, "500 捕获服务收到请求")
	waitFor(t, 3*time.Second, func() bool { return findAlertDispatch(t, auditDir, "failed") != nil }, "phone failed 落审计")
	ev := findAlertDispatch(t, auditDir, "failed")
	if ev == nil || ev.AlertDispatch == nil || len(ev.AlertDispatch.Channels) != 1 {
		t.Fatalf("failed 审计事件不完整: %+v", ev)
	}
	if ch := ev.AlertDispatch.Channels[0]; ch.Type != "phone" || ch.Outcome != "failed" {
		t.Fatalf("outcome 应为 phone/failed: %+v", ch)
	}
	if strings.Contains(smsAuditRaw(t, auditDir), syntheticPhoneValue) {
		t.Fatal("失败回执不得回显电话令牌")
	}
}

// --- ED-107 电话：令牌环境变量为空 → 发送前失败，上游零请求 ---

func TestDispatchPhoneMissingTokenEnvFailsWithoutRequest(t *testing.T) {
	hook, server := startSMSCapture(t, http.StatusOK)
	t.Setenv("AGX_TEST_PHONE_TOKEN", "") // AuthTokenEnv 已配置但值为空
	auditDir := t.TempDir()
	writer := audit.NewFileWriter(auditDir)
	cfgPath := filepath.Join(t.TempDir(), "alert-channels.json")
	writeConfig(t, cfgPath, map[string]TenantAlertConfig{
		"tenant-1": {Channels: []ChannelConfig{phoneTestChannel(server.URL)}},
	})
	d, _ := newTestDispatcher(t, cfgPath, writer)

	d.Dispatch(Alert{
		TenantID: "tenant-1", Source: "policy_hit", Severity: "HIGH",
		Title: "无令牌例", Summary: "s", DedupKey: "phone-notoken-1",
	})
	waitFor(t, 3*time.Second, func() bool { return findAlertDispatch(t, auditDir, "failed") != nil }, "无令牌 failed 落审计")
	if got := hook.count(); got != 0 {
		t.Fatalf("令牌环境变量为空时不得发出请求，实际 %d 次", got)
	}
}

// --- ED-107 电话：直写配置缺 recipients → 发送前失败，上游零请求 ---

func TestDispatchPhoneMissingRecipientsFailsWithoutRequest(t *testing.T) {
	hook, server := startSMSCapture(t, http.StatusOK)
	t.Setenv("AGX_TEST_PHONE_TOKEN", syntheticPhoneValue)
	auditDir := t.TempDir()
	writer := audit.NewFileWriter(auditDir)
	cfgPath := filepath.Join(t.TempDir(), "alert-channels.json")
	ch := phoneTestChannel(server.URL)
	ch.Recipients = nil // 绕过 admin store 直写配置文件时的残缺形态
	writeConfig(t, cfgPath, map[string]TenantAlertConfig{
		"tenant-1": {Channels: []ChannelConfig{ch}},
	})
	d, _ := newTestDispatcher(t, cfgPath, writer)

	d.Dispatch(Alert{
		TenantID: "tenant-1", Source: "policy_hit", Severity: "HIGH",
		Title: "无收件人例", Summary: "s", DedupKey: "phone-norecip-1",
	})
	waitFor(t, 3*time.Second, func() bool { return findAlertDispatch(t, auditDir, "failed") != nil }, "无收件人 failed 落审计")
	if got := hook.count(); got != 0 {
		t.Fatalf("recipients 为空时不得发出请求，实际 %d 次", got)
	}
}

// --- ED-107 电话：限流继承（RateLimitPerMinute=1 时第二条 rate_limited） ---

func TestDispatchPhoneRateLimitedInherited(t *testing.T) {
	hook, server := startSMSCapture(t, http.StatusOK)
	t.Setenv("AGX_TEST_PHONE_TOKEN", syntheticPhoneValue)
	auditDir := t.TempDir()
	writer := audit.NewFileWriter(auditDir)
	cfgPath := filepath.Join(t.TempDir(), "alert-channels.json")
	writeConfig(t, cfgPath, map[string]TenantAlertConfig{
		"tenant-1": {
			Channels:           []ChannelConfig{phoneTestChannel(server.URL)},
			RateLimitPerMinute: 1,
		},
	})
	d, _ := newTestDispatcher(t, cfgPath, writer)

	for i := 0; i < 2; i++ {
		d.Dispatch(Alert{
			TenantID: "tenant-1", Source: "policy_hit", Severity: "HIGH",
			Title: fmt.Sprintf("限流例 %d", i), Summary: "s",
			DedupKey: fmt.Sprintf("phone-rl-%d", i),
		})
	}
	waitFor(t, 3*time.Second, func() bool { return hook.count() == 1 }, "限流后仅 1 条送达语音网关")
	waitFor(t, 3*time.Second, func() bool { return findAlertDispatch(t, auditDir, "rate_limited") != nil }, "rate_limited 落审计")
	ev := findAlertDispatch(t, auditDir, "rate_limited")
	if ev == nil || ev.AlertDispatch == nil {
		t.Fatalf("rate_limited 审计事件不完整: %+v", ev)
	}
	found := false
	for _, ch := range ev.AlertDispatch.Channels {
		if ch.Type == "phone" && ch.Outcome == "rate_limited" {
			found = true
		}
	}
	if !found {
		t.Fatalf("应有 phone/rate_limited outcome: %+v", ev.AlertDispatch.Channels)
	}
}
