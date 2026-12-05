"""The installer (install.sh) in dry-run mode: real bash, real curl against a fake Nacre,
stubbed nvidia-smi / docker, and files written to a temporary directory."""

from __future__ import annotations

import json
import os
import shutil
import stat
import subprocess
import threading
from collections.abc import Iterator
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

import pytest

INSTALL = Path(__file__).resolve().parent.parent / "install.sh"
TOKEN = "nat_" + "A" * 43
ADDRESS = "tprl1pexampleexampleexampleexampleexampleexampleexample0"
H100 = "NVIDIA H100 80GB HBM3, 9.0"
REAL_DOCKER = shutil.which("docker")


@dataclass
class FakeNacre:
    url: str = ""
    status: int = 200
    config: dict[str, Any] = field(default_factory=dict)
    auth: list[str | None] = field(default_factory=list)


def default_config() -> dict[str, Any]:
    return {
        "endpointId": "0b4f3c2a-1d2e-4f5a-8b6c-7d8e9f0a1b2c",
        "network": "testnet",
        "model": "pearl-ai/Test-8B-Instruct-pearl",
        "rewardAddress": ADDRESS,
        "connectUrl": "wss://api.nacre.test/agent/v1/connect",
        "images": {
            "agent": "ghcr.io/olomierik/nacre-agent:latest",
            "miner": "ghcr.io/pearl-research-labs/pearl/vllm-miner:latest",
            "node": "ghcr.io/pearl-research-labs/pearl/pearld:latest",
        },
        "heartbeatSeconds": 15,
    }


