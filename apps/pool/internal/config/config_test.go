package config_test

import (
	"strings"
	"testing"

	"nacre/pool/internal/config"
	"nacre/pool/internal/testutil"
)

func env(t *testing.T, over map[string]string) func(string) string {
	base := map[string]string{
		"DATABASE_URL":     "postgresql://u:p@localhost:5432/db",
		"PEARL_RPC_URL":    "https://127.0.0.1:44107",
		"PEARL_RPC_USER":   "rpc",
		"PEARL_RPC_PASS":   "secret",
		"PEARL_NETWORK":    "regtest",
		"POOL_FEE_ADDRESS": testutil.Address(t, 0xfe),
	}
	for k, v := range over {
		base[k] = v
	}
	return func(k string) string { return base[k] }
}

func TestLoadDefaults(t *testing.T) {
	c, err := config.Load(env(t, nil))
	if err != nil {
		t.Fatal(err)
	}
	if c.FeeBps != 1000 || c.StratumListen != ":3333" || c.WindowFactor != 8 || len(c.FeeScript) == 0 {
		t.Fatalf("defaults: %+v", c)
	}
}

func TestLoadRejectsBadSettings(t *testing.T) {
	cases := map[string]map[string]string{
		"PEARL_NETWORK":    {"PEARL_NETWORK": "moon"},
		"POOL_FEE_ADDRESS": {"POOL_FEE_ADDRESS": "prl1notanaddress"},
		"POOL_FEE_BPS":     {"POOL_FEE_BPS": "9000"},
		"PEARL_RPC_URL":    {"PEARL_RPC_URL": "ftp://node"},
		"POOL_TLS_LISTEN":  {"POOL_TLS_LISTEN": ":3443"},
		"DATABASE_URL":     {"DATABASE_URL": ""},
	}
	for name, over := range cases {
		_, err := config.Load(env(t, over))
		if err == nil || !strings.Contains(err.Error(), name) {
			t.Errorf("%s: got %v", name, err)
		}
	}
}

func TestLoadNeverEchoesSecrets(t *testing.T) {
	_, err := config.Load(env(t, map[string]string{"PEARL_NETWORK": "", "PEARL_RPC_PASS": "hunter2"}))
	if err == nil || strings.Contains(err.Error(), "hunter2") {
		t.Fatalf("got %v", err)
	}
}
