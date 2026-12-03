#!/usr/bin/env bash
# Nacre agent installer: joins this GPU box to the Nacre network.
#
#   curl -fsSL <nacre>/agent/install.sh | sudo NACRE_TOKEN='nat_…' bash
#
# What it does (on Ubuntu with an NVIDIA driver already installed):
#   1. checks the GPU (Pearl's miner needs compute capability 9.0, i.e. Hopper);
#   2. installs Docker Engine and the NVIDIA Container Toolkit if they are missing;
#   3. writes /opt/nacre (settings, secrets readable by root only, compose.yaml);
#   4. starts three containers on the host network, none listening on a public port:
#        pearld      Pearl's own node (solo mining; skipped when a pool is used)
#        vllm-miner  Pearl's vLLM miner, on 127.0.0.1:8000 with a local key
#        agent       the Nacre agent: one outbound WebSocket to Nacre for jobs,
#                    status page on http://127.0.0.1:8090
#   5. installs a systemd timer that pulls the latest images every 6 hours.
#
# Optional settings (environment variables):
#   NACRE_REWARD_ADDRESS  Taproot address for block rewards (default: your Nacre payout address)
#   NACRE_POOL_URL        stratum+tcp://host:port or stratum+ssl://host:port to mine in a pool
#   NACRE_POOL_WORKER     worker name for the pool
#   HF_TOKEN              Hugging Face token, if the model needs one
#   NACRE_VLLM_ARGS       extra `vllm serve` flags, e.g. "--max-model-len 8192"
#   NACRE_DIR             install directory (default /opt/nacre)
#   NACRE_SKIP_GPU_CHECK  set to 1 to install on a GPU that is not compute capability 9.0
#
# Sources for the commands below are in docs/DECISIONS.md (M13).
set -euo pipefail

NACRE_API_URL="${NACRE_API_URL:-__NACRE_API_URL__}"
NACRE_DIR="${NACRE_DIR:-/opt/nacre}"
NACRE_SYSTEMD_DIR="${NACRE_SYSTEMD_DIR:-/etc/systemd/system}"
DRY_RUN="${NACRE_DRY_RUN:-0}"
STATUS_PORT=8090
VLLM_PORT=8000
# pearld's RPC port; it only listens on 127.0.0.1 (pearl node/config.go: rpclisten, default 44107).
PEARLD_RPC_PORT=44107

say() { printf 'nacre: %s\n' "$*"; }
die() {
  printf 'nacre: error: %s\n' "$*" >&2
  exit 1
}
have() { command -v "$1" >/dev/null 2>&1; }
# Runs a command, or prints it in dry-run mode (used by the installer's tests).
run() {
  if [ "$DRY_RUN" = 1 ]; then printf '+ %s\n' "$*"; else "$@"; fi
}
run_sh() {
  if [ "$DRY_RUN" = 1 ]; then printf '+ %s\n' "$1"; else bash -c "$1"; fi
}
random_hex() { python3 -c 'import secrets; print(secrets.token_hex(32))'; }
# Reads KEY=value from an env file we wrote earlier (to keep secrets across re-runs).
read_env() {
  [ -f "$1" ] || return 0
  sed -n "s/^$2=//p" "$1" | head -n1
}
matches() { [[ "$1" =~ $2 ]]; }

# ---- preflight ----------------------------------------------------------------------

if [ "$DRY_RUN" != 1 ] && [ "$(id -u)" != 0 ]; then
  die "run this as root: curl -fsSL $NACRE_API_URL/agent/install.sh | sudo NACRE_TOKEN='…' bash"
fi
have curl || die "curl is required"
have python3 || die "python3 is required"

TOKEN="${NACRE_TOKEN:-$(read_env "$NACRE_DIR/agent.env" NACRE_TOKEN)}"
[ -n "$TOKEN" ] || die "NACRE_TOKEN is not set. Copy the command from the miner console (Add GPU)."
matches "$TOKEN" '^nat_[A-Za-z0-9_-]{20,}$' || die "NACRE_TOKEN is not a Nacre agent token"

if ! have nvidia-smi; then
  die "no NVIDIA driver found (nvidia-smi is missing). Install it with
    sudo ubuntu-drivers install
