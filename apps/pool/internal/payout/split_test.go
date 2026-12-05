package payout

import (
	"math/big"
	"testing"
)

func w(addr string, work int64) Weight {
	return Weight{Address: addr, Script: []byte(addr), Work: big.NewInt(work)}
}

func sum(s Split) int64 {
	total := s.Fee
	for _, m := range s.Miners {
		total += m.Grains
	}
	return total
}

func TestSplitByWork(t *testing.T) {
	s := Compute(1_000_000, 1000, []Weight{w("b", 1), w("a", 2)}, 1, 10)
	if len(s.Miners) != 2 || s.Miners[0].Address != "a" || s.Miners[0].Grains != 600_000 || s.Miners[1].Grains != 300_000 {
		t.Fatalf("got %+v", s)
	}
	if s.Fee != 100_000 || sum(s) != 1_000_000 {
		t.Fatalf("fee %d, total %d", s.Fee, sum(s))
	}
}

func TestRoundingGoesToFee(t *testing.T) {
	s := Compute(1_000, 1000, []Weight{w("a", 1), w("b", 1), w("c", 1)}, 1, 10)
	// 900 / 3 = 300 each, fee 100; with 1001 grains the extra grain is the fee's.
	if s.Fee != 100 {
		t.Fatalf("fee %d", s.Fee)
	}
	s = Compute(1_001, 1000, []Weight{w("a", 1), w("b", 1), w("c", 1)}, 1, 10)
	if sum(s) != 1_001 || s.Miners[0].Grains != 300 {
		t.Fatalf("got %+v", s)
	}
}

func TestDustIsShared(t *testing.T) {
	// c would get 10 grains, under the minimum of 11: a and b share its part.
	s := Compute(1_000, 0, []Weight{w("a", 50), w("b", 49), w("c", 1)}, 11, 10)
	if len(s.Miners) != 2 || sum(s) != 1_000 || s.Miners[0].Grains != 505 || s.Miners[1].Grains != 494 {
		t.Fatalf("got %+v", s)
	}
}

func TestMaxOutputsKeepsLargest(t *testing.T) {
	s := Compute(1_000_000, 1000, []Weight{w("a", 1), w("b", 5), w("c", 3)}, 1, 2)
	if len(s.Miners) != 2 || s.Miners[0].Address != "b" || s.Miners[1].Address != "c" {
		t.Fatalf("got %+v", s)
	}
	if sum(s) != 1_000_000 {
		t.Fatal("outputs must add up to the reward")
	}
}

func TestNoMinersMeansAllFee(t *testing.T) {
	s := Compute(5_000, 1000, nil, 1, 10)
	if len(s.Miners) != 0 || s.Fee != 5_000 {
		t.Fatalf("got %+v", s)
	}
	s = Compute(5_000, 1000, []Weight{w("a", 1)}, 10_000, 10)
	if len(s.Miners) != 0 || s.Fee != 5_000 {
		t.Fatalf("below-minimum miner: %+v", s)
	}
}
