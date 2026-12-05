//go:build !zkpow

package share

// Real is false in builds without the zk-pow library: pearld's stub refuses every proof,
// so the pool must not serve miners (cmd/pool refuses to start).
const Real = false