then reboot and run this installer again."
fi
GPUS="$(nvidia-smi --query-gpu=name,compute_cap --format=csv,noheader 2>/dev/null || true)"
[ -n "$GPUS" ] || die "nvidia-smi found no GPU. Check the driver with: nvidia-smi"
say "GPUs found:"
printf '%s\n' "$GPUS" | sed 's/^/  /'
# Pearl's miner kernels are built for sm_90a only (pearl miner/pearl-gemm/setup.py).
if printf '%s\n' "$GPUS" | awk -F', *' '$2 != "9.0" { bad = 1 } END { exit !bad }'; then
  if [ "${NACRE_SKIP_GPU_CHECK:-0}" = 1 ]; then
    say "warning: not every GPU is compute capability 9.0; Pearl's miner may not run"
  else
    die "Pearl's miner needs NVIDIA Hopper GPUs (compute capability 9.0, e.g. H100, H200).
Set NACRE_SKIP_GPU_CHECK=1 to install anyway."
  fi
fi

# ---- settings from Nacre ------------------------------------------------------------

say "fetching settings from $NACRE_API_URL"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
# The token goes in a header file, not on the command line, so `ps` never shows it.
printf 'Authorization: Bearer %s\n' "$TOKEN" >"$work/auth"
status="$(curl -sS --max-time 20 --retry 3 --retry-connrefused -o "$work/config.json" \
  -w '%{http_code}' -H "@$work/auth" "$NACRE_API_URL/agent/v1/config" || true)"
case "$status" in
  200) ;;
  401) die "Nacre did not accept this token. Rotate it in the miner console and copy the new command." ;;
  403) die "this miner endpoint is suspended. See the miner console." ;;
  *) die "could not reach $NACRE_API_URL (HTTP ${status:-none}). Check the network and try again." ;;
esac

config_field() {
  python3 - "$work/config.json" "$1" <<'PY'
import json, sys
value = json.load(open(sys.argv[1]))
for key in sys.argv[2].split("."):
    value = value.get(key) if isinstance(value, dict) else None
print("" if value is None else value)
PY
}
ENDPOINT_ID="$(config_field endpointId)"
NETWORK="$(config_field network)"
MODEL="$(config_field model)"
CONNECT_URL="$(config_field connectUrl)"
AGENT_IMAGE="$(config_field images.agent)"
MINER_IMAGE="$(config_field images.miner)"
NODE_IMAGE="$(config_field images.node)"
REWARD_ADDRESS="${NACRE_REWARD_ADDRESS:-$(config_field rewardAddress)}"

# Everything below ends up in files and command lines, so it is checked strictly.
image_re='^[a-z0-9][a-z0-9./_:@-]*$'
matches "$ENDPOINT_ID" '^[0-9a-f-]{36}$' || die "unexpected endpoint id from Nacre"
matches "$CONNECT_URL" '^wss?://[A-Za-z0-9.:/_-]+$' || die "unexpected connect URL from Nacre"
matches "$AGENT_IMAGE" "$image_re" || die "unexpected agent image from Nacre"
matches "$MINER_IMAGE" "$image_re" || die "unexpected miner image from Nacre"
matches "$NODE_IMAGE" "$image_re" || die "unexpected node image from Nacre"
[ -n "$MODEL" ] || die "this endpoint has no model yet. Pick one in the miner console."
matches "$MODEL" '^[A-Za-z0-9._/-]+$' || die "unexpected model name from Nacre"
[ -n "$REWARD_ADDRESS" ] ||
  die "no reward address. Set a payout address in the miner console, or pass NACRE_REWARD_ADDRESS."
matches "$REWARD_ADDRESS" '^[A-Za-z0-9]{14,90}$' || die "the reward address does not look like an address"

# pearld network flags (pearl node/config.go: testnet, testnet2, regtest; none = mainnet).
case "$NETWORK" in
  mainnet) NETWORK_FLAG="" ;;
  testnet | testnet2 | regtest) NETWORK_FLAG="$NETWORK=1" ;;
  *) die "unknown network from Nacre: $NETWORK" ;;
esac