@pytest.fixture
def nacre() -> Iterator[FakeNacre]:
    fake = FakeNacre(config=default_config())

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            fake.auth.append(self.headers.get("Authorization"))
            body = json.dumps(fake.config if fake.status == 200 else {}).encode()
            self.send_response(fake.status if self.path == "/agent/v1/config" else 404)
            self.send_header("content-type", "application/json")
            self.send_header("content-length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *_: Any) -> None:
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    fake.url = f"http://127.0.0.1:{server.server_port}"
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    yield fake
    server.shutdown()
    server.server_close()


def stub(directory: Path, name: str, script: str) -> None:
    path = directory / name
    path.write_text("#!/usr/bin/env bash\n" + script)
    path.chmod(0o755)


@pytest.fixture
def stubs(tmp_path: Path) -> Path:
    """nvidia-smi, docker and nvidia-ctk stand-ins; each logs its arguments."""
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    log = 'echo "$(basename "$0") $*" >> "$STUB_LOG"\n'
    stub(bin_dir, "nvidia-smi", log + 'printf "%b\\n" "$STUB_GPUS"\n')
    stub(
        bin_dir,
        "docker",
        log + 'if [ "$1" = info ]; then echo "$STUB_RUNTIMES"; fi\n',
    )
    stub(bin_dir, "nvidia-ctk", log)
    return bin_dir


def without(tmp_path: Path, stubs: Path, *missing: str) -> str:
    """A PATH where the given commands do not exist (everything else is linked in)."""
    bin_dir = tmp_path / "pathbin"
    bin_dir.mkdir(exist_ok=True)
    # Standard system directories only, so wrappers some shells put first in PATH stay out.
    system = ["/usr/local/sbin", "/usr/local/bin", "/usr/sbin", "/usr/bin", "/sbin", "/bin"]
    for d in [str(stubs), *system]:
        if not os.path.isdir(d):
            continue
        for name in os.listdir(d):
            target = bin_dir / name
            if name in missing or target.exists() or target.is_symlink():
                continue
            target.symlink_to(os.path.join(d, name))
    return str(bin_dir)


def install(
    tmp_path: Path, stubs: Path, nacre: FakeNacre, path: str | None = None, **env: str
) -> subprocess.CompletedProcess[str]:
    full = {
        "PATH": path or f"{stubs}{os.pathsep}{os.environ['PATH']}",
        "HOME": str(tmp_path),
        "NACRE_DRY_RUN": "1",
        "NACRE_API_URL": nacre.url,
        "NACRE_TOKEN": TOKEN,
        "NACRE_DIR": str(tmp_path / "nacre"),
        "NACRE_SYSTEMD_DIR": str(tmp_path / "systemd"),
        "STUB_LOG": str(tmp_path / "stub.log"),
        "STUB_GPUS": H100,
        "STUB_RUNTIMES": '{"nvidia":{},"runc":{}}',
        **env,
    }
    return subprocess.run(
        ["bash", str(INSTALL)], env=full, capture_output=True, text=True, timeout=60, check=False
    )


def env_file(path: Path) -> dict[str, str]:
    return dict(
        line.split("=", 1)
        for line in path.read_text().splitlines()
        if line and not line.startswith("#")
    )


def test_solo_install_writes_settings_and_starts_the_stack(
    tmp_path: Path, stubs: Path, nacre: FakeNacre
) -> None:
    res = install(tmp_path, stubs, nacre)
    assert res.returncode == 0, res.stderr
    d = tmp_path / "nacre"
    # The token reached Nacre as a header and never as an argument.
    assert nacre.auth == [f"Bearer {TOKEN}"]

    agent = env_file(d / "agent.env")
    miner = env_file(d / "miner.env")
    assert agent["NACRE_CONNECT_URL"] == "wss://api.nacre.test/agent/v1/connect"
    assert agent["NACRE_TOKEN"] == TOKEN
    assert agent["VLLM_URL"] == "http://127.0.0.1:8000"
    assert agent["STATUS_HOST"] == "127.0.0.1"
    assert agent["MODEL"] == "pearl-ai/Test-8B-Instruct-pearl"
    assert agent["PEARLD_RPC_URL"] == "http://127.0.0.1:44107"
    assert len(agent["VLLM_API_KEY"]) == 64
    assert miner["VLLM_API_KEY"] == agent["VLLM_API_KEY"]
    assert miner["PEARLD_RPC_PASSWORD"] == agent["PEARLD_RPC_PASSWORD"]
    assert miner["PEARLD_MINING_ADDRESS"] == ADDRESS
    assert "POOL_STRATUM_URL" not in miner

    conf = (d / "pearld.conf").read_text().splitlines()
    assert "testnet=1" in conf
    assert "rpclisten=127.0.0.1:44107" in conf
    assert f"rpcpass={agent['PEARLD_RPC_PASSWORD']}" in conf
    assert f"miningaddr={ADDRESS}" in conf
    assert "nolisten=1" in conf

    compose = (d / "compose.yaml").read_text()
    for secret in (TOKEN, agent["VLLM_API_KEY"], agent["PEARLD_RPC_PASSWORD"]):
        assert secret not in compose
        assert secret not in res.stdout
        assert secret not in (tmp_path / "stub.log").read_text()
    assert "ports:" not in compose  # nothing published; everything on 127.0.0.1
    assert '- "127.0.0.1"' in compose
    assert "pearld:" in compose
    assert "ghcr.io/pearl-research-labs/pearl/vllm-miner:latest" in compose

    for name in ("agent.env", "miner.env", "pearld.conf"):
        assert stat.S_IMODE((d / name).stat().st_mode) == 0o600, name
    assert stat.S_IMODE(d.stat().st_mode) == 0o700

    timer = (tmp_path / "systemd" / "nacre-update.timer").read_text()
    assert "OnCalendar=*-*-* 00/6:00:00" in timer
    service = (tmp_path / "systemd" / "nacre-update.service").read_text()
    assert "ExecStart=/usr/bin/docker compose pull --quiet" in service
    assert f"WorkingDirectory={d}" in service

    assert f"+ docker compose --project-directory {d} -f {d}/compose.yaml pull" in res.stdout
    assert "+ systemctl enable --now nacre-update.timer" in res.stdout
    # Docker and the toolkit are present: nothing is installed.
    assert "apt-get" not in res.stdout


@pytest.mark.skipif(REAL_DOCKER is None, reason="docker CLI not available")
def test_compose_file_is_valid(tmp_path: Path, stubs: Path, nacre: FakeNacre) -> None:
    for extra in ({}, {"NACRE_POOL_URL": "stratum+ssl://pool.example:3443"}):
        res = install(tmp_path, stubs, nacre, NACRE_VLLM_ARGS="--max-model-len 8192", **extra)
        assert res.returncode == 0, res.stderr
        compose = tmp_path / "nacre" / "compose.yaml"
        assert REAL_DOCKER
        res = subprocess.run(
            [REAL_DOCKER, "compose", "-f", str(compose), "config", "--format", "json"],
            capture_output=True,
            text=True,
            check=False,
        )
        if res.returncode != 0 and "is not a docker command" in res.stderr:
            pytest.skip("docker compose plugin not available")
        assert res.returncode == 0, res.stderr
        cfg = json.loads(res.stdout)
        miner = cfg["services"]["vllm-miner"]
        assert miner["network_mode"] == "host"
        assert miner["command"][-2:] == ["--max-model-len", "8192"]
        devices = miner["deploy"]["resources"]["reservations"]["devices"]
        assert devices[0]["driver"] == "nvidia"
        assert devices[0]["capabilities"] == ["gpu"]
        assert ("pearld" in cfg["services"]) == (not extra)


def test_rerun_keeps_secrets_and_the_token(tmp_path: Path, stubs: Path, nacre: FakeNacre) -> None:
    assert install(tmp_path, stubs, nacre).returncode == 0
    first = env_file(tmp_path / "nacre" / "agent.env")
    res = install(tmp_path, stubs, nacre, NACRE_TOKEN="")
    assert res.returncode == 0, res.stderr
    second = env_file(tmp_path / "nacre" / "agent.env")
    assert second == first


def test_pool_mode_has_no_node(tmp_path: Path, stubs: Path, nacre: FakeNacre) -> None:
    res = install(
        tmp_path,
        stubs,
        nacre,
        NACRE_POOL_URL="stratum+ssl://pool.example:3443",
        NACRE_POOL_WORKER="rig-1",
    )
    assert res.returncode == 0, res.stderr
    d = tmp_path / "nacre"
    miner = env_file(d / "miner.env")
    assert miner["POOL_STRATUM_URL"] == "stratum+ssl://pool.example:3443"
    assert miner["POOL_ADDRESS"] == ADDRESS
    assert miner["POOL_WORKER"] == "rig-1"
    assert "PEARLD_RPC_URL" not in miner
    assert env_file(d / "agent.env")["POOL_STRATUM_URL"] == "stratum+ssl://pool.example:3443"
    assert not (d / "pearld.conf").exists()
    assert "pearld" not in (d / "compose.yaml").read_text()


def test_mainnet_has_no_network_flag(tmp_path: Path, stubs: Path, nacre: FakeNacre) -> None:
    nacre.config["network"] = "mainnet"
    assert install(tmp_path, stubs, nacre).returncode == 0
    conf = (tmp_path / "nacre" / "pearld.conf").read_text()
    assert "testnet" not in conf
    assert "regtest" not in conf


def test_refuses_gpus_pearl_cannot_mine_on(tmp_path: Path, stubs: Path, nacre: FakeNacre) -> None:
    gpus = f"{H100}\\nNVIDIA A100-SXM4-80GB, 8.0"
    res = install(tmp_path, stubs, nacre, STUB_GPUS=gpus)
    assert res.returncode == 1
    assert "compute capability 9.0" in res.stderr
    assert nacre.auth == []
    res = install(tmp_path, stubs, nacre, STUB_GPUS=gpus, NACRE_SKIP_GPU_CHECK="1")
    assert res.returncode == 0, res.stderr
    assert "warning" in res.stdout


def test_explains_a_missing_driver(tmp_path: Path, stubs: Path, nacre: FakeNacre) -> None:
    res = install(tmp_path, stubs, nacre, path=without(tmp_path, stubs, "nvidia-smi"))
    assert res.returncode == 1
    assert "ubuntu-drivers install" in res.stderr


@pytest.mark.parametrize(
    ("status", "message"),
    [(401, "did not accept this token"), (403, "suspended"), (500, "could not reach")],
)
def test_explains_refusals(
    tmp_path: Path, stubs: Path, nacre: FakeNacre, status: int, message: str
) -> None:
    nacre.status = status
    res = install(tmp_path, stubs, nacre)
    assert res.returncode == 1
    assert message in res.stderr
    assert not (tmp_path / "nacre").exists()


@pytest.mark.parametrize(
    ("key", "value"),
    [
        ("model", 'x"; rm -rf /; "'),
        ("model", None),
        ("rewardAddress", None),
        ("connectUrl", "wss://x/$(id)"),
        ("network", "othernet"),
        ("images", {"agent": "x\nprivileged: true", "miner": "m", "node": "n"}),
    ],
)
def test_rejects_unexpected_settings(
    tmp_path: Path, stubs: Path, nacre: FakeNacre, key: str, value: Any
) -> None:
    nacre.config[key] = value
    res = install(tmp_path, stubs, nacre)
    assert res.returncode == 1, res.stdout
    assert not (tmp_path / "nacre").exists()


def test_rejects_bad_tokens_and_options(tmp_path: Path, stubs: Path, nacre: FakeNacre) -> None:
    assert "not set" in install(tmp_path, stubs, nacre, NACRE_TOKEN="").stderr
    assert "not a Nacre agent token" in install(tmp_path, stubs, nacre, NACRE_TOKEN="nk_x").stderr
    res = install(tmp_path, stubs, nacre, NACRE_POOL_URL="http://pool")
    assert "stratum" in res.stderr
    res = install(tmp_path, stubs, nacre, NACRE_VLLM_ARGS="--x $(id)")
    assert "unsupported characters" in res.stderr


def test_installs_docker_and_the_toolkit_when_missing(
    tmp_path: Path, stubs: Path, nacre: FakeNacre
) -> None:
    os_release = Path("/etc/os-release").read_text() if Path("/etc/os-release").exists() else ""
    path = without(tmp_path, stubs, "docker", "nvidia-ctk")
    res = install(tmp_path, stubs, nacre, path=path)
    if "ID=ubuntu" not in os_release:
        assert res.returncode == 1
        assert "not Ubuntu" in res.stderr
        return
    assert res.returncode == 0, res.stderr
    out = res.stdout
    # The commands from Docker's and NVIDIA's install guides, in order.
    expected = [
        "+ curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc",
        "URIs: https://download.docker.com/linux/ubuntu",
        "+ apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin "
        "docker-compose-plugin",
        "https://nvidia.github.io/libnvidia-container/gpgkey",
        "+ apt-get install -y nvidia-container-toolkit",
        "+ nvidia-ctk runtime configure --runtime=docker",
        "+ systemctl restart docker",
        "docker compose --project-directory",
    ]
    positions = [out.find(line) for line in expected]
    assert -1 not in positions, out
    assert positions == sorted(positions)
