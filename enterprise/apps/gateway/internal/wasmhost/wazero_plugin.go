package wasmhost

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"os"
	"strings"
	"sync"

	"github.com/tetratelabs/wazero"
	"github.com/tetratelabs/wazero/api"
)

const failClosedBody = `{"code":"50301","message":"plugin failed"}`

// ExternalPlugin executes an ABI v1 guest module.
type ExternalPlugin struct {
	manifest   Manifest
	runtime    wazero.Runtime
	compiled   wazero.CompiledModule
	module     api.Module
	mu         sync.Mutex
	failPolicy string
	instance   uint64
}

func loadExternalPlugin(m Manifest) (Plugin, error) {
	path := m.WasmBinaryPath()
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("wasm binary missing: %s", path)
	}
	if err := verifySHA256(m.Wasm.SHA256, raw); err != nil {
		return nil, err
	}
	ctx := context.Background()
	rt := wazero.NewRuntimeWithConfig(ctx, wazero.NewRuntimeConfig().
		WithCloseOnContextDone(true).
		WithMemoryLimitPages(m.memoryLimitPages()))
	compiled, err := rt.CompileModule(ctx, raw)
	if err != nil {
		_ = rt.Close(ctx)
		return nil, fmt.Errorf("plugin %q: compile failed: %w", m.Name, err)
	}
	if imports := compiled.ImportedFunctions(); len(imports) > 0 {
		_ = compiled.Close(ctx)
		_ = rt.Close(ctx)
		return nil, fmt.Errorf("plugin %q: host imports are not allowed", m.Name)
	}
	if err := checkABIExports(compiled); err != nil {
		_ = compiled.Close(ctx)
		_ = rt.Close(ctx)
		return nil, fmt.Errorf("plugin %q: %w", m.Name, err)
	}
	plug := &ExternalPlugin{
		manifest:   m,
		runtime:    rt,
		compiled:   compiled,
		failPolicy: m.resolvedFailPolicy(),
	}
	if err := plug.instantiateLocked(ctx); err != nil {
		_ = plug.Close()
		return nil, fmt.Errorf("plugin %q: instantiate failed: %w", m.Name, err)
	}
	return plug, nil
}

func verifySHA256(declared string, raw []byte) error {
	declared = strings.TrimSpace(declared)
	if declared == "" {
		return nil
	}
	if len(declared) != 64 {
		return fmt.Errorf("invalid sha256")
	}
	if _, err := hex.DecodeString(declared); err != nil {
		return fmt.Errorf("invalid sha256")
	}
	sum := sha256.Sum256(raw)
	got := hex.EncodeToString(sum[:])
	if !strings.EqualFold(got, declared) {
		return fmt.Errorf("sha256 mismatch")
	}
	return nil
}

func checkABIExports(compiled wazero.CompiledModule) error {
	mems := compiled.ExportedMemories()
	if _, ok := mems[exportMemory]; !ok {
		return fmt.Errorf("missing export %s", exportMemory)
	}
	exports := compiled.ExportedFunctions()
	required := []string{
		exportRequestHeaders,
		exportRequestBody,
		exportResponseHeaders,
		exportResponseBody,
		exportStreamChunk,
	}
	for _, name := range required {
		fn, ok := exports[name]
		if !ok {
			return fmt.Errorf("missing export %s", name)
		}
		if err := expectSignature(fn, []api.ValueType{api.ValueTypeI32, api.ValueTypeI32}, []api.ValueType{api.ValueTypeI32}); err != nil {
			return fmt.Errorf("export %s: %w", name, err)
		}
	}
	if fn, ok := exports[exportABIVersion]; ok {
		if err := expectSignature(fn, nil, []api.ValueType{api.ValueTypeI32}); err != nil {
			return fmt.Errorf("export %s: %w", exportABIVersion, err)
		}
	}
	if fn, ok := exports[exportAlloc]; ok {
		if err := expectSignature(fn, []api.ValueType{api.ValueTypeI32}, []api.ValueType{api.ValueTypeI32}); err != nil {
			return fmt.Errorf("export %s: %w", exportAlloc, err)
		}
	}
	return nil
}

func expectSignature(fn api.FunctionDefinition, params, results []api.ValueType) error {
	gotParams := fn.ParamTypes()
	gotResults := fn.ResultTypes()
	if len(gotParams) != len(params) || len(gotResults) != len(results) {
		return fmt.Errorf("unexpected signature")
	}
	for i := range params {
		if gotParams[i] != params[i] {
			return fmt.Errorf("unexpected signature")
		}
	}
	for i := range results {
		if gotResults[i] != results[i] {
			return fmt.Errorf("unexpected signature")
		}
	}
	return nil
}

func (p *ExternalPlugin) Name() string { return p.manifest.Name }

