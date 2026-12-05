// Package store keeps shares, found blocks and their coinbase payouts in Postgres (the
// same database as the API; tables are created by the API's Prisma migrations:
// apps/api/prisma/migrations/*_mining_pool).
package store

import (
	"context"
	"errors"
	"fmt"
	"math/big"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"nacre/pool/internal/payout"
)

// Share is one accepted share.
type Share struct {
	Address string
	Worker  string
	Work    *big.Int
	Bits    uint32
	Height  int32
	Hash    string
	IsBlock bool
}

// WindowEntry is one address's work in the PPLNS window.
type WindowEntry struct {
	Address string
	Work    *big.Int
}

// Block is a block the pool found.
type Block struct {
	Height  int32
	Hash    string
	Reward  int64
	Fee     int64
	Finder  string
	Worker  string
	Status  string // submitted | accepted | rejected
	Reason  string
	Payouts []payout.Payout
}

// OpenBlock is an accepted block not yet mature or orphaned.
type OpenBlock struct {
	Hash   string
	Height int32
}

// Store is what the pool needs from the database.
type Store interface {
	// AddShare records a share; false when its header hash was already recorded.
	AddShare(ctx context.Context, s Share) (bool, error)
	// Window returns work per address over the newest shares until need is covered.
	Window(ctx context.Context, need *big.Int) ([]WindowEntry, error)
	AddBlock(ctx context.Context, b Block) error
	OpenBlocks(ctx context.Context) ([]OpenBlock, error)
	SetBlockStatus(ctx context.Context, hash, status string) error
	Prune(ctx context.Context, before time.Time) (int64, error)
	Ping(ctx context.Context) error
}

// Postgres implements Store.
type Postgres struct {
	pool *pgxpool.Pool
}

// Open connects. The simple protocol works through Supabase's transaction pooler.
func Open(ctx context.Context, url string) (*Postgres, error) {
	cfg, err := pgxpool.ParseConfig(url)
	if err != nil {
		return nil, errors.New("DATABASE_URL does not parse")
	}
	cfg.ConnConfig.DefaultQueryExecMode = pgx.QueryExecModeSimpleProtocol
	cfg.ConnConfig.ConnectTimeout = 10 * time.Second
	cfg.MaxConns = 8
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		return nil, fmt.Errorf("connect: %w", err)
	}
	return &Postgres{pool: pool}, nil
}

// Close releases the pool.
func (p *Postgres) Close() { p.pool.Close() }

func timeout(ctx context.Context) (context.Context, context.CancelFunc) {
	return context.WithTimeout(ctx, 10*time.Second)
}

// AddShare implements Store.
func (p *Postgres) AddShare(ctx context.Context, s Share) (bool, error) {
	ctx, cancel := timeout(ctx)
	defer cancel()
	tag, err := p.pool.Exec(ctx, `
		INSERT INTO pool_shares (address, worker, work, share_bits, height, header_hash, is_block)
		VALUES ($1, $2, $3::numeric, $4, $5, $6, $7)
		ON CONFLICT (header_hash) DO NOTHING`,
		s.Address, s.Worker, s.Work.String(), int64(s.Bits), s.Height, s.Hash, s.IsBlock)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() == 1, nil
}

// windowScanLimit caps how many shares one window walk reads.
const windowScanLimit = 500_000

