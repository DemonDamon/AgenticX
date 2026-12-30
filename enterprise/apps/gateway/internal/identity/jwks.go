package identity

import (
	"crypto"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rsa"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"math/big"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/agenticx/enterprise/gateway/internal/egress"
)

const (
	jwksCacheTTL    = 300 * time.Second
	jwksMaxBody     = 1 << 20
	jwksHTTPTimeout = 5 * time.Second
)

type jwk struct {
	Kty string `json:"kty"`
	Kid string `json:"kid"`
	Use string `json:"use"`
	Alg string `json:"alg"`
	N   string `json:"n"`
	E   string `json:"e"`
	Crv string `json:"crv"`
	X   string `json:"x"`
	Y   string `json:"y"`
}

type jwksDoc struct {
	Keys []jwk `json:"keys"`
}

type cachedJWKS struct {
	keys      map[string]crypto.PublicKey
	fetchedAt time.Time
}

// JWKSCache fetches and caches issuer JWKS documents.
type JWKSCache struct {
	client *http.Client
	mu     sync.Mutex
	byURL  map[string]cachedJWKS
	now    func() time.Time
}

func NewJWKSCache(client *http.Client) *JWKSCache {
	if client == nil {
		client = egress.NewHTTPClient(&http.Client{Timeout: jwksHTTPTimeout}, egress.ModeFromEnv(), egress.AllowlistFromEnv(), nil)
	}
	return &JWKSCache{client: client, byURL: map[string]cachedJWKS{}, now: time.Now}
}

func (c *JWKSCache) Key(jwksURL, kid string) (crypto.PublicKey, error) {
	keys, err := c.load(jwksURL, false)
	if err != nil {
		return nil, err
	}
	if key, ok := pickJWK(keys, kid); ok {
		return key, nil
	}
	keys, err = c.load(jwksURL, true)
	if err != nil {
		return nil, err
	}
	if key, ok := pickJWK(keys, kid); ok {
		return key, nil
	}
	return nil, errors.New("external jwks kid not found")
}

func pickJWK(keys map[string]crypto.PublicKey, kid string) (crypto.PublicKey, bool) {
	if kid != "" {
		key, ok := keys[kid]
		return key, ok
	}
	if len(keys) == 1 {
		for _, key := range keys {
			return key, true
		}
	}
	return nil, false
}

func (c *JWKSCache) load(jwksURL string, force bool) (map[string]crypto.PublicKey, error) {
	c.mu.Lock()
	entry, ok := c.byURL[jwksURL]
	fresh := ok && c.now().Sub(entry.fetchedAt) < jwksCacheTTL
	c.mu.Unlock()
	if fresh && !force {
		return entry.keys, nil
	}
	keys, err := c.fetch(jwksURL)
	if err != nil {
		if ok && !force {
			return entry.keys, nil
		}
		return nil, err
	}
	c.mu.Lock()
	c.byURL[jwksURL] = cachedJWKS{keys: keys, fetchedAt: c.now()}
	c.mu.Unlock()
	return keys, nil
}

func (c *JWKSCache) fetch(jwksURL string) (map[string]crypto.PublicKey, error) {
	if !strings.HasPrefix(jwksURL, "http://") && !strings.HasPrefix(jwksURL, "https://") {
		return nil, errors.New("jwks url must be http or https")
	}
	resp, err := c.client.Get(jwksURL)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, errors.New("jwks fetch failed")
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, jwksMaxBody+1))
	if err != nil {
		return nil, err
	}
	if len(raw) > jwksMaxBody {
		return nil, errors.New("jwks body too large")
	}
	var doc jwksDoc
	if err := json.Unmarshal(raw, &doc); err != nil {
		return nil, err
	}
	out := map[string]crypto.PublicKey{}
	for _, item := range doc.Keys {
		key, err := parseJWK(item)
		if err != nil || key == nil {
			continue
		}
		kid := item.Kid
		if kid == "" {
			kid = "_"
		}
		out[kid] = key
	}
	if len(out) == 0 {
		return nil, errors.New("jwks has no usable keys")
	}
	return out, nil
}

func parseJWK(item jwk) (crypto.PublicKey, error) {
	switch item.Kty {
	case "RSA":
		nb, err := base64.RawURLEncoding.DecodeString(item.N)
		if err != nil {
			return nil, err
		}
		eb, err := base64.RawURLEncoding.DecodeString(item.E)
		if err != nil {
			return nil, err
		}
		e := 0
		for _, b := range eb {
			e = e<<8 + int(b)
		}
		if e == 0 {
			return nil, errors.New("invalid rsa exponent")
		}
		return &rsa.PublicKey{N: new(big.Int).SetBytes(nb), E: e}, nil
	case "EC":
		var curve elliptic.Curve
		switch item.Crv {
		case "P-256":
			curve = elliptic.P256()
		case "P-384":
			curve = elliptic.P384()
		default:
			return nil, errors.New("unsupported ec curve")
		}
		xb, err := base64.RawURLEncoding.DecodeString(item.X)
		if err != nil {
			return nil, err
		}
		yb, err := base64.RawURLEncoding.DecodeString(item.Y)
		if err != nil {
			return nil, err
		}
		return &ecdsa.PublicKey{Curve: curve, X: new(big.Int).SetBytes(xb), Y: new(big.Int).SetBytes(yb)}, nil
	default:
		return nil, errors.New("unsupported jwk kty")
	}
}
