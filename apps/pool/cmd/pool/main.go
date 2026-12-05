// Command pool runs the Nacre mining pool (M20): a Pearl Stratum v1 server that pays
// miners directly in each block's coinbase. See docs/DECISIONS.md "Nacre mining pool (M20)"
// and docs/SETUP.md "Mining pool".
package main

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"nacre/pool/internal/config"
	"nacre/pool/internal/pool"
	"nacre/pool/internal/rpc"
	"nacre/pool/internal/share"
	"nacre/pool/internal/store"
)

func main() {
	log := slog.New(slog.NewJSONHandler(os.Stdout, nil))
	if err := run(log); err != nil {
		log.Error("pool stopped", "err", err)
		os.Exit(1)
	}
}

func run(log *slog.Logger) error {
	cfg, err := config.Load(os.Getenv)
	if err != nil {
		return err
	}
	if !share.Real {
		return errors.New("this build has no ZK verifier (build with -tags zkpow, see apps/pool/Dockerfile)")
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	db, err := store.Open(ctx, cfg.DatabaseURL)
	if err != nil {
		return err
	}
	defer db.Close()
	if err := db.Ping(ctx); err != nil {
		return errors.New("database not reachable")
	}
	node, err := rpc.New(rpc.Options{URL: cfg.RPCURL, User: cfg.RPCUser, Pass: cfg.RPCPass, CertFile: cfg.RPCCert})
	if err != nil {
		return err
	}

	p := pool.New(pool.SettingsFrom(cfg), node, db, share.Pearl{Params: cfg.Network}, log, nil)
	go p.Run(ctx)

	listeners := []net.Listener{}
	ln, err := net.Listen("tcp", cfg.StratumListen)
	if err != nil {
		return err
	}
	listeners = append(listeners, ln)
	if cfg.TLSListen != "" {
		cert, err := tls.LoadX509KeyPair(cfg.TLSCert, cfg.TLSKey)
		if err != nil {
			return errors.New("POOL_TLS_CERT / POOL_TLS_KEY do not load")
		}
		tln, err := tls.Listen("tcp", cfg.TLSListen, &tls.Config{Certificates: []tls.Certificate{cert}, MinVersion: tls.VersionTLS12})
		if err != nil {
			return err
		}
		listeners = append(listeners, tln)
	}
	for _, l := range listeners {
		go func(l net.Listener) {
			if err := p.Serve(ctx, l); err != nil {
				log.Error("listener stopped", "addr", l.Addr().String(), "err", err)
				stop()
			}
		}(l)
		log.Info("stratum listening", "addr", l.Addr().String())
	}

	mux := http.NewServeMux()
	mux.HandleFunc("/health", func(w http.ResponseWriter, r *http.Request) {
		ok, why := p.Healthy()
		body := p.Stats()
		if dbErr := db.Ping(r.Context()); dbErr != nil {
			ok, why = false, "database not reachable"
		}
		body["ok"] = ok
		if !ok {
			body["reason"] = why
			w.WriteHeader(http.StatusServiceUnavailable)
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(body)
	})
	health := &http.Server{Addr: cfg.HealthListen, Handler: mux, ReadHeaderTimeout: 5 * time.Second}
	go func() {
		if err := health.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Error("health server stopped", "err", err)
			stop()
		}
	}()

	<-ctx.Done()
	log.Info("shutting down")
	for _, l := range listeners {
		_ = l.Close()
	}
	shutdown, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	return health.Shutdown(shutdown)
}