POOL_URL="${NACRE_POOL_URL:-}"
POOL_WORKER="${NACRE_POOL_WORKER:-}"
if [ -n "$POOL_URL" ]; then
  # pearl miner/pearl-gateway/src/pearl_gateway/comm/stratum.py: stratum+tcp, +ssl, +tls.
  matches "$POOL_URL" '^stratum\+(tcp|ssl|tls)://[A-Za-z0-9.-]+:[0-9]+$' ||
    die "NACRE_POOL_URL must look like stratum+ssl://host:port"
  [ -z "$POOL_WORKER" ] || matches "$POOL_WORKER" '^[A-Za-z0-9._-]{1,64}$' ||
    die "NACRE_POOL_WORKER may only contain letters, digits, dots, dashes and underscores"
fi
VLLM_ARGS="${NACRE_VLLM_ARGS:-}"
matches "$VLLM_ARGS" '^[A-Za-z0-9 ._=,-]*$' || die "NACRE_VLLM_ARGS contains unsupported characters"
HF="${HF_TOKEN:-$(read_env "$NACRE_DIR/miner.env" HF_TOKEN)}"
[ -z "$HF" ] || matches "$HF" '^[A-Za-z0-9_-]+$' || die "HF_TOKEN contains unsupported characters"

say "endpoint $ENDPOINT_ID, network $NETWORK, model $MODEL"
if [ -n "$POOL_URL" ]; then say "mining in a pool: $POOL_URL"; else say "solo mining with a local Pearl node"; fi

# ---- Docker and the NVIDIA Container Toolkit ----------------------------------------

if ! have docker; then
  # shellcheck disable=SC1091
  matches "$(. /etc/os-release 2>/dev/null && echo "${ID:-}")" '^ubuntu$' ||
    die "Docker is not installed and this is not Ubuntu. Install Docker Engine, then run this again."
  say "installing Docker Engine"
  # https://docs.docker.com/engine/install/ubuntu/ (docker/docs content/manuals/engine/install/ubuntu.md)
  run apt-get update
  run apt-get install -y ca-certificates curl
  run install -m 0755 -d /etc/apt/keyrings
  run curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  run chmod a+r /etc/apt/keyrings/docker.asc
  # shellcheck disable=SC2016 # expanded by bash -c, as in Docker's instructions
  run_sh 'tee /etc/apt/sources.list.d/docker.sources >/dev/null <<EOF
Types: deb
URIs: https://download.docker.com/linux/ubuntu
Suites: $(. /etc/os-release && echo "${UBUNTU_CODENAME:-$VERSION_CODENAME}")
Components: stable
Architectures: $(dpkg --print-architecture)
Signed-By: /etc/apt/keyrings/docker.asc
EOF'
  run apt-get update
  run apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
  run systemctl enable --now docker
elif ! docker compose version >/dev/null 2>&1; then
  die "Docker is installed without the compose plugin. Install docker-compose-plugin, then run this again."
fi

if ! have nvidia-ctk; then
  say "installing the NVIDIA Container Toolkit"
  # https://docs.nvidia.com/datacenter/cloud-native/container-toolkit/latest/install-guide.html
  # (NVIDIA/cloud-native-docs container-toolkit/install-guide.md)
  run apt-get update
  run apt-get install -y --no-install-recommends ca-certificates curl gnupg2
  run_sh "curl -fsSL https://nvidia.github.io/libnvidia-container/gpgkey | gpg --dearmor --yes -o /usr/share/keyrings/nvidia-container-toolkit-keyring.gpg && curl -s -L https://nvidia.github.io/libnvidia-container/stable/deb/nvidia-container-toolkit.list | sed 's#deb https://#deb [signed-by=/usr/share/keyrings/nvidia-container-toolkit-keyring.gpg] https://#g' | tee /etc/apt/sources.list.d/nvidia-container-toolkit.list >/dev/null"
  run apt-get update
  run apt-get install -y nvidia-container-toolkit
fi
if [ "$DRY_RUN" = 1 ] || ! docker info --format '{{json .Runtimes}}' 2>/dev/null | grep -q nvidia; then
  run nvidia-ctk runtime configure --runtime=docker
  run systemctl restart docker
fi

# ---- files ------------------------------------------------------------------------