func (p *ExternalPlugin) Start(_ map[string]any) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	ctx := context.Background()
	if p.module == nil || p.module.IsClosed() {
		if err := p.instantiateLocked(ctx); err != nil {
			return err
		}
	}
	if fn := p.module.ExportedFunction(exportABIVersion); fn != nil {
		callCtx, cancel := context.WithTimeout(ctx, p.manifest.hookTimeout())
		defer cancel()
		results, err := fn.Call(callCtx)
		if err != nil {
			return fmt.Errorf("agx_abi_version failed: %w", err)
		}
		if len(results) != 1 || api.DecodeU32(results[0]) != ABIVersion {
			return fmt.Errorf("agx_abi_version must return %d", ABIVersion)
		}
	}
	return nil
}

func (p *ExternalPlugin) instantiateLocked(ctx context.Context) error {
	p.instance++
	name := fmt.Sprintf("%s-%d", sanitizeModuleName(p.manifest.Name), p.instance)
	mod, err := p.runtime.InstantiateModule(ctx, p.compiled, wazero.NewModuleConfig().
		WithName(name).
		WithStartFunctions())
	if err != nil {
		return err
	}
	if mod.ExportedMemory(exportMemory) == nil {
		_ = mod.Close(ctx)
		return fmt.Errorf("missing export %s", exportMemory)
	}
	p.module = mod
	return nil
}

func sanitizeModuleName(name string) string {
	name = strings.TrimSpace(name)
	if name == "" {
		return "plugin"
	}
	var b strings.Builder
	for _, r := range name {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '_' || r == '-' {
			b.WriteRune(r)
			continue
		}
		b.WriteByte('_')
	}
	return b.String()
}

func (p *ExternalPlugin) OnRequestHeaders(ctx *HookContext) (Action, error) {
	action, _, err := p.invoke(ctx, hookIDRequestHeaders, exportRequestHeaders, nil, false, false)
	return action, err
}

func (p *ExternalPlugin) OnRequestBody(ctx *HookContext, body []byte, endOfStream bool) (Action, error) {
	action, _, err := p.invoke(ctx, hookIDRequestBody, exportRequestBody, body, endOfStream, false)
	return action, err
}

func (p *ExternalPlugin) OnResponseHeaders(ctx *HookContext) (Action, error) {
	action, _, err := p.invoke(ctx, hookIDResponseHeaders, exportResponseHeaders, nil, false, false)
	return action, err
}

func (p *ExternalPlugin) OnResponseBody(ctx *HookContext, body []byte, endOfStream bool) (Action, []byte, error) {
	return p.invoke(ctx, hookIDResponseBody, exportResponseBody, body, endOfStream, true)
}

func (p *ExternalPlugin) OnStreamChunk(ctx *HookContext, chunk []byte) (Action, []byte, error) {
	return p.invoke(ctx, hookIDStreamChunk, exportStreamChunk, chunk, false, true)
}

func (p *ExternalPlugin) Close() error {
	p.mu.Lock()
	defer p.mu.Unlock()
	ctx := context.Background()
	if p.module != nil {
		_ = p.module.Close(ctx)
		p.module = nil
	}
	if p.compiled != nil {
		_ = p.compiled.Close(ctx)
		p.compiled = nil
	}
	if p.runtime != nil {
		_ = p.runtime.Close(ctx)
		p.runtime = nil
	}
	return nil
}

func (p *ExternalPlugin) invoke(hookCtx *HookContext, hookID uint32, export string, body []byte, eos bool, returnsBody bool) (Action, []byte, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	action, out, err := p.invokeLocked(hookCtx, hookID, export, body, eos, returnsBody)
	if err != nil {
		return p.handleFailure(hookCtx, body, returnsBody, err)
	}
	if hookCtx != nil {
		hookCtx.record(p.Name())
	}
	return action, out, nil
}

func (p *ExternalPlugin) invokeLocked(hookCtx *HookContext, hookID uint32, export string, body []byte, eos bool, returnsBody bool) (Action, []byte, error) {
	ctx := context.Background()
	if p.module == nil || p.module.IsClosed() {
		if err := p.instantiateLocked(ctx); err != nil {
			return ActionContinue, body, err
		}
	}
	flags := uint32(0)
	if eos {
		flags = 1
	}
	in := hookInput{HookID: hookID, Flags: flags, Body: body}
	if hookCtx != nil {
		in.TenantID = hookCtx.TenantID
		in.UserID = hookCtx.UserID
		in.Route = hookCtx.Route
		in.Method = hookCtx.Method
		in.ClientIP = hookCtx.ClientIP
		in.Headers = hookCtx.Headers
		in.Properties = hookCtx.Properties
	}
	payload, err := encodeHookInput(in)
	if err != nil {
		return ActionContinue, body, err
	}
	mem := p.module.Memory()
	if mem == nil {
		return ActionContinue, body, fmt.Errorf("guest memory missing")
	}
	inPtr, err := p.placeInput(ctx, mem, payload)
	if err != nil {
		return ActionContinue, body, err
	}
	fn := p.module.ExportedFunction(export)
	if fn == nil {
		return ActionContinue, body, fmt.Errorf("missing export %s", export)
	}
	callCtx, cancel := context.WithTimeout(ctx, p.manifest.hookTimeout())
	defer cancel()
	results, err := fn.Call(callCtx, api.EncodeU32(inPtr), api.EncodeU32(uint32(len(payload))))
	if err != nil {
		return ActionContinue, body, err
	}
	if len(results) != 1 {
		return ActionContinue, body, fmt.Errorf("malformed return")
	}
	ret := api.DecodeU32(results[0])
	if ret != 0 && ret != 1 {
		return ActionContinue, body, fmt.Errorf("malformed return %d", ret)
	}
	mem = p.module.Memory()
	out, err := p.readOutput(mem)
	if err != nil {
		return ActionContinue, body, err
	}
	action := ActionContinue
	if ret == 1 {
		action = ActionStop
	}
	nextBody := body
	if out != nil {
		p.applyOutput(hookCtx, action, out)
		if returnsBody && out.BodyFlag == 1 {
			nextBody = out.Body
		}
	}
	if action == ActionStop && hookCtx != nil && hookCtx.StopStatus == 0 {
		hookCtx.StopStatus = 403
	}
	return action, nextBody, nil
}

