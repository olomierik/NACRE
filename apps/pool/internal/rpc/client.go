// Package rpc is a small pearld JSON-RPC client: getbestblockhash, getblocktemplate,
// submitblock, getblockhash. Every call has a timeout; reads retry with backoff
// (CLAUDE.md rule 8). Errors never include the URL or credentials.
package rpc

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"sync/atomic"
	"time"

	"github.com/pearl-research-labs/pearl/node/btcjson"
)

// Client talks to one pearld node.
type Client struct {
	url      string
	user     string
	pass     string
	http     *http.Client
	attempts int
	backoff  time.Duration
	nextID   atomic.Uint64
}

// Options configures a Client.
type Options struct {
	URL, User, Pass string
	// Optional PEM file to pin pearld's self-signed TLS certificate.
	CertFile string
	Timeout  time.Duration
	Attempts int
}

// New builds a client. With CertFile set, only that certificate is trusted.
func New(o Options) (*Client, error) {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	if o.CertFile != "" {
		pem, err := os.ReadFile(o.CertFile)
		if err != nil {
			return nil, fmt.Errorf("read PEARL_RPC_CERT: %w", err)
		}
		pool := x509.NewCertPool()
		if !pool.AppendCertsFromPEM(pem) {
			return nil, errors.New("PEARL_RPC_CERT holds no PEM certificate")
		}
		transport.TLSClientConfig = &tls.Config{RootCAs: pool, MinVersion: tls.VersionTLS12}
	}
	timeout := o.Timeout
	if timeout == 0 {
		timeout = 20 * time.Second
	}
	attempts := o.Attempts
	if attempts == 0 {
		attempts = 3
	}
	return &Client{
		url: o.URL, user: o.User, pass: o.Pass,
		http:     &http.Client{Timeout: timeout, Transport: transport},
		attempts: attempts,
		backoff:  250 * time.Millisecond,
	}, nil
}

// Error is a JSON-RPC error returned by the node.
type Error struct {
	Method  string
	Code    int
	Message string
}

func (e *Error) Error() string {
	return fmt.Sprintf("%s: RPC error %d: %s", e.Method, e.Code, e.Message)
}

type request struct {
	JSONRPC string `json:"jsonrpc"`
	ID      uint64 `json:"id"`
	Method  string `json:"method"`
	Params  []any  `json:"params"`
}

type response struct {
	Result json.RawMessage `json:"result"`
	Error  *struct {
		Code    int    `json:"code"`
		Message string `json:"message"`
	} `json:"error"`
}

// call sends one request; transport failures and 5xx are retried when retry is true.
func (c *Client) call(ctx context.Context, method string, params []any, retry bool, out any) error {
	if params == nil {
		params = []any{}
	}
	body, err := json.Marshal(request{JSONRPC: "1.0", ID: c.nextID.Add(1), Method: method, Params: params})
	if err != nil {
		return err
	}
	attempts := 1
	if retry {
		attempts = c.attempts
	}
	var lastErr error
	for i := 0; i < attempts; i++ {
		if i > 0 {
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-time.After(c.backoff << (i - 1)):
			}
		}
		raw, status, err := c.post(ctx, body)
		if err != nil {
			lastErr = fmt.Errorf("%s: %w", method, err)
			continue
		}
		var res response
		if err := json.Unmarshal(raw, &res); err != nil {
			lastErr = fmt.Errorf("%s: HTTP %d, unreadable reply", method, status)
			if status >= 500 {
				continue
			}
			return lastErr
		}
		if res.Error != nil {
			// pearld answers RPC errors with HTTP 500 and a JSON body: not retryable.
			return &Error{Method: method, Code: res.Error.Code, Message: res.Error.Message}
		}
		if status != http.StatusOK {
			lastErr = fmt.Errorf("%s: HTTP %d", method, status)
			if status >= 500 {
				continue
			}
			return lastErr
		}
		if out == nil {
			return nil
		}
		if err := json.Unmarshal(res.Result, out); err != nil {
			return fmt.Errorf("%s: unexpected result: %w", method, err)
		}
		return nil
	}
	return lastErr
}

func (c *Client) post(ctx context.Context, body []byte) ([]byte, int, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.url, bytes.NewReader(body))
	if err != nil {
		return nil, 0, errors.New("bad request")
	}
	req.SetBasicAuth(c.user, c.pass)
	req.Header.Set("Content-Type", "application/json")
	resp, err := c.http.Do(req)
	if err != nil {
		// *url.Error carries the URL; keep only the cause.
		var ue interface{ Unwrap() error }
		if errors.As(err, &ue) && ue.Unwrap() != nil {
			return nil, 0, fmt.Errorf("transport: %s", scrub(ue.Unwrap().Error(), c.url))
		}
		return nil, 0, errors.New("transport error")
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 64<<20))
	if err != nil {
		return nil, resp.StatusCode, errors.New("reading reply failed")
	}
	return raw, resp.StatusCode, nil
}

func scrub(msg, url string) string {
	return strings.ReplaceAll(msg, url, "<rpc>")
}

// BestBlockHash returns the tip hash in display order.
func (c *Client) BestBlockHash(ctx context.Context) (string, error) {
	var h string
	err := c.call(ctx, "getbestblockhash", nil, true, &h)
	return h, err
}

// BlockTemplate fetches a template in coinbase-value mode: the pool builds its own coinbase.
func (c *Client) BlockTemplate(ctx context.Context) (*btcjson.GetBlockTemplateResult, error) {
	var t btcjson.GetBlockTemplateResult
	req := map[string]any{"rules": []string{"segwit"}, "capabilities": []string{"coinbasevalue"}}
	if err := c.call(ctx, "getblocktemplate", []any{req}, true, &t); err != nil {
		return nil, err
	}
	return &t, nil
}

// SubmitBlock submits a serialized block. It returns "" when the node accepted it and the
// node's rejection reason otherwise (pearld answers null or "rejected: …", rpcserver.go
// handleSubmitBlock). Resubmitting is harmless, so transport failures are retried.
func (c *Client) SubmitBlock(ctx context.Context, blockHex string) (string, error) {
	var reason *string
	if err := c.call(ctx, "submitblock", []any{blockHex}, true, &reason); err != nil {
		return "", err
	}
	if reason == nil {
		return "", nil
	}
	return *reason, nil
}

// BlockHashAt returns the main-chain block hash at a height (display order).
func (c *Client) BlockHashAt(ctx context.Context, height int64) (string, error) {
	var h string
	err := c.call(ctx, "getblockhash", []any{height}, true, &h)
	return h, err
}

// BlockCount returns the height of the tip.
func (c *Client) BlockCount(ctx context.Context) (int64, error) {
	var n int64
	err := c.call(ctx, "getblockcount", nil, true, &n)
	return n, err
}