say "writing $NACRE_DIR"
# Our files hold secrets; apt's keyrings above must stay world-readable, hence not global.
umask 077
mkdir -p "$NACRE_DIR"
chmod 700 "$NACRE_DIR"
# Kept across re-runs so the node and the miner keep working with the same secrets.
VLLM_KEY="$(read_env "$NACRE_DIR/miner.env" VLLM_API_KEY)"
VLLM_KEY="${VLLM_KEY:-$(random_hex)}"
RPC_PASS="$(read_env "$NACRE_DIR/agent.env" PEARLD_RPC_PASSWORD)"
RPC_PASS="${RPC_PASS:-$(random_hex)}"
RPC_USER=nacre
RPC_URL="http://127.0.0.1:$PEARLD_RPC_PORT"

{
  echo "# Written by the Nacre installer. Holds secrets: root only."
  echo "NACRE_CONNECT_URL=$CONNECT_URL"
  echo "NACRE_TOKEN=$TOKEN"
  echo "VLLM_URL=http://127.0.0.1:$VLLM_PORT"
  echo "VLLM_API_KEY=$VLLM_KEY"
  echo "MODEL=$MODEL"
  echo "STATUS_HOST=127.0.0.1"
  echo "STATUS_PORT=$STATUS_PORT"
  if [ -n "$POOL_URL" ]; then
    echo "POOL_STRATUM_URL=$POOL_URL"
  else
    echo "PEARLD_RPC_URL=$RPC_URL"
    echo "PEARLD_RPC_USER=$RPC_USER"
    echo "PEARLD_RPC_PASSWORD=$RPC_PASS"
  fi
  echo "IMAGE_AGENT=$AGENT_IMAGE"
  echo "IMAGE_MINER=$MINER_IMAGE"
  [ -n "$POOL_URL" ] || echo "IMAGE_NODE=$NODE_IMAGE"
} >"$NACRE_DIR/agent.env"

# Pearl's miner settings (pearl miner/pearl-gateway/src/pearl_gateway/config.py and
# miner/vllm-miner/README.md). vLLM reads VLLM_API_KEY itself, so the key stays off argv
# (vllm entrypoints/serve/middleware/register.py).
{
  echo "# Written by the Nacre installer. Holds secrets: root only."
  echo "VLLM_API_KEY=$VLLM_KEY"
  echo "MINER_NO_GATEWAY=0"
  if [ -n "$POOL_URL" ]; then
    echo "POOL_STRATUM_URL=$POOL_URL"
    echo "POOL_ADDRESS=$REWARD_ADDRESS"
    [ -z "$POOL_WORKER" ] || echo "POOL_WORKER=$POOL_WORKER"
  else
    echo "PEARLD_RPC_URL=$RPC_URL"
    echo "PEARLD_RPC_USER=$RPC_USER"
    echo "PEARLD_RPC_PASSWORD=$RPC_PASS"
    echo "PEARLD_MINING_ADDRESS=$REWARD_ADDRESS"
  fi
  [ -z "$HF" ] || echo "HF_TOKEN=$HF"
} >"$NACRE_DIR/miner.env"

if [ -z "$POOL_URL" ]; then
  # Keys are pearld's command-line flags (pearl node/config.go, node/sample-pearld.conf).
  {
    echo "; Written by the Nacre installer. Holds the RPC password: root only."
    echo "[Application Options]"
    [ -z "$NETWORK_FLAG" ] || echo "$NETWORK_FLAG"
    echo "rpcuser=$RPC_USER"
    echo "rpcpass=$RPC_PASS"
    echo "rpclisten=127.0.0.1:$PEARLD_RPC_PORT"
    echo "notls=1"
    echo "miningaddr=$REWARD_ADDRESS"
    echo "; Outbound peers only: nothing on this box accepts inbound connections."
    echo "nolisten=1"
  } >"$NACRE_DIR/pearld.conf"
else
  rm -f "$NACRE_DIR/pearld.conf"
fi

gpu_reservation() {
  # https://docs.docker.com/compose/how-tos/gpu-support/
  cat <<EOF
    deploy:
      resources:
        reservations:
          devices:
            - driver: nvidia
              count: all
              capabilities: [$1]
EOF
}

