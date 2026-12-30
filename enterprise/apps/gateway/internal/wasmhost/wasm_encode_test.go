package wasmhost

// 本文件按 WebAssembly 二进制格式直接编码最小模块，供外部插件端到端测试使用。
// 起草时本机没有 wat2wasm / tinygo。Go 工具链虽能编 wasip1，但产物会导入 WASI，
// 与「宿主不给 guest 文件/环境/网络」冲突。因此夹具不经过文本格式或 wasip1，
// 由本编码器写出 magic、version 与 type/import/function/memory/export/code 段。

import (
	"bytes"
	"encoding/binary"
)

const (
	wasmHookRequestHeaders  = "agx_on_request_headers"
	wasmHookRequestBody     = "agx_on_request_body"
	wasmHookResponseHeaders = "agx_on_response_headers"
	wasmHookResponseBody    = "agx_on_response_body"
	wasmHookStreamChunk     = "agx_on_stream_chunk"
)

var wasmAllHooks = []string{
	wasmHookRequestHeaders,
	wasmHookRequestBody,
	wasmHookResponseHeaders,
	wasmHookResponseBody,
	wasmHookStreamChunk,
}

type wasmFixture struct {
	hookBodies map[string][]byte
	omitExport string
	withImport bool
	minPages   uint32
}

func encodeContinueModule() []byte {
	return encodeFixture(wasmFixture{})
}

func encodeFixture(f wasmFixture) []byte {
	if f.minPages == 0 {
		f.minPages = 1
	}
	hooks := make([]string, 0, len(wasmAllHooks))
	for _, name := range wasmAllHooks {
		if name == f.omitExport {
			continue
		}
		hooks = append(hooks, name)
	}

	var types [][]byte
	hookType := uint32(0)
	types = append(types, wasmFuncType([]byte{0x7f, 0x7f}, []byte{0x7f}))
	importType := uint32(0)
	if f.withImport {
		importType = uint32(len(types))
		types = append(types, wasmFuncType(nil, nil))
	}

	var buf bytes.Buffer
	buf.Write([]byte{0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00})
	writeSection(&buf, 1, wasmVec(types))

	if f.withImport {
		var imp bytes.Buffer
		writeU32(&imp, 1)
		writeName(&imp, "env")
		writeName(&imp, "noop")
		imp.WriteByte(0x00)
		writeU32(&imp, importType)
		writeSection(&buf, 2, imp.Bytes())
	}

	var funcs bytes.Buffer
	writeU32(&funcs, uint32(len(hooks)))
	for range hooks {
		writeU32(&funcs, hookType)
	}
	writeSection(&buf, 3, funcs.Bytes())

	var mem bytes.Buffer
	writeU32(&mem, 1)
	mem.WriteByte(0x00)
	writeU32(&mem, f.minPages)
	writeSection(&buf, 5, mem.Bytes())

	var exp bytes.Buffer
	exportCount := uint32(1 + len(hooks))
	writeU32(&exp, exportCount)
	writeName(&exp, "memory")
	exp.WriteByte(0x02)
	writeU32(&exp, 0)
	funcIndex := uint32(0)
	if f.withImport {
		funcIndex = 1
	}
	for i, name := range hooks {
		writeName(&exp, name)
		exp.WriteByte(0x00)
		writeU32(&exp, funcIndex+uint32(i))
	}
	writeSection(&buf, 7, exp.Bytes())

	var code bytes.Buffer
	writeU32(&code, uint32(len(hooks)))
	for _, name := range hooks {
		body := f.hookBodies[name]
		if len(body) == 0 {
			body = []byte{0x41, 0x00, 0x0b} // i32.const 0; end
		}
		writeU32(&code, uint32(len(body)+1))
		code.WriteByte(0x00) // zero local groups
		code.Write(body)
	}
	writeSection(&buf, 10, code.Bytes())
	return buf.Bytes()
}

func wasmFuncType(params, results []byte) []byte {
	var b bytes.Buffer
	b.WriteByte(0x60)
	writeU32(&b, uint32(len(params)))
	b.Write(params)
	writeU32(&b, uint32(len(results)))
	b.Write(results)
	return b.Bytes()
}

func wasmVec(items [][]byte) []byte {
	var b bytes.Buffer
	writeU32(&b, uint32(len(items)))
	for _, item := range items {
		b.Write(item)
	}
	return b.Bytes()
}

func writeSection(buf *bytes.Buffer, id byte, payload []byte) {
	buf.WriteByte(id)
	writeU32(buf, uint32(len(payload)))
	buf.Write(payload)
}

func writeU32(buf *bytes.Buffer, v uint32) {
	var tmp [binary.MaxVarintLen32]byte
	n := binary.PutUvarint(tmp[:], uint64(v))
	buf.Write(tmp[:n])
}

func writeName(buf *bytes.Buffer, name string) {
	writeU32(buf, uint32(len(name)))
	buf.WriteString(name)
}

func wasmI32Const(v int32) []byte {
	out := []byte{0x41}
	return append(out, sleb128(int64(v))...)
}

func sleb128(v int64) []byte {
	var out []byte
	for {
		b := byte(v & 0x7f)
		v >>= 7
		sign := b & 0x40
		done := (v == 0 && sign == 0) || (v == -1 && sign != 0)
		if !done {
			b |= 0x80
		}
		out = append(out, b)
		if done {
			return out
		}
	}
}

func wasmStoreI32(addr int32, value int32) []byte {
	var b bytes.Buffer
	b.Write(wasmI32Const(addr))
	b.Write(wasmI32Const(value))
	b.Write([]byte{0x36, 0x02, 0x00}) // i32.store align=2 offset=0
	return b.Bytes()
}

