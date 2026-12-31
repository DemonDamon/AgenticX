package modelaccess

import "testing"

func TestAllowedMatching(t *testing.T) {
	cases := []struct {
		name      string
		allowed   []string
		requested string
		want      bool
	}{
		{"exact", []string{"gpt-4o"}, "gpt-4o", true},
		{"provider entry matches bare request", []string{"openai/gpt-4o"}, "gpt-4o", true},
		{"bare entry matches provider request", []string{"gpt-4o"}, "openai/gpt-4o", true},
		{"provider entry matches provider request", []string{"openai/gpt-4o"}, "openai/gpt-4o", true},
		{"virtual bare name", []string{"coding-fast"}, "coding-fast", true},
		{"different model denied", []string{"gpt-4o"}, "gpt-4o-mini", false},
		{"case sensitive", []string{"GPT-4o"}, "gpt-4o", false},
		{"empty entry ignored", []string{"", "  "}, "gpt-4o", false},
		{"trimmed entry", []string{"  gpt-4o "}, "gpt-4o", true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := Allowed(tc.allowed, tc.requested); got != tc.want {
				t.Fatalf("Allowed(%q, %q) = %v, want %v", tc.allowed, tc.requested, got, tc.want)
			}
		})
	}
}

func TestAllowedUnrestrictedWhenEmpty(t *testing.T) {
	if !Allowed(nil, "anything") {
		t.Fatal("nil allowed list must be unrestricted")
	}
	if !Allowed([]string{}, "anything") {
		t.Fatal("empty allowed list must be unrestricted")
	}
}

func TestModeFromEnv(t *testing.T) {
	cases := map[string]Mode{
		"":        ModeObserve,
		"enforce": ModeEnforce,
		"ENFORCE": ModeEnforce,
		"off":     ModeOff,
		"observe": ModeObserve,
		"garbage": ModeObserve,
	}
	for raw, want := range cases {
		t.Setenv("GATEWAY_MODEL_ACCESS_MODE", raw)
		if got := ModeFromEnv(); got != want {
			t.Fatalf("ModeFromEnv(%q) = %q, want %q", raw, got, want)
		}
	}
}
