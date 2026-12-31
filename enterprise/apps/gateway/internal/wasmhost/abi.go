// Package wasmhost loads gateway plugins and runs their hook chain.
//
// External modules use plugin ABI v1. The guest must export a linear memory
// named "memory" and five hook functions, each with signature
// (param i32 i32) (result i32):
//
//	agx_on_request_headers
//	agx_on_request_body
//	agx_on_response_headers
//	agx_on_response_body
//	agx_on_stream_chunk
//
// Optional exports: agx_abi_version () -> i32, which must return 1;
// agx_alloc (i32) -> i32, which allocates the input block.
//
// The host writes an input block into guest memory and calls the hook with
// (in_ptr, in_len). Return 0 means continue, 1 means stop, any other value is
// malformed. After the call the host reads out_ptr/out_len from offsets 0 and 4.
// out_len 0 means no mutation. A non-zero output block starts with magic
// 0x31584741 ("AGX1" little-endian) and may overlay headers/properties, set
// stop status/body, and optionally replace a response body or stream chunk.
//
// The request-body hook cannot rewrite the request body: Plugin.OnRequestBody
// only returns Action. Output body_flag is ignored on that hook.
//
// Ownership: the host owns HookContext and copies guest output immediately
// after the call. Guest memory belongs to the instance. Input bytes are only
// valid for the duration of the call. The host registers no host functions and
// does not instantiate WASI, so the guest has no network, file, or env access.
package wasmhost

import (
	"encoding/binary"
	"fmt"
	"sort"
)

const (
	// ABIVersion is the plugin ABI version implemented by this host.
	ABIVersion = 1

	abiMagic = 0x31584741 // "AGX1" little-endian

	hookIDRequestHeaders  = 1
	hookIDRequestBody     = 2
	hookIDResponseHeaders = 3
	hookIDResponseBody    = 4
	hookIDStreamChunk     = 5

	exportMemory          = "memory"
	exportABIVersion      = "agx_abi_version"
	exportAlloc           = "agx_alloc"
	exportRequestHeaders  = "agx_on_request_headers"
	exportRequestBody     = "agx_on_request_body"
	exportResponseHeaders = "agx_on_response_headers"
	exportResponseBody    = "agx_on_response_body"
	exportStreamChunk     = "agx_on_stream_chunk"

	defaultInputOffset = 16
	outputPtrOffset    = 0
	outputLenOffset    = 4
)

type hookInput struct {
	HookID     uint32
	Flags      uint32
	TenantID   string
	UserID     string
	Route      string
	Method     string
	ClientIP   string
	Headers    map[string]string
	Properties map[string]string
	Body       []byte
}

type hookOutput struct {
	StopStatus uint32
	StopBody   []byte
	Headers    map[string]string
	Properties map[string]string
	BodyFlag   uint32
	Body       []byte
}

func encodeHookInput(in hookInput) ([]byte, error) {
	var b []byte
	b = appendU32(b, abiMagic)
	b = appendU32(b, ABIVersion)
	b = appendU32(b, in.HookID)
	b = appendU32(b, in.Flags)
	b = appendString(b, in.TenantID)
	b = appendString(b, in.UserID)
	b = appendString(b, in.Route)
	b = appendString(b, in.Method)
	b = appendString(b, in.ClientIP)
	b = appendStringMap(b, in.Headers)
	b = appendStringMap(b, in.Properties)
	b = appendBytes(b, in.Body)
	return b, nil
}