// Window implements Store.
func (p *Postgres) Window(ctx context.Context, need *big.Int) ([]WindowEntry, error) {
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	rows, err := p.pool.Query(ctx,
		`SELECT address, work::text FROM pool_shares ORDER BY id DESC LIMIT $1`, windowScanLimit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return walkWindow(func() (string, string, bool, error) {
		if !rows.Next() {
			return "", "", false, rows.Err()
		}
		var addr, work string
		err := rows.Scan(&addr, &work)
		return addr, work, true, err
	}, need)
}

// walkWindow sums work per address, newest first, until need is covered; the share that
// crosses the boundary counts only for the part inside the window.
func walkWindow(next func() (string, string, bool, error), need *big.Int) ([]WindowEntry, error) {
	left := new(big.Int).Set(need)
	byAddr := map[string]*big.Int{}
	var order []string
	for left.Sign() > 0 {
		addr, raw, ok, err := next()
		if err != nil {
			return nil, err
		}
		if !ok {
			break
		}
		work, ok := new(big.Int).SetString(raw, 10)
		if !ok || work.Sign() <= 0 {
			continue
		}
		if work.Cmp(left) > 0 {
			work.Set(left)
		}
		left.Sub(left, work)
		if byAddr[addr] == nil {
			byAddr[addr] = new(big.Int)
			order = append(order, addr)
		}
		byAddr[addr].Add(byAddr[addr], work)
	}
	out := make([]WindowEntry, 0, len(order))
	for _, a := range order {
		out = append(out, WindowEntry{Address: a, Work: byAddr[a]})
	}
	return out, nil
}

// AddBlock implements Store.
func (p *Postgres) AddBlock(ctx context.Context, b Block) error {
	ctx, cancel := timeout(ctx)
	defer cancel()
	tx, err := p.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	var id string
	err = tx.QueryRow(ctx, `
		INSERT INTO pool_blocks (height, hash, reward_grains, fee_grains, finder_address, finder_worker, status, reject_reason)
		VALUES ($1, $2, $3, $4, $5, $6, $7::"PoolBlockStatus", NULLIF($8, ''))
		ON CONFLICT (hash) DO UPDATE SET status = EXCLUDED.status, reject_reason = EXCLUDED.reject_reason, updated_at = now()
		RETURNING id::text`,
		b.Height, b.Hash, b.Reward, b.Fee, b.Finder, b.Worker, b.Status, b.Reason).Scan(&id)
	if err != nil {
		return err
	}
	for _, po := range b.Payouts {
		if _, err := tx.Exec(ctx, `
			INSERT INTO pool_payouts (block_id, address, grains) VALUES ($1::uuid, $2, $3)
			ON CONFLICT (block_id, address) DO NOTHING`, id, po.Address, po.Grains); err != nil {
			return err
		}
	}
	return tx.Commit(ctx)
}

// OpenBlocks implements Store.
func (p *Postgres) OpenBlocks(ctx context.Context) ([]OpenBlock, error) {
	ctx, cancel := timeout(ctx)
	defer cancel()
	rows, err := p.pool.Query(ctx,
		`SELECT hash, height FROM pool_blocks WHERE status = 'accepted' ORDER BY height`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []OpenBlock
	for rows.Next() {
		var b OpenBlock
		if err := rows.Scan(&b.Hash, &b.Height); err != nil {
			return nil, err
		}
		out = append(out, b)
	}
	return out, rows.Err()
}

// SetBlockStatus implements Store.
func (p *Postgres) SetBlockStatus(ctx context.Context, hash, status string) error {
	ctx, cancel := timeout(ctx)
	defer cancel()
	_, err := p.pool.Exec(ctx,
		`UPDATE pool_blocks SET status = $2::"PoolBlockStatus", updated_at = now() WHERE hash = $1`, hash, status)
	return err
}

// Prune implements Store.
func (p *Postgres) Prune(ctx context.Context, before time.Time) (int64, error) {
	ctx, cancel := context.WithTimeout(ctx, 60*time.Second)
	defer cancel()
	tag, err := p.pool.Exec(ctx, `DELETE FROM pool_shares WHERE created_at < $1`, before)
	if err != nil {
		return 0, err
	}
	return tag.RowsAffected(), nil
}

// Ping implements Store.
func (p *Postgres) Ping(ctx context.Context) error {
	ctx, cancel := timeout(ctx)
	defer cancel()
	return p.pool.Ping(ctx)
}