{
  echo "# Written by the Nacre installer; re-run it to change settings. No secrets in here."
  echo "name: nacre"
  echo "services:"
  if [ -z "$POOL_URL" ]; then
    cat <<EOF
  pearld:
    image: $NODE_IMAGE
    restart: unless-stopped
    network_mode: host
    command: ["--configfile=/etc/pearld/pearld.conf"]
    volumes:
      - ./pearld.conf:/etc/pearld/pearld.conf:ro
      - pearld-data:/root/.pearld
    stop_grace_period: 2m
EOF
  fi
  cat <<EOF
  vllm-miner:
    image: $MINER_IMAGE
    restart: unless-stopped
    network_mode: host
    env_file: miner.env
    command:
      - "$MODEL"
      - "--host"
      - "127.0.0.1"
      - "--port"
      - "$VLLM_PORT"
EOF
  for arg in $VLLM_ARGS; do printf '      - "%s"\n' "$arg"; done
  cat <<EOF
    shm_size: 8g
    volumes:
      - hf-cache:/root/.cache/huggingface
EOF
  gpu_reservation gpu
  [ -n "$POOL_URL" ] || printf '    depends_on: [pearld]\n'
  cat <<EOF
  agent:
    image: $AGENT_IMAGE
    restart: unless-stopped
    network_mode: host
    env_file: agent.env
    environment:
      # Only nvidia-smi (to report the GPUs), no compute.
      NVIDIA_DRIVER_CAPABILITIES: utility
EOF
  gpu_reservation "gpu, utility"
  echo "volumes:"
  [ -n "$POOL_URL" ] || echo "  pearld-data:"
  echo "  hf-cache:"
} >"$NACRE_DIR/compose.yaml"
chmod 600 "$NACRE_DIR/agent.env" "$NACRE_DIR/miner.env"
chmod 644 "$NACRE_DIR/compose.yaml"

# Always the latest images (docs/DECISIONS.md, M13): checked every 6 hours.
mkdir -p "$NACRE_SYSTEMD_DIR"
cat >"$NACRE_SYSTEMD_DIR/nacre-update.service" <<EOF
[Unit]
Description=Update the Nacre miner containers to the latest images
After=docker.service network-online.target
Wants=network-online.target
Requires=docker.service

[Service]
Type=oneshot
WorkingDirectory=$NACRE_DIR
ExecStart=/usr/bin/docker compose pull --quiet
ExecStart=/usr/bin/docker compose up -d --remove-orphans
ExecStart=/usr/bin/docker image prune -f
EOF
cat >"$NACRE_SYSTEMD_DIR/nacre-update.timer" <<EOF
[Unit]
Description=Check for new Nacre miner images every 6 hours

[Timer]
OnCalendar=*-*-* 00/6:00:00
RandomizedDelaySec=1h
Persistent=true

[Install]
WantedBy=timers.target
EOF
chmod 644 "$NACRE_SYSTEMD_DIR/nacre-update.service" "$NACRE_SYSTEMD_DIR/nacre-update.timer"

umask 022

# ---- start --------------------------------------------------------------------------

say "pulling images (the miner image is large; this can take a few minutes)"
run docker compose --project-directory "$NACRE_DIR" -f "$NACRE_DIR/compose.yaml" pull
run docker compose --project-directory "$NACRE_DIR" -f "$NACRE_DIR/compose.yaml" up -d --remove-orphans
run systemctl daemon-reload
run systemctl enable --now nacre-update.timer

if [ "$DRY_RUN" != 1 ]; then
  say "waiting for the agent"
  connected=""
  for _ in $(seq 1 30); do
    connected="$(curl -fsS --max-time 2 "http://127.0.0.1:$STATUS_PORT/status.json" 2>/dev/null |
      python3 -c 'import json,sys; print(json.load(sys.stdin).get("connected"))' 2>/dev/null || true)"
    [ "$connected" = True ] && break
    sleep 2
  done
  if [ "$connected" = True ]; then
    say "the agent is connected to Nacre"
  else
    say "the agent has not connected yet; see: docker compose -f $NACRE_DIR/compose.yaml logs agent"
  fi
fi

cat <<EOF

Done. What happens next:
  - vLLM downloads $MODEL and loads it onto the GPU (minutes, depending on the model).
EOF
[ -n "$POOL_URL" ] || echo "  - pearld syncs the Pearl chain; mining starts once it has caught up."
cat <<EOF
  - Nacre runs its checks as soon as vLLM is up; the miner console shows the result.

Status page (on this box):  http://127.0.0.1:$STATUS_PORT
Logs:                       docker compose -f $NACRE_DIR/compose.yaml logs -f
Updates:                    automatic (systemctl list-timers nacre-update.timer)
EOF
