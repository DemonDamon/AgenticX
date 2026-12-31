package source

import (
	"fmt"
	"strings"
)

const ErrSourceDenied = "mcp-runner:source_denied"

// AllowImage 要求镜像引用匹配管理员配置的前缀之一。允许列表为空时拒绝全部来源。
func AllowImage(ref string, prefixes []string) error {
	ref = strings.TrimSpace(ref)
	if ref == "" || strings.Contains(ref, "://") {
		return fmt.Errorf("%s", ErrSourceDenied)
	}
	if len(prefixes) == 0 {
		return fmt.Errorf("%s", ErrSourceDenied)
	}
	for _, prefix := range prefixes {
		prefix = strings.TrimSpace(prefix)
		if prefix == "" {
			continue
		}
		if strings.HasPrefix(ref, prefix) {
			return nil
		}
	}
	return fmt.Errorf("%s", ErrSourceDenied)
}

// AllowCommand 只接受单一可执行名或绝对路径，拒绝 shell 元字符与上级目录。
func AllowCommand(command string) error {
	command = strings.TrimSpace(command)
	if command == "" {
		return fmt.Errorf("mcp-runner:invalid_command")
	}
	if strings.Contains(command, "..") || strings.ContainsAny(command, " \t\n;&|$`<>(){}[]\\\"'") {
		return fmt.Errorf("mcp-runner:invalid_command")
	}
	return nil
}
