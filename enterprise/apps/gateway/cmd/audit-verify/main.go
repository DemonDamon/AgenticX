package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"os"

	"github.com/agenticx/enterprise/gateway/internal/audit"
)

func main() {
	os.Exit(run(os.Args[1:]))
}

func run(args []string) int {
	fs := flag.NewFlagSet("audit-verify", flag.ContinueOnError)
	bundlePath := fs.String("bundle", "", "evidence export json")
	dir := fs.String("dir", "", "audit jsonl directory")
	keyFile := fs.String("key-file", "", "hmac key file")
	headPath := fs.String("head", "", "optional chain-head.json")
	if err := fs.Parse(args); err != nil {
		return 1
	}
	var key []byte
	if *keyFile != "" {
		loaded, err := audit.LoadChainKey(*keyFile)
		if err != nil {
			fmt.Fprintf(os.Stderr, "key: %v\n", err)
			return 1
		}
		key = loaded
	}
	var bundle audit.Bundle
	switch {
	case *bundlePath != "":
		raw, err := os.ReadFile(*bundlePath)
		if err != nil {
			fmt.Fprintf(os.Stderr, "bundle: %v\n", err)
			return 1
		}
		if err := json.Unmarshal(raw, &bundle); err != nil {
			fmt.Fprintf(os.Stderr, "bundle json: %v\n", err)
			return 1
		}
	case *dir != "":
		events, err := audit.ReadDirEvents(*dir)
		if err != nil {
			fmt.Fprintf(os.Stderr, "dir: %v\n", err)
			return 1
		}
		raws, err := audit.ReadDirRaw(*dir)
		if err != nil {
			fmt.Fprintf(os.Stderr, "dir: %v\n", err)
			return 1
		}
		bundle = audit.Bundle{Format: "agx-audit-evidence-v1", EventCount: len(events), Events: raws}
	default:
		fmt.Fprintln(os.Stderr, "need --bundle or --dir")
		return 1
	}
	if *headPath != "" {
		raw, err := os.ReadFile(*headPath)
		if err != nil {
			fmt.Fprintf(os.Stderr, "head: %v\n", err)
			return 1
		}
		var head audit.ChainHead
		if err := json.Unmarshal(raw, &head); err != nil {
			fmt.Fprintf(os.Stderr, "head json: %v\n", err)
			return 1
		}
		bundle.Head = &head
	}
	got := audit.VerifyBundle(bundle, key)
	enc := json.NewEncoder(os.Stdout)
	_ = enc.Encode(got)
	switch got.Status {
	case audit.StatusPass:
		return 0
	case audit.StatusFail:
		return 2
	case audit.StatusGap:
		return 3
	default:
		return 1
	}
}
