package a2a

import "strings"

const ProtocolVersion = "1.0"

// ParseVersion returns Major.Minor. Empty header and query become 0.3.
func ParseVersion(header, query string) string {
	raw := strings.TrimSpace(header)
	if raw == "" {
		raw = strings.TrimSpace(query)
	}
	if raw == "" {
		return "0.3"
	}
	parts := strings.Split(raw, ".")
	if len(parts) >= 2 && isDigits(parts[0]) && isDigits(parts[1]) {
		return trimLeadingZeros(parts[0]) + "." + trimLeadingZeros(parts[1])
	}
	if raw == "1" {
		return "1.0"
	}
	return raw
}

// CheckVersion accepts only 1.0.
func CheckVersion(header, query string) (string, bool) {
	got := ParseVersion(header, query)
	return got, got == ProtocolVersion
}

func isDigits(s string) bool {
	if s == "" {
		return false
	}
	for _, r := range s {
		if r < '0' || r > '9' {
			return false
		}
	}
	return true
}

func trimLeadingZeros(s string) string {
	s = strings.TrimLeft(s, "0")
	if s == "" {
		return "0"
	}
	return s
}
