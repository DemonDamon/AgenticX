package a2a

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestGatewayCardPointsToA2AEntry(t *testing.T) {
	card := BuildGatewayCard("https://gw.example")
	raw, err := json.Marshal(card)
	if err != nil {
		t.Fatal(err)
	}
	var parsed map[string]any
	if err := json.Unmarshal(raw, &parsed); err != nil {
		t.Fatal(err)
	}
	ifaces, _ := parsed["supportedInterfaces"].([]any)
	if len(ifaces) == 0 {
		t.Fatalf("missing supportedInterfaces: %s", raw)
	}
	first, _ := ifaces[0].(map[string]any)
	url, _ := first["url"].(string)
	if !strings.HasSuffix(url, "/a2a") {
		t.Fatalf("url = %q, want suffix /a2a", url)
	}
	if first["protocolVersion"] != "1.0" {
		t.Fatalf("protocolVersion = %v", first["protocolVersion"])
	}
}

func TestPublicCardOmitsSecretsAndPrompt(t *testing.T) {
	card := BuildPublicCard("https://gw.example", AgentRecord{
		ID:            "AGT1",
		Slug:          "helper",
		DisplayName:   "Helper",
		Description:   "Answers questions",
		SystemPrompt:  "SYSTEM_PROMPT_SECRET_VALUE",
		LatestVersion: 3,
		CapabilityIDs: []string{"skill:search"},
		InternalURL:   "http://127.0.0.1:8092/internal",
	})
	raw, err := json.Marshal(SanitizeCard(card))
	if err != nil {
		t.Fatal(err)
	}
	text := string(raw)
	for _, banned := range []string{"SYSTEM_PROMPT_SECRET_VALUE", "system_prompt", "systemPrompt", "127.0.0.1", "localhost"} {
		if strings.Contains(strings.ToLower(text), strings.ToLower(banned)) {
			t.Fatalf("public card leaked %q: %s", banned, text)
		}
	}
	if !strings.Contains(text, "/a2a/helper") {
		t.Fatalf("public card should point at gateway slug path: %s", text)
	}
}
