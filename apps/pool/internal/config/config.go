// Package config reads and validates the pool's settings from the environment at boot
// (CLAUDE.md rule 6: secrets only from env, validated before anything starts).
package config

import (
	"errors"
	"fmt"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/pearl-research-labs/pearl/node/btcutil"
	"github.com/pearl-research-labs/pearl/node/chaincfg"
	"github.com/pearl-research-labs/pearl/node/txscript"
)

// Config is the validated pool configuration.
type Config struct {
	DatabaseURL string

	// pearld JSON-RPC (same variable names as the API, docs/SETUP.md).
	RPCURL  string
	RPCUser string
	RPCPass string
	// Optional PEM file pinning pearld's TLS certificate (rpc.cert).
	RPCCert string

	Network *chaincfg.Params

	// Nacre's public PRL fee address (its keys stay offline) and the fee in basis points.
	FeeAddress string
	FeeScript  []byte
	FeeBps     int64

	StratumListen string
	TLSListen     string
	TLSCert       string
	TLSKey        string
	HealthListen  string

	// Vardiff aims for one share per ShareInterval per connection.
	ShareInterval   time.Duration
	StartDifficulty uint64
	// PPLNS window: WindowFactor times the network's expected work per block.
	WindowFactor int64
	// Miner outputs below this are dropped and their share goes to the others.
	MinPayoutGrains int64
	MaxOutputs      int
	JobRefresh      time.Duration
	ShareRetention  time.Duration
	MaxConnections  int
	MaxPerIP        int
	VerifyWorkers   int
	CoinbaseTag     string
}

// Networks the pool can run on, by PEARL_NETWORK name (chaincfg/params.go).
var networks = map[string]*chaincfg.Params{
	"mainnet":  &chaincfg.MainNetParams,
	"testnet":  &chaincfg.TestNetParams,
	"testnet2": &chaincfg.TestNet2Params,
	"regtest":  &chaincfg.RegressionNetParams,
}

// Load reads the configuration through getenv (os.Getenv in production).
func Load(getenv func(string) string) (*Config, error) {
	var errs []error
	str := func(name, def string) string {
		if v := strings.TrimSpace(getenv(name)); v != "" {
			return v
		}
		return def
	}
	required := func(name string) string {
		v := str(name, "")
		if v == "" {
			errs = append(errs, fmt.Errorf("%s is required", name))
		}
		return v
	}
	integer := func(name string, def, min, max int64) int64 {
		raw := str(name, "")
		if raw == "" {
			return def
		}
		v, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || v < min || v > max {
			errs = append(errs, fmt.Errorf("%s must be an integer from %d to %d", name, min, max))
			return def
		}
		return v
	}

	c := &Config{
		DatabaseURL:     required("DATABASE_URL"),
		RPCURL:          required("PEARL_RPC_URL"),
		RPCUser:         required("PEARL_RPC_USER"),
		RPCPass:         required("PEARL_RPC_PASS"),
		RPCCert:         str("PEARL_RPC_CERT", ""),
		FeeAddress:      required("POOL_FEE_ADDRESS"),
		FeeBps:          integer("POOL_FEE_BPS", 1000, 0, 5000),
		StratumListen:   str("POOL_STRATUM_LISTEN", ":3333"),
		TLSListen:       str("POOL_TLS_LISTEN", ""),
		TLSCert:         str("POOL_TLS_CERT", ""),
		TLSKey:          str("POOL_TLS_KEY", ""),
		HealthListen:    str("POOL_HEALTH_LISTEN", ":8080"),
		ShareInterval:   time.Duration(integer("POOL_SHARE_SECONDS", 180, 10, 3600)) * time.Second,
		StartDifficulty: uint64(integer("POOL_START_DIFFICULTY", 1024, 1, 1<<40)),
		WindowFactor:    integer("POOL_WINDOW_FACTOR", 8, 1, 100),
		MinPayoutGrains: integer("POOL_MIN_PAYOUT_GRAINS", 10_000, 1, 100_000_000),
		MaxOutputs:      int(integer("POOL_MAX_OUTPUTS", 200, 1, 1000)),
		JobRefresh:      time.Duration(integer("POOL_JOB_REFRESH_SECONDS", 600, 30, 3600)) * time.Second,
		ShareRetention:  time.Duration(integer("POOL_SHARE_RETENTION_DAYS", 30, 1, 365)) * 24 * time.Hour,
		MaxConnections:  int(integer("POOL_MAX_CONNECTIONS", 1000, 1, 100_000)),
		MaxPerIP:        int(integer("POOL_MAX_PER_IP", 32, 1, 10_000)),
		VerifyWorkers:   int(integer("POOL_VERIFY_WORKERS", 0, 0, 256)),
		CoinbaseTag:     str("POOL_COINBASE_TAG", "/ericacfo/"),
	}

	netName := str("PEARL_NETWORK", "")
	if params, ok := networks[netName]; ok {
		c.Network = params
	} else {
		errs = append(errs, errors.New("PEARL_NETWORK must be one of mainnet, testnet, testnet2, regtest"))
	}

	if c.RPCURL != "" {
		u, err := url.Parse(c.RPCURL)
		if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
			errs = append(errs, errors.New("PEARL_RPC_URL must be an http(s) URL"))
		}
	}
	if (c.TLSListen != "") != (c.TLSCert != "" && c.TLSKey != "") {
		errs = append(errs, errors.New("POOL_TLS_LISTEN needs POOL_TLS_CERT and POOL_TLS_KEY (and they need it)"))
	}
	if len(c.CoinbaseTag) > 20 {
		errs = append(errs, errors.New("POOL_COINBASE_TAG must be at most 20 bytes"))
	}

	if c.Network != nil && c.FeeAddress != "" {
		script, err := PayoutScript(c.FeeAddress, c.Network)
		if err != nil {
			errs = append(errs, fmt.Errorf("POOL_FEE_ADDRESS: %w", err))
		}
		c.FeeScript = script
	}

	if len(errs) > 0 {
		return nil, errors.Join(errs...)
	}
	return c, nil
}

// PayoutScript decodes a Pearl address for the network and returns the output script that
// pays it, using pearld's own decoder and script builder (node/btcutil, node/txscript).
func PayoutScript(address string, net *chaincfg.Params) ([]byte, error) {
	addr, err := btcutil.DecodeAddress(address, net)
	if err != nil {
		return nil, fmt.Errorf("not a valid %s address", net.Name)
	}
	if !addr.IsForNet(net) {
		return nil, fmt.Errorf("address is not for %s", net.Name)
	}
	script, err := txscript.PayToAddrScript(addr)
	if err != nil {
		return nil, fmt.Errorf("address cannot be paid: %w", err)
	}
	return script, nil
}
