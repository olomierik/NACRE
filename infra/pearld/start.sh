#!/bin/sh
# Writes pearld's config from environment variables and starts the node. The RPC password
# goes in a mode-600 file, never on the command line (where `ps` would show it).
#
# Options are pearld's own (node/config.go and node/sample-pearld.conf at
# pearl-research-labs/pearl@81327bd264529c8482991980bb15ed74808f067e):
#   rpclisten [::]:44107  mainnet RPC port 44107 (node/params.go); Railway's private network
#                         is IPv6, so listen on all interfaces.
#   notls                 the private network is WireGuard-encrypted between services
#                         (https://docs.railway.com/reference/private-networking); pearld
#                         allows notls on any interface and only warns.
#   nolisten              no inbound peers: the node only dials out.
#   prune <MiB>           optional (PEARL_PRUNE_MIB): keep about this much block data and
#                         delete older blocks. Minimum 1536; not allowed with txindex or
#                         addrindex (node/config.go). Block files are 512 MiB, so disk use is
#                         about the target + 512 MiB + chainstate and logs.
set -eu

: "${PEARL_RPC_USER:?set PEARL_RPC_USER}"
: "${PEARL_RPC_PASS:?set PEARL_RPC_PASS}"
if ! printf '%s' "$PEARL_RPC_PASS" | grep -Eq '^[A-Za-z0-9._~-]{24,}$'; then
  echo "PEARL_RPC_PASS must be at least 24 letters, digits or . _ ~ -" >&2
  exit 1
fi
if ! printf '%s' "$PEARL_RPC_USER" | grep -Eq '^[A-Za-z0-9._-]{1,64}$'; then
  echo "PEARL_RPC_USER may only contain letters, digits and . _ -" >&2
  exit 1
fi

NETWORK="${PEARL_NETWORK:-mainnet}"
case "$NETWORK" in
  mainnet) NET_LINE="" ;;
  testnet) NET_LINE="testnet=1" ;;
  testnet2) NET_LINE="testnet2=1" ;;
  *) echo "PEARL_NETWORK must be mainnet, testnet or testnet2" >&2; exit 1 ;;
esac

PRUNE_LINE=""
if [ -n "${PEARL_PRUNE_MIB:-}" ]; then
  if ! printf '%s' "$PEARL_PRUNE_MIB" | grep -Eq '^[0-9]{4,6}$' || [ "$PEARL_PRUNE_MIB" -lt 1536 ]; then
    echo "PEARL_PRUNE_MIB must be a whole number of MiB, at least 1536" >&2
    exit 1
  fi
  PRUNE_LINE="prune=$PEARL_PRUNE_MIB"
fi

HOME_DIR="${PEARLD_HOME:-/root/.pearld}"
mkdir -p "$HOME_DIR/data" "$HOME_DIR/logs"

umask 077
CONF="$(mktemp)"
cat > "$CONF" <<CONF
[Application Options]
datadir=$HOME_DIR/data
logdir=$HOME_DIR/logs
rpcuser=$PEARL_RPC_USER
rpcpass=$PEARL_RPC_PASS
rpclisten=[::]:44107
notls=1
nolisten=1
$NET_LINE
$PRUNE_LINE
CONF

echo "starting pearld on $NETWORK (RPC on :44107 inside the private network)${PRUNE_LINE:+, pruned to $PEARL_PRUNE_MIB MiB}"
exec pearld --configfile="$CONF" "$@"
