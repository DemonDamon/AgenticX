package identity

import (
	"crypto/rsa"
	"crypto/x509"
	"encoding/pem"
	"errors"
	"os"
	"strings"
)

// KeySet holds the current signing key and an optional previous key for overlap rotation.
type KeySet struct {
	currentKID string
	current    *rsa.PrivateKey
	prevKID    string
	prev       *rsa.PrivateKey
}

func (k *KeySet) Enabled() bool {
	return k != nil && k.current != nil
}

func LoadKeysFromEnv() (*KeySet, error) {
	return LoadKeysFromPEM(
		strings.TrimSpace(os.Getenv("GATEWAY_AGENT_TOKEN_SIGNING_KEY")),
		strings.TrimSpace(os.Getenv("GATEWAY_AGENT_TOKEN_KID")),
		strings.TrimSpace(os.Getenv("GATEWAY_AGENT_TOKEN_PREV_SIGNING_KEY")),
		strings.TrimSpace(os.Getenv("GATEWAY_AGENT_TOKEN_PREV_KID")),
	)
}

func LoadKeysFromPEM(currentPEM, currentKID, prevPEM, prevKID string) (*KeySet, error) {
	currentPEM = strings.TrimSpace(currentPEM)
	if currentPEM == "" {
		return &KeySet{}, nil
	}
	current, err := parseRSAPrivateKey(currentPEM)
	if err != nil {
		return nil, err
	}
	if currentKID == "" {
		currentKID = "agx-agent-1"
	}
	keys := &KeySet{currentKID: currentKID, current: current}
	prevPEM = strings.TrimSpace(prevPEM)
	if prevPEM == "" {
		return keys, nil
	}
	prev, err := parseRSAPrivateKey(prevPEM)
	if err != nil {
		return nil, err
	}
	if prevKID == "" {
		prevKID = "agx-agent-0"
	}
	keys.prevKID = prevKID
	keys.prev = prev
	return keys, nil
}

func parseRSAPrivateKey(raw string) (*rsa.PrivateKey, error) {
	block, _ := pem.Decode([]byte(raw))
	if block == nil {
		return nil, errors.New("agent token signing key is not PEM")
	}
	if key, err := x509.ParsePKCS1PrivateKey(block.Bytes); err == nil {
		return key, nil
	}
	parsed, err := x509.ParsePKCS8PrivateKey(block.Bytes)
	if err != nil {
		return nil, err
	}
	key, ok := parsed.(*rsa.PrivateKey)
	if !ok {
		return nil, errors.New("agent token signing key is not RSA")
	}
	return key, nil
}

func (k *KeySet) publicForKID(kid string) *rsa.PublicKey {
	if k == nil {
		return nil
	}
	if kid == "" || kid == k.currentKID {
		if k.current != nil {
			return &k.current.PublicKey
		}
	}
	if k.prev != nil && (kid == "" || kid == k.prevKID) {
		return &k.prev.PublicKey
	}
	return nil
}
