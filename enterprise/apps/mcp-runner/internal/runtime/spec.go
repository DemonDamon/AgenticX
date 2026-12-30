package runtime

import (
	"fmt"
	"strings"

	"github.com/agenticx/enterprise/mcp-runner/internal/source"
)

const (
	defaultUser        = "65532:65532"
	defaultMemoryBytes = int64(268435456)
	defaultNanoCPUs    = int64(500000000)
	defaultPidsLimit   = int64(128)
	maxMemoryBytes     = int64(536870912)
	maxNanoCPUs        = int64(1000000000)
	metadataIPv4       = "169.254.169.254"
	workMountTarget    = "/work"
)

// Limits 是运行器允许的资源上限。
type Limits struct {
	DefaultMemoryBytes int64
	DefaultNanoCPUs    int64
	MaxMemoryBytes     int64
	MaxNanoCPUs        int64
}

func DefaultLimits() Limits {
	return Limits{
		DefaultMemoryBytes: defaultMemoryBytes,
		DefaultNanoCPUs:    defaultNanoCPUs,
		MaxMemoryBytes:     maxMemoryBytes,
		MaxNanoCPUs:        maxNanoCPUs,
	}
}

// LaunchConfig 是 JSON 启动配置。
type LaunchConfig struct {
	Image   string   `json:"image"`
	Command string   `json:"command"`
	Args    []string `json:"args"`
}

// DeployRequest 是创建实例的输入。MemoryBytes/NanoCPUs 为 0 表示使用默认值；负值非法。
type DeployRequest struct {
	Name         string            `json:"name"`
	Image        string            `json:"image"`
	Launch       *LaunchConfig     `json:"launch"`
	Env          map[string]string `json:"env"`
	MemoryBytes  int64             `json:"memory_bytes"`
	NanoCPUs     int64             `json:"nano_cpus"`
	WritableWork bool              `json:"writable_work"`
	EgressAllow  []string          `json:"egress_allow"`
	NetworkMode  string            `json:"network_mode"`
	ExtraHosts   []string          `json:"extra_hosts"`
	InstanceID   string            `json:"-"`
}

// Bind 是一块额外挂载。
type Bind struct {
	Source string
	Target string
}

// ContainerSpec 是交给执行器的容器约束。
type ContainerSpec struct {
	InstanceID     string
	Name           string
	Image          string
	Command        string
	Args           []string
	User           string
	ReadonlyRootfs bool
	MemoryBytes    int64
	NanoCPUs       int64
	PidsLimit      int64
	NetworkMode    string
	Privileged     bool
	CapDrop        []string
	SecurityOpt    []string
	Binds          []Bind
	Env            map[string]string
	ExtraHosts     []string
}

// InstanceStatus 是执行器看到的运行状态。
type InstanceStatus struct {
	RuntimeID string
	Running   bool
}

func imageOf(req DeployRequest) string {
	if req.Launch != nil && strings.TrimSpace(req.Launch.Image) != "" {
		return strings.TrimSpace(req.Launch.Image)
	}
	return strings.TrimSpace(req.Image)
}

// BuildSpec 生成强制安全约束的容器规格。
func BuildSpec(req DeployRequest, limits Limits) (ContainerSpec, error) {
	if limits.MaxMemoryBytes == 0 {
		limits = DefaultLimits()
	}
	image := imageOf(req)
	if image == "" {
		return ContainerSpec{}, fmt.Errorf("mcp-runner:image_required")
	}
	if req.Launch != nil && strings.TrimSpace(req.Image) != "" && strings.TrimSpace(req.Launch.Image) != "" && strings.TrimSpace(req.Image) != strings.TrimSpace(req.Launch.Image) {
		return ContainerSpec{}, fmt.Errorf("mcp-runner:image_mismatch")
	}
	name := strings.TrimSpace(req.Name)
	if name == "" {
		return ContainerSpec{}, fmt.Errorf("mcp-runner:name_required")
	}
	if req.NetworkMode == "host" {
		return ContainerSpec{}, fmt.Errorf("mcp-runner:network_denied")
	}
	for _, host := range req.ExtraHosts {
		if strings.Contains(host, metadataIPv4) {
			return ContainerSpec{}, fmt.Errorf("mcp-runner:metadata_denied")
		}
	}
	mem := req.MemoryBytes
	if mem == 0 {
		mem = limits.DefaultMemoryBytes
	}
	cpu := req.NanoCPUs
	if cpu == 0 {
		cpu = limits.DefaultNanoCPUs
	}
	if mem <= 0 || mem > limits.MaxMemoryBytes {
		return ContainerSpec{}, fmt.Errorf("mcp-runner:memory_limit")
	}
	if cpu <= 0 || cpu > limits.MaxNanoCPUs {
		return ContainerSpec{}, fmt.Errorf("mcp-runner:cpu_limit")
	}
	command := ""
	var args []string
	if req.Launch != nil {
		command = strings.TrimSpace(req.Launch.Command)
		if command != "" {
			if err := source.AllowCommand(command); err != nil {
				return ContainerSpec{}, err
			}
		}
		args = append([]string{}, req.Launch.Args...)
	}
	id := strings.TrimSpace(req.InstanceID)
	specName := "mcp-" + name
	if id != "" {
		specName = "mcp-" + id
	}
	network := "none"
	if len(req.EgressAllow) > 0 && strings.TrimSpace(req.NetworkMode) != "" && req.NetworkMode != "none" {
		network = req.NetworkMode
	}
	env := map[string]string{}
	for k, v := range req.Env {
		env[k] = v
	}
	spec := ContainerSpec{
		InstanceID:     id,
		Name:           specName,
		Image:          image,
		Command:        command,
		Args:           args,
		User:           defaultUser,
		ReadonlyRootfs: true,
		MemoryBytes:    mem,
		NanoCPUs:       cpu,
		PidsLimit:      defaultPidsLimit,
		NetworkMode:    network,
		Privileged:     false,
		CapDrop:        []string{"ALL"},
		SecurityOpt:    []string{"no-new-privileges:true"},
		Env:            env,
	}
	if req.WritableWork {
		vol := "mcp-work-" + name
		if id != "" {
			vol = "mcp-work-" + id
		}
		spec.Binds = []Bind{{Source: vol, Target: workMountTarget}}
	}
	return spec, nil
}
