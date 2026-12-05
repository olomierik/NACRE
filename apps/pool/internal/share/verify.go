// Package share checks a share's ZK certificate with pearld's own verifier.
//
// A share is proved against the real block header, so it only meets the network target
// when it is also a block. pearld's zkpow package judges a proof at another difficulty:
// VerifyZKProofFFI(header, cert, &nbits) — "A pool passes its share target"
// (node/zkpow/verify.go, commit 81327bd). The rank-penalty rule takes the same bits
// (zkpow.CheckRankPenalty; node/blockchain/validate.go CheckCertificateRules).
//
// Real verification needs the Rust zk-pow library and the zkpow build tag. Without it,
// pearld's stub refuses every proof, and the pool refuses to start (see Real).
package share

import (
	"errors"
	"fmt"

	"github.com/pearl-research-labs/pearl/node/blockchain"
	"github.com/pearl-research-labs/pearl/node/chaincfg"
	"github.com/pearl-research-labs/pearl/node/wire"
	"github.com/pearl-research-labs/pearl/node/zkpow"
)

// Verifier judges a certificate against a header at a difficulty (compact bits).
type Verifier interface {
	// Share reports whether cert proves header's work at shareBits.
	Share(header *wire.BlockHeader, cert wire.BlockCertificate, height int32, shareBits uint32) error
	// Block reports whether it also meets the header's own (network) bits.
	Block(header *wire.BlockHeader, cert wire.BlockCertificate, height int32) error
}

// Pearl is the production verifier.
type Pearl struct {
	Params *chaincfg.Params
}

// ErrNotAuthentic means the certificate does not belong to this header.
var ErrNotAuthentic = errors.New("certificate does not match the job")

func (p Pearl) rules(header *wire.BlockHeader, cert wire.BlockCertificate, height int32) error {
	// Version and dense-only rules at this height; the rank penalty is checked below at
	// the difficulty being judged, so skip it here.
	if err := blockchain.CheckCertificateRules(header, cert, height, p.Params, blockchain.BFNoPoWCheck); err != nil {
		return err
	}
	certHash := cert.BlockHash()
	headerHash := header.BlockHash()
	if !certHash.IsEqual(&headerHash) || cert.ProofCommitment() != header.ProofCommitment {
		return ErrNotAuthentic
	}
	return nil
}

func (p Pearl) judge(header *wire.BlockHeader, cert wire.BlockCertificate, height int32, bits uint32, override bool) error {
	if err := p.rules(header, cert, height); err != nil {
		return err
	}
	if cert.Version() != wire.CertificateVersionV4 && p.Params.IsRankPenaltyForkActive(height) {
		if err := zkpow.CheckRankPenalty(bits, cert.PublicDataBytes()); err != nil {
			return fmt.Errorf("rank penalty: %w", err)
		}
	}
	if override {
		return zkpow.VerifyZKProofFFI(header, cert, &bits)
	}
	return zkpow.VerifyZKProofFFI(header, cert, nil)
}

// Share implements Verifier.
func (p Pearl) Share(header *wire.BlockHeader, cert wire.BlockCertificate, height int32, shareBits uint32) error {
	return p.judge(header, cert, height, shareBits, true)
}

// Block implements Verifier.
func (p Pearl) Block(header *wire.BlockHeader, cert wire.BlockCertificate, height int32) error {
	return p.judge(header, cert, height, header.Bits, false)
}
