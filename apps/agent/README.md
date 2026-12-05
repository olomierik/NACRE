# Nacre agent

Connects a GPU box running Pearl's vLLM miner to Nacre. The box needs **no inbound port**:
the agent opens one outbound WebSocket to Nacre, and Nacre sends inference jobs down it.

## Joining the network

1. In the Nacre miner console, open **Add GPU → With the Nacre agent**, pick a model and copy the
   one-line command. It contains an agent token, shown once.
2. On the GPU box (Ubuntu 22.04 or later, NVIDIA driver installed, Hopper GPU), run it:

   ```bash
   curl -fsSL https://<nacre-api>/agent/install.sh | sudo NACRE_TOKEN='nat_…' bash
   ```

The installer installs Docker Engine and the NVIDIA Container Toolkit if needed, writes
`/opt/nacre`, and starts three containers on the host network:

| Container    | Image (set by Nacre: `AGENT_*_IMAGE`)           | Listens on        |
| ------------ | ----------------------------------------------- | ----------------- |
| `pearld`     | Pearl's node (`pearl/pearld`), solo mining only | 127.0.0.1:44107   |
| `vllm-miner` | Pearl's vLLM miner (`pearl/vllm-miner`)         | 127.0.0.1:8000    |
| `agent`      | this agent (`nacre-agent`)                      | 127.0.0.1:8090    |

Block rewards go to your Nacre payout address unless you pass `NACRE_REWARD_ADDRESS`. To mine in a
pool instead of with a local node, pass `NACRE_POOL_URL=stratum+ssl://host:port` (and optionally
`NACRE_POOL_WORKER`). `HF_TOKEN` and `NACRE_VLLM_ARGS` are passed to the miner. Re-run the
installer to change settings; secrets are kept.

Nacre runs its checks as soon as vLLM is up (after the model has downloaded), and the console
shows the result. Mining starts once `pearld` has synced.

## On the box

- Status page: `http://127.0.0.1:8090` (JSON at `/status.json`). From your laptop:
  `ssh -L 8090:127.0.0.1:8090 <box>`.
- Logs: `docker compose -f /opt/nacre/compose.yaml logs -f`
- Updates: `nacre-update.timer` pulls the latest images every 6 hours and restarts what changed.
- Uninstall: `docker compose -f /opt/nacre/compose.yaml down`, then
  `systemctl disable --now nacre-update.timer` and remove `/opt/nacre`.

Secrets (`agent.env`, `miner.env`, `pearld.conf`) are readable by root only. The agent token
lets the box receive jobs for this one endpoint and nothing else; rotate it in the console if
it leaks. The local vLLM key never leaves the box.

## Development

```bash
uv sync
uv run pytest      # agent and installer tests (installer runs in dry-run mode)
uv run ruff check . && uv run mypy
```

The wire protocol (v1) is documented in `apps/api/src/modules/agents/protocol.ts`, which
`nacre_agent/protocol.py` mirrors. Releasing: bump `nacre_agent.__version__`, then push a tag
`agent-v<version>`; `.github/workflows/agent-release.yml` builds and pushes the image to GHCR.
