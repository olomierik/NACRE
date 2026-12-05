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
CONF

echo "starting pearld on $NETWORK (RPC on :44107 inside the private network)"
exec pearld --configfile="$CONF" "$@"