func (p *ExternalPlugin) placeInput(ctx context.Context, mem api.Memory, payload []byte) (uint32, error) {
	if alloc := p.module.ExportedFunction(exportAlloc); alloc != nil {
		results, err := alloc.Call(ctx, api.EncodeU32(uint32(len(payload))))
		if err != nil {
			return 0, err
		}
		if len(results) != 1 {
			return 0, fmt.Errorf("agx_alloc malformed return")
		}
		ptr := api.DecodeU32(results[0])
		if ptr == 0 {
			return 0, fmt.Errorf("agx_alloc failed")
		}
		if err := p.ensureMemory(mem, ptr+uint32(len(payload))); err != nil {
			return 0, err
		}
		if !mem.Write(ptr, payload) {
			return 0, fmt.Errorf("failed to write guest input")
		}
		return ptr, nil
	}
	need := uint32(defaultInputOffset + len(payload))
	if err := p.ensureMemory(mem, need); err != nil {
		return 0, err
	}
	if !mem.Write(defaultInputOffset, payload) {
		return 0, fmt.Errorf("failed to write guest input")
	}
	return defaultInputOffset, nil
}

func (p *ExternalPlugin) ensureMemory(mem api.Memory, need uint32) error {
	if mem.Size() >= need {
		return nil
	}
	missing := need - mem.Size()
	pages := (missing + 65535) / 65536
	if pages == 0 {
		pages = 1
	}
	if _, ok := mem.Grow(pages); !ok {
		return fmt.Errorf("guest memory limit exceeded")
	}
	if mem.Size() < need {
		return fmt.Errorf("guest memory limit exceeded")
	}
	return nil
}

func (p *ExternalPlugin) readOutput(mem api.Memory) (*hookOutput, error) {
	if mem == nil {
		return nil, fmt.Errorf("guest memory missing")
	}
	ptr, ok := mem.ReadUint32Le(outputPtrOffset)
	if !ok {
		return nil, fmt.Errorf("malformed output descriptor")
	}
	n, ok := mem.ReadUint32Le(outputLenOffset)
	if !ok {
		return nil, fmt.Errorf("malformed output descriptor")
	}
	if n == 0 {
		return nil, nil
	}
	raw, ok := mem.Read(ptr, n)
	if !ok {
		return nil, fmt.Errorf("malformed output block")
	}
	decoded, err := decodeHookOutput(raw)
	if err != nil {
		return nil, err
	}
	return &decoded, nil
}

func (p *ExternalPlugin) applyOutput(ctx *HookContext, action Action, out *hookOutput) {
	if ctx == nil || out == nil {
		return
	}
	if len(out.Headers) > 0 {
		if ctx.Headers == nil {
			ctx.Headers = map[string]string{}
		}
		for k, v := range out.Headers {
			ctx.Headers[k] = v
		}
	}
	if len(out.Properties) > 0 {
		if ctx.Properties == nil {
			ctx.Properties = map[string]string{}
		}
		for k, v := range out.Properties {
			ctx.Properties[k] = v
		}
	}
	if action == ActionStop {
		if out.StopStatus > 0 {
			ctx.StopStatus = int(out.StopStatus)
		}
		if len(out.StopBody) > 0 {
			ctx.StopBody = append([]byte(nil), out.StopBody...)
		}
	}
}

func (p *ExternalPlugin) handleFailure(ctx *HookContext, body []byte, returnsBody bool, cause error) (Action, []byte, error) {
	if p.failPolicy == failPolicyClosed {
		if returnsBody {
			return ActionContinue, body, fmt.Errorf("plugin %q failed: %w", p.Name(), cause)
		}
		if ctx != nil {
			ctx.StopStatus = 503
			ctx.StopBody = []byte(failClosedBody)
		}
		return ActionStop, body, nil
	}
	return ActionContinue, body, nil
}
