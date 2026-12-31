package runtime

// ClusterPod 生成与 ContainerSpec 同等约束的集群 Pod 字段，供清单与测试核对。
func ClusterPod(spec ContainerSpec) map[string]any {
	security := map[string]any{
		"runAsNonRoot":             true,
		"runAsUser":                65532,
		"readOnlyRootFilesystem":   spec.ReadonlyRootfs,
		"allowPrivilegeEscalation": false,
		"capabilities":             map[string]any{"drop": []string{"ALL"}},
	}
	container := map[string]any{
		"name":            spec.Name,
		"image":           spec.Image,
		"securityContext": security,
		"resources": map[string]any{
			"limits": map[string]any{
				"memory": spec.MemoryBytes,
				"cpu":    formatCPUs(spec.NanoCPUs),
			},
		},
	}
	if spec.Command != "" {
		container["command"] = append([]string{spec.Command}, spec.Args...)
	}
	return map[string]any{
		"metadata": map[string]any{"name": spec.Name},
		"spec": map[string]any{
			"hostNetwork":                  spec.NetworkMode == "host",
			"automountServiceAccountToken": false,
			"containers":                   []map[string]any{container},
		},
	}
}
