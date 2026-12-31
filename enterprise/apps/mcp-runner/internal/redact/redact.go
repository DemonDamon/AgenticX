package redact

import "strings"

// Lines 把密钥原文替换成 ***。空密钥跳过。
func Lines(lines []string, secrets []string) []string {
	out := make([]string, 0, len(lines))
	for _, line := range lines {
		out = append(out, Text(line, secrets))
	}
	return out
}

func Text(text string, secrets []string) string {
	for _, secret := range secrets {
		if secret == "" {
			continue
		}
		text = strings.ReplaceAll(text, secret, "***")
	}
	return text
}

func Values(env map[string]string) []string {
	out := make([]string, 0, len(env))
	for _, v := range env {
		if v != "" {
			out = append(out, v)
		}
	}
	return out
}
