from __future__ import annotations

import subprocess
from collections.abc import Sequence
from pathlib import Path

import pytest

from nacre_agent.config import Config, ConfigError
from nacre_agent.gpu import detect, parse, supported

SMI = """NVIDIA H100 80GB HBM3, 81559, 9.0, 570.124.06
NVIDIA H100 80GB HBM3, 81559, 9.0, 570.124.06
"""


def test_parses_nvidia_smi_csv() -> None:
    gpus = parse(SMI)
    assert len(gpus) == 2
    assert gpus[0].as_dict() == {
        "name": "NVIDIA H100 80GB HBM3",
        "memoryMiB": 81559,
        "computeCap": "9.0",
        "driver": "570.124.06",
    }
    assert supported(gpus)


def test_only_hopper_is_supported() -> None:
    assert not supported(parse("NVIDIA A100-SXM4-80GB, 81920, 8.0, 570.1\n"))
    assert not supported(parse(SMI + "NVIDIA L4, 23034, 8.9, 570.1\n"))
    assert not supported([])
    assert parse("garbage\n") == []


def test_detect_handles_a_missing_driver() -> None:
    def fails(_: Sequence[str]) -> str:
        raise subprocess.CalledProcessError(9, "nvidia-smi")

    assert detect(fails) == []
    assert len(detect(lambda args: SMI)) == 2


def env(**extra: str) -> dict[str, str]:
    return {
        "NACRE_CONNECT_URL": "wss://api.nacre.test/agent/v1/connect",
        "NACRE_TOKEN": "nat_abc",
        "VLLM_API_KEY": "k",
        **extra,
    }


def test_config_from_env_hides_secrets(tmp_path: Path) -> None:
    token_file = tmp_path / "token"
    token_file.write_text("nat_from_file\n")
    cfg = Config.from_env(
        env(
            NACRE_TOKEN_FILE=str(token_file),
            MODEL="pearl-ai/X",
            IMAGE_MINER="ghcr.io/x/vllm-miner:latest",
            PEARLD_RPC_PASSWORD="hunter2",
        )
    )
    assert cfg.token == "nat_from_file"
    assert cfg.vllm_url == "http://127.0.0.1:8000"
    assert cfg.images == {"miner": "ghcr.io/x/vllm-miner:latest"}
    assert "nat_from_file" not in repr(cfg)
    assert "hunter2" not in repr(cfg)
    assert not cfg.pool
    assert Config.from_env(env(POOL_STRATUM_URL="stratum+ssl://pool:3443")).pool


@pytest.mark.parametrize(
    ("extra", "message"),
    [
        ({"NACRE_CONNECT_URL": "https://x"}, "ws://"),
        ({"NACRE_TOKEN": ""}, "NACRE_TOKEN"),
        ({"NACRE_TOKEN": "sk-123"}, "not a Nacre agent token"),
        ({"VLLM_URL": "http://10.0.0.5:8000"}, "127.0.0.1"),
        ({"VLLM_API_KEY": ""}, "VLLM_API_KEY"),
        ({"STATUS_PORT": "abc"}, "STATUS_PORT"),
    ],
)
def test_config_rejects_bad_settings(extra: dict[str, str], message: str) -> None:
    with pytest.raises(ConfigError, match=message):
        Config.from_env(env(**extra))
