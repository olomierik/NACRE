# Mainnet (or testnet) Pearl node for production: the wallet API, its chain indexer and the
# mining pool talk to it over Railway's private network. Build context: infra/pearld.
#
# Pearl's official image (released by .github/workflows/blockchain_release.yml in
# pearl-research-labs/pearl), pinned by digest. Runtime is alpine with pearld at
# /usr/local/bin/pearld and data in /root/.pearld (node/Dockerfile @81327bd).
FROM ghcr.io/pearl-research-labs/pearl/pearld:v1.5.8@sha256:1f8aa6a8da22af4560b2a31707b48b3f99857c926894a1c5dfa7971ed84cfeaf

COPY start.sh /usr/local/bin/nacre-pearld
# RPC only; no inbound P2P (nolisten), so there is no public port to expose.
EXPOSE 44107
ENTRYPOINT ["/bin/sh", "/usr/local/bin/nacre-pearld"]
