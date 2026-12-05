// Package payout splits a block reward between miners and Nacre's fee (pure, integer only:
// CLAUDE.md rule 4). Miners are paid directly in the block's coinbase, so Nacre never
// holds their coins (docs/proposals/GPU_MARKETPLACE.md "Recommended payout design").
package payout

import (
	"math/big"
	"sort"
)

// Weight is one address's work in the PPLNS window.
type Weight struct {
	Address string
	Script  []byte
	Work    *big.Int
}

// Payout is one coinbase output to a miner.
type Payout struct {
	Address string
	Script  []byte
	Grains  int64
}

// Split is the result: miner outputs (sorted by address) and the fee.
type Split struct {
	Miners []Payout
	Fee    int64
}

// Compute splits value grains: feeBps to Nacre, the rest to miners in proportion to their
// work, rounded down. At most maxOutputs miners (largest work first) are paid; miners whose
// amount would be under minPayout are dropped and their share goes to the others. Rounding
// remainders and anything unpaid go to the fee output, so outputs always sum to value.
func Compute(value, feeBps int64, weights []Weight, minPayout int64, maxOutputs int) Split {
	if value <= 0 {
		return Split{}
	}
	pool := value - value*feeBps/10_000
	ws := make([]Weight, 0, len(weights))
	for _, w := range weights {
		if w.Work != nil && w.Work.Sign() > 0 {
			ws = append(ws, w)
		}
	}
	sort.Slice(ws, func(i, j int) bool {
		if c := ws[i].Work.Cmp(ws[j].Work); c != 0 {
			return c > 0
		}
		return ws[i].Address < ws[j].Address
	})
	if len(ws) > maxOutputs {
		ws = ws[:maxOutputs]
	}

	var paid []Payout
	for len(ws) > 0 {
		total := new(big.Int)
		for _, w := range ws {
			total.Add(total, w.Work)
		}
		paid = paid[:0]
		kept := ws[:0:0]
		for _, w := range ws {
			amt := new(big.Int).Mul(big.NewInt(pool), w.Work)
			amt.Quo(amt, total)
			if amt.Int64() >= minPayout {
				paid = append(paid, Payout{Address: w.Address, Script: w.Script, Grains: amt.Int64()})
				kept = append(kept, w)
			}
		}
		if len(kept) == len(ws) {
			break
		}
		// Someone fell under the minimum: share their part among the rest and recompute.
		ws = kept
		paid = nil
	}

	var sum int64
	for _, p := range paid {
		sum += p.Grains
	}
	sort.Slice(paid, func(i, j int) bool { return paid[i].Address < paid[j].Address })
	return Split{Miners: paid, Fee: value - sum}
}
