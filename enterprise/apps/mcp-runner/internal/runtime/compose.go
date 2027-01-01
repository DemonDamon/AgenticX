package runtime

import (
	"context"
	"fmt"
	"io"
	"os/exec"
	"strconv"
	"strings"
)

// ComposeArgs 把规格译成容器创建参数，供断言与生产执行器共用。
func ComposeArgs(spec ContainerSpec) []string {
	args := []string{
		"create",
		"--name", spec.Name,
		"--user", spec.User,
		"--memory", strconv.FormatInt(spec.MemoryBytes, 10),
		"--cpus", formatCPUs(spec.NanoCPUs),
		"--pids-limit", strconv.FormatInt(spec.PidsLimit, 10),
		"--network", spec.NetworkMode,
		"--cap-drop", "ALL",
		"--security-opt", "no-new-privileges:true",
		"--interactive",
	}
	if spec.ReadonlyRootfs {
		args = append(args, "--read-only")
	}
	for _, bind := range spec.Binds {
		args = append(args, "--mount", "type=volume,src="+bind.Source+",dst="+bind.Target)
	}
	for k, v := range spec.Env {
		args = append(args, "--env", k+"="+v)
	}
	args = append(args, spec.Image)
	if spec.Command != "" {
		args = append(args, spec.Command)
		args = append(args, spec.Args...)
	}
	return args
}

func formatCPUs(nano int64) string {
	return strconv.FormatFloat(float64(nano)/1e9, 'f', 3, 64)
}

// ComposeExecutor 通过本机容器命令创建工作负载。单测不得构造它。
type ComposeExecutor struct {
	bin string
}

func NewComposeExecutor(bin string) *ComposeExecutor {
	if strings.TrimSpace(bin) == "" {
		bin = "docker"
	}
	return &ComposeExecutor{bin: bin}
}

func (c *ComposeExecutor) Create(ctx context.Context, spec ContainerSpec) (string, error) {
	cmd := exec.CommandContext(ctx, c.bin, ComposeArgs(spec)...)
	out, err := cmd.CombinedOutput()
	if err != nil {
		return "", fmt.Errorf("mcp-runner:create_failed: %s", strings.TrimSpace(string(out)))
	}
	id := strings.TrimSpace(string(out))
	if id == "" {
		id = spec.Name
	}
	return spec.Name, nil
}

func (c *ComposeExecutor) Start(ctx context.Context, runtimeID string) error {
	return c.run(ctx, "start", runtimeID)
}

func (c *ComposeExecutor) Stop(ctx context.Context, runtimeID string) error {
	return c.run(ctx, "stop", runtimeID)
}

func (c *ComposeExecutor) Inspect(ctx context.Context, runtimeID string) (InstanceStatus, error) {
	cmd := exec.CommandContext(ctx, c.bin, "inspect", "-f", "{{.State.Running}}", runtimeID)
	out, err := cmd.CombinedOutput()
	if err != nil {
		return InstanceStatus{}, fmt.Errorf("mcp-runner:not_found")
	}
	return InstanceStatus{RuntimeID: runtimeID, Running: strings.TrimSpace(string(out)) == "true"}, nil
}

func (c *ComposeExecutor) Logs(ctx context.Context, runtimeID string) ([]string, error) {
	cmd := exec.CommandContext(ctx, c.bin, "logs", runtimeID)
	out, err := cmd.CombinedOutput()
	if err != nil {
		return nil, fmt.Errorf("mcp-runner:not_found")
	}
	text := strings.TrimRight(string(out), "\n")
	if text == "" {
		return []string{}, nil
	}
	return strings.Split(text, "\n"), nil
}

// AttachArgs 把 stdio 附着参数固定下来，供断言与生产执行器共用。
// 附着进程的寿命必须长过单次 HTTP 请求，因此这里不用请求上下文。
func AttachArgs(runtimeID string) []string {
	return []string{"attach", "--sig-proxy=false", "--no-stdin=false", runtimeID}
}

func (c *ComposeExecutor) AttachStdio(_ context.Context, runtimeID string) (io.ReadWriteCloser, error) {
	cmd := exec.Command(c.bin, AttachArgs(runtimeID)...)
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	return &stdioProc{in: stdin, out: stdout, cmd: cmd}, nil
}

func (c *ComposeExecutor) run(ctx context.Context, args ...string) error {
	cmd := exec.CommandContext(ctx, c.bin, args...)
	out, err := cmd.CombinedOutput()
	if err != nil {
		return fmt.Errorf("mcp-runner:engine: %s", strings.TrimSpace(string(out)))
	}
	return nil
}

type stdioProc struct {
	in  io.WriteCloser
	out io.ReadCloser
	cmd *exec.Cmd
}

func (s *stdioProc) Read(p []byte) (int, error)  { return s.out.Read(p) }
func (s *stdioProc) Write(p []byte) (int, error) { return s.in.Write(p) }
func (s *stdioProc) Close() error {
	_ = s.in.Close()
	_ = s.out.Close()
	if s.cmd.Process != nil {
		_ = s.cmd.Process.Kill()
	}
	return s.cmd.Wait()
}