func wasmStoreBytes(addr int32, data []byte) []byte {
	var b bytes.Buffer
	for i, by := range data {
		b.Write(wasmI32Const(addr + int32(i)))
		b.Write(wasmI32Const(int32(by)))
		b.Write([]byte{0x3a, 0x00, 0x00}) // i32.store8 align=0 offset=0
	}
	return b.Bytes()
}

func wasmReturnWithOutput(action int32, blob []byte) []byte {
	const outPtr int32 = 4096
	var b bytes.Buffer
	b.Write(wasmStoreI32(0, outPtr))
	b.Write(wasmStoreI32(4, int32(len(blob))))
	b.Write(wasmStoreBytes(outPtr, blob))
	b.Write(wasmI32Const(action))
	b.WriteByte(0x0b)
	return b.Bytes()
}

func wasmLoopBody() []byte {
	// loop; br 0; end; i32.const 0; end
	return []byte{0x03, 0x40, 0x0c, 0x00, 0x0b, 0x41, 0x00, 0x0b}
}

func wasmUnreachableBody() []byte {
	return []byte{0x00, 0x0b}
}

func wasmGrowTrapBody() []byte {
	// i32.const 32; memory.grow; i32.const -1; i32.eq; if; unreachable; end; i32.const 0; end
	return []byte{
		0x41, 0x20,
		0x40, 0x00,
		0x41, 0x7f,
		0x46,
		0x04, 0x40,
		0x00,
		0x0b,
		0x41, 0x00,
		0x0b,
	}
}

func wasmMalformedReturnBody() []byte {
	return []byte{0x41, 0xe3, 0x00, 0x0b} // i32.const 99; end  (99 fits in one signed LEB byte)
}

func encodeOutputBlob(stopStatus uint32, stopBody []byte, headers, properties map[string]string, bodyFlag uint32, body []byte) []byte {
	var b bytes.Buffer
	_ = binary.Write(&b, binary.LittleEndian, uint32(0x31584741))
	_ = binary.Write(&b, binary.LittleEndian, stopStatus)
	writeLenBytes(&b, stopBody)
	writeStringMap(&b, headers)
	writeStringMap(&b, properties)
	_ = binary.Write(&b, binary.LittleEndian, bodyFlag)
	writeLenBytes(&b, body)
	return b.Bytes()
}

func writeLenBytes(b *bytes.Buffer, data []byte) {
	_ = binary.Write(b, binary.LittleEndian, uint32(len(data)))
	b.Write(data)
}

func writeStringMap(b *bytes.Buffer, m map[string]string) {
	_ = binary.Write(b, binary.LittleEndian, uint32(len(m)))
	for k, v := range m {
		writeLenBytes(b, []byte(k))
		writeLenBytes(b, []byte(v))
	}
}

func encodeHeaderOverlayModule(key, value string) []byte {
	blob := encodeOutputBlob(0, nil, map[string]string{key: value}, nil, 0, nil)
	body := wasmReturnWithOutput(0, blob)
	return encodeFixture(wasmFixture{hookBodies: map[string][]byte{
		wasmHookRequestHeaders:  body,
		wasmHookResponseHeaders: body,
	}})
}

func encodeRequestBodyStopModule() []byte {
	blob := encodeOutputBlob(403, []byte(`{"blocked":true}`), nil, nil, 0, nil)
	return encodeFixture(wasmFixture{hookBodies: map[string][]byte{
		wasmHookRequestBody: wasmReturnWithOutput(1, blob),
	}})
}

func encodeBodyRewriteModule(from, to string) []byte {
	_ = from
	blob := encodeOutputBlob(0, nil, nil, nil, 1, []byte(to))
	body := wasmReturnWithOutput(0, blob)
	return encodeFixture(wasmFixture{hookBodies: map[string][]byte{
		wasmHookResponseBody: body,
		wasmHookStreamChunk:  body,
	}})
}

func encodeTimeoutModule() []byte {
	return encodeFixture(wasmFixture{hookBodies: map[string][]byte{
		wasmHookRequestHeaders: wasmLoopBody(),
	}})
}

func encodeCrashOnRequestBodyModule() []byte {
	return encodeFixture(wasmFixture{hookBodies: map[string][]byte{
		wasmHookRequestBody: wasmUnreachableBody(),
	}})
}

func encodeMemoryGrowModule() []byte {
	return encodeFixture(wasmFixture{
		minPages: 1,
		hookBodies: map[string][]byte{
			wasmHookRequestHeaders: wasmGrowTrapBody(),
		},
	})
}

func encodeMalformedReturnModule() []byte {
	return encodeFixture(wasmFixture{hookBodies: map[string][]byte{
		wasmHookRequestHeaders: wasmMalformedReturnBody(),
	}})
}

func encodeBadMagicOutputModule() []byte {
	blob := encodeOutputBlob(0, nil, map[string]string{"X-Bad": "1"}, nil, 0, nil)
	binary.LittleEndian.PutUint32(blob[0:4], 0x00000000)
	return encodeFixture(wasmFixture{hookBodies: map[string][]byte{
		wasmHookRequestHeaders: wasmReturnWithOutput(0, blob),
	}})
}

func encodeMissingExportModule() []byte {
	return encodeFixture(wasmFixture{omitExport: wasmHookStreamChunk})
}

func encodeImportModule() []byte {
	return encodeFixture(wasmFixture{withImport: true})
}
