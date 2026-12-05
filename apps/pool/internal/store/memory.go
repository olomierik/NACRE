package store

import (
	"context"
	"math/big"
	"sort"
	"sync"
	"time"
)

// Memory is an in-memory Store for tests.
type Memory struct {
	mu     sync.Mutex
	Shares []Share
	at     []time.Time
	seen   map[string]bool
	Blocks map[string]*Block
	Status map[string]string
}

// NewMemory returns an empty store.
func NewMemory() *Memory {
	return &Memory{seen: map[string]bool{}, Blocks: map[string]*Block{}, Status: map[string]string{}}
}

// AddShare implements Store.
func (m *Memory) AddShare(_ context.Context, s Share) (bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.seen[s.Hash] {
		return false, nil
	}
	m.seen[s.Hash] = true
	m.Shares = append(m.Shares, s)
	m.at = append(m.at, time.Now())
	return true, nil
}

// Window implements Store.
func (m *Memory) Window(_ context.Context, need *big.Int) ([]WindowEntry, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	i := len(m.Shares)
	return walkWindow(func() (string, string, bool, error) {
		if i == 0 {
			return "", "", false, nil
		}
		i--
		return m.Shares[i].Address, m.Shares[i].Work.String(), true, nil
	}, need)
}

// AddBlock implements Store.
func (m *Memory) AddBlock(_ context.Context, b Block) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	cp := b
	m.Blocks[b.Hash] = &cp
	m.Status[b.Hash] = b.Status
	return nil
}

// OpenBlocks implements Store.
func (m *Memory) OpenBlocks(_ context.Context) ([]OpenBlock, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	var out []OpenBlock
	for h, b := range m.Blocks {
		if m.Status[h] == "accepted" {
			out = append(out, OpenBlock{Hash: h, Height: b.Height})
		}
	}
	return out, nil
}

// SetBlockStatus implements Store.
func (m *Memory) SetBlockStatus(_ context.Context, hash, status string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.Status[hash] = status
	return nil
}

// Prune implements Store.
func (m *Memory) Prune(_ context.Context, before time.Time) (int64, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	var n int64
	keep, keepAt := m.Shares[:0], m.at[:0]
	for i, s := range m.Shares {
		if m.at[i].Before(before) {
			n++
			continue
		}
		keep, keepAt = append(keep, s), append(keepAt, m.at[i])
	}
	m.Shares, m.at = keep, keepAt
	return n, nil
}

// Snapshot copies the recorded shares and blocks (blocks sorted by height).
func (m *Memory) Snapshot() ([]Share, []Block) {
	m.mu.Lock()
	defer m.mu.Unlock()
	shares := append([]Share{}, m.Shares...)
	blocks := make([]Block, 0, len(m.Blocks))
	for h, b := range m.Blocks {
		cp := *b
		cp.Status = m.Status[h]
		blocks = append(blocks, cp)
	}
	sort.Slice(blocks, func(i, j int) bool { return blocks[i].Height < blocks[j].Height })
	return shares, blocks
}

// BlockStatus returns a block's status.
func (m *Memory) BlockStatus(hash string) string {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.Status[hash]
}

// Ping implements Store.
func (m *Memory) Ping(context.Context) error { return nil }
