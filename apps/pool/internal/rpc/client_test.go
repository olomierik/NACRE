package rpc

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

func TestCallsRetriesAndAuth(t *testing.T) {
	var calls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n := calls.Add(1)
		if u, p, ok := r.BasicAuth(); !ok || u != "rpc" || p != "pw" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		body, _ := io.ReadAll(r.Body)
		var req struct {
			Method string `json:"method"`
			Params []any  `json:"params"`
		}
		_ = json.Unmarshal(body, &req)
		if n == 1 {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		switch req.Method {
		case "getbestblockhash":
			_, _ = w.Write([]byte(`{"result":"abcd","error":null,"id":1}`))
		case "submitblock":
			if req.Params[0] == "bad" {
				_, _ = w.Write([]byte(`{"result":"rejected: bad-cb-amount","error":null,"id":1}`))
				return
			}
			_, _ = w.Write([]byte(`{"result":null,"error":null,"id":1}`))
		default:
			w.WriteHeader(http.StatusInternalServerError)
			_, _ = w.Write([]byte(`{"result":null,"error":{"code":-32601,"message":"Method not found"},"id":1}`))
		}
	}))
	defer srv.Close()
	c, err := New(Options{URL: srv.URL, User: "rpc", Pass: "pw"})
	if err != nil {
		t.Fatal(err)
	}
	c.backoff = 0
	ctx := context.Background()
	if h, err := c.BestBlockHash(ctx); err != nil || h != "abcd" {
		t.Fatalf("got %q %v", h, err)
	}
	if calls.Load() != 2 {
		t.Fatalf("expected one retry, got %d calls", calls.Load())
	}
	if reason, err := c.SubmitBlock(ctx, "ok"); err != nil || reason != "" {
		t.Fatalf("accepted block: %q %v", reason, err)
	}
	if reason, _ := c.SubmitBlock(ctx, "bad"); reason != "rejected: bad-cb-amount" {
		t.Fatalf("rejection reason %q", reason)
	}
	_, err = c.BlockCount(ctx)
	var rpcErr *Error
	if err == nil || !strings.Contains(err.Error(), "-32601") || !asError(err, &rpcErr) {
		t.Fatalf("rpc error: %v", err)
	}
}

func asError(err error, target **Error) bool {
	e, ok := err.(*Error)
	if ok {
		*target = e
	}
	return ok
}

func TestErrorsHideTheURL(t *testing.T) {
	c, _ := New(Options{URL: "http://user:topsecret@127.0.0.1:1/", User: "u", Pass: "p", Attempts: 1})
	_, err := c.BestBlockHash(context.Background())
	if err == nil || strings.Contains(err.Error(), "topsecret") {
		t.Fatalf("got %v", err)
	}
}
