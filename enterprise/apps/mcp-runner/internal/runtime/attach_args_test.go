package runtime

import "testing"

func TestAttachArgsKeepStdinAndDisableSigProxy(t *testing.T) {
	args := AttachArgs("mcp-abc")
	if len(args) != 4 {
		t.Fatalf("args=%v", args)
	}
	if args[0] != "attach" || args[1] != "--sig-proxy=false" || args[2] != "--no-stdin=false" || args[3] != "mcp-abc" {
		t.Fatalf("args=%v", args)
	}
}
