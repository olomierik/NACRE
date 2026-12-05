package store

import (
	"context"
	"math/big"
	"testing"
)

func TestWindowCountsNewestFirstAndCutsTheLastShare(t *testing.T) {
	m := NewMemory()
	ctx := context.Background()
	for i, s := range []struct {
		addr string
		work int64
	}{{"old", 100}, {"a", 30}, {"b", 50}, {"a", 40}} {
		if ok, _ := m.AddShare(ctx, Share{Address: s.addr, Work: big.NewInt(s.work), Hash: string(rune('A' + i))}); !ok {
			t.Fatal("insert failed")
		}
	}
	got, err := m.Window(ctx, big.NewInt(100))
	if err != nil {
		t.Fatal(err)
	}
	// Newest first: a 40, b 50, then only 10 of a's 30; "old" is outside.
	want := map[string]int64{"a": 50, "b": 50}
	if len(got) != 2 {
		t.Fatalf("got %+v", got)
	}
	for _, e := range got {
		if e.Work.Int64() != want[e.Address] {
			t.Fatalf("%s: %s", e.Address, e.Work)
		}
	}
	if ok, _ := m.AddShare(ctx, Share{Address: "a", Work: big.NewInt(1), Hash: "A"}); ok {
		t.Fatal("duplicate header hash must not be recorded twice")
	}
}
