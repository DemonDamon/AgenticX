package runtime

import (
	"context"
	"io"
)

// Executor 创建并管理隔离工作负载。单测必须注入假执行器。
type Executor interface {
	Create(ctx context.Context, spec ContainerSpec) (runtimeID string, err error)
	Start(ctx context.Context, runtimeID string) error
	Stop(ctx context.Context, runtimeID string) error
	Inspect(ctx context.Context, runtimeID string) (InstanceStatus, error)
	Logs(ctx context.Context, runtimeID string) ([]string, error)
	AttachStdio(ctx context.Context, runtimeID string) (io.ReadWriteCloser, error)
}