func decodeHookInput(raw []byte) (hookInput, error) {
	r := newBinReader(raw)
	magic, err := r.u32()
	if err != nil {
		return hookInput{}, err
	}
	if magic != abiMagic {
		return hookInput{}, fmt.Errorf("input magic mismatch")
	}
	abi, err := r.u32()
	if err != nil {
		return hookInput{}, err
	}
	if abi != ABIVersion {
		return hookInput{}, fmt.Errorf("unsupported abi version %d", abi)
	}
	hookID, err := r.u32()
	if err != nil {
		return hookInput{}, err
	}
	flags, err := r.u32()
	if err != nil {
		return hookInput{}, err
	}
	tenant, err := r.str()
	if err != nil {
		return hookInput{}, err
	}
	user, err := r.str()
	if err != nil {
		return hookInput{}, err
	}
	route, err := r.str()
	if err != nil {
		return hookInput{}, err
	}
	method, err := r.str()
	if err != nil {
		return hookInput{}, err
	}
	ip, err := r.str()
	if err != nil {
		return hookInput{}, err
	}
	headers, err := r.strMap()
	if err != nil {
		return hookInput{}, err
	}
	props, err := r.strMap()
	if err != nil {
		return hookInput{}, err
	}
	body, err := r.blob()
	if err != nil {
		return hookInput{}, err
	}
	return hookInput{
		HookID:     hookID,
		Flags:      flags,
		TenantID:   tenant,
		UserID:     user,
		Route:      route,
		Method:     method,
		ClientIP:   ip,
		Headers:    headers,
		Properties: props,
		Body:       body,
	}, nil
}

func decodeHookOutput(raw []byte) (hookOutput, error) {
	r := newBinReader(raw)
	magic, err := r.u32()
	if err != nil {
		return hookOutput{}, err
	}
	if magic != abiMagic {
		return hookOutput{}, fmt.Errorf("output magic mismatch")
	}
	status, err := r.u32()
	if err != nil {
		return hookOutput{}, err
	}
	stopBody, err := r.blob()
	if err != nil {
		return hookOutput{}, err
	}
	headers, err := r.strMap()
	if err != nil {
		return hookOutput{}, err
	}
	props, err := r.strMap()
	if err != nil {
		return hookOutput{}, err
	}
	flag, err := r.u32()
	if err != nil {
		return hookOutput{}, err
	}
	if flag != 0 && flag != 1 {
		return hookOutput{}, fmt.Errorf("invalid body_flag %d", flag)
	}
	body, err := r.blob()
	if err != nil {
		return hookOutput{}, err
	}
	return hookOutput{
		StopStatus: status,
		StopBody:   stopBody,
		Headers:    headers,
		Properties: props,
		BodyFlag:   flag,
		Body:       body,
	}, nil
}

func appendU32(b []byte, v uint32) []byte {
	var tmp [4]byte
	binary.LittleEndian.PutUint32(tmp[:], v)
	return append(b, tmp[:]...)
}

func appendBytes(b []byte, data []byte) []byte {
	b = appendU32(b, uint32(len(data)))
	return append(b, data...)
}

func appendString(b []byte, s string) []byte {
	return appendBytes(b, []byte(s))
}

func appendStringMap(b []byte, m map[string]string) []byte {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	b = appendU32(b, uint32(len(keys)))
	for _, k := range keys {
		b = appendString(b, k)
		b = appendString(b, m[k])
	}
	return b
}

type binReader struct {
	raw []byte
	off int
}

func newBinReader(raw []byte) *binReader { return &binReader{raw: raw} }

func (r *binReader) u32() (uint32, error) {
	if r.off+4 > len(r.raw) {
		return 0, fmt.Errorf("truncated u32")
	}
	v := binary.LittleEndian.Uint32(r.raw[r.off : r.off+4])
	r.off += 4
	return v, nil
}

func (r *binReader) blob() ([]byte, error) {
	n, err := r.u32()
	if err != nil {
		return nil, err
	}
	if r.off+int(n) > len(r.raw) {
		return nil, fmt.Errorf("truncated bytes")
	}
	out := append([]byte(nil), r.raw[r.off:r.off+int(n)]...)
	r.off += int(n)
	return out, nil
}

func (r *binReader) str() (string, error) {
	b, err := r.blob()
	if err != nil {
		return "", err
	}
	return string(b), nil
}

func (r *binReader) strMap() (map[string]string, error) {
	n, err := r.u32()
	if err != nil {
		return nil, err
	}
	out := make(map[string]string, n)
	for i := uint32(0); i < n; i++ {
		k, err := r.str()
		if err != nil {
			return nil, err
		}
		v, err := r.str()
		if err != nil {
			return nil, err
		}
		out[k] = v
	}
	return out, nil
}
