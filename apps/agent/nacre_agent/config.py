"""Agent settings, from environment variables written by the installer (/opt/nacre/agent.env).

Secrets (the agent token and the local vLLM key) can be given as files, and are never logged
or shown on the status page.
"""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path


class ConfigError(Exception):
    pass


def _secret(env: dict[str, str], name: str) -> str:
    path = env.get(f"{name}_FILE")
    value = Path(path).read_text().strip() if path else env.get(name, "").strip()
    if not value:
        raise ConfigError(f"{name} (or {name}_FILE) is required")
    return value


@dataclass(frozen=True)
class Config:
    connect_url: str
    token: str = field(repr=False)
    vllm_url: str
    vllm_key: str = field(repr=False)
    model: str | None
    status_host: str
    status_port: int
    pearld_rpc_url: str | None
    pearld_rpc_user: str | None
    pearld_rpc_pass: str | None = field(repr=False)
    pool: bool
    images: dict[str, str]

    @staticmethod
    def from_env(env: dict[str, str] | None = None) -> Config:
        e = dict(os.environ) if env is None else env
        connect_url = e.get("NACRE_CONNECT_URL", "")
        if not connect_url.startswith(("wss://", "ws://")):
            raise ConfigError("NACRE_CONNECT_URL must be a ws:// or wss:// URL")
        token = _secret(e, "NACRE_TOKEN")
        if not token.startswith("nat_"):
            raise ConfigError("NACRE_TOKEN is not a Nacre agent token")
        vllm_url = e.get("VLLM_URL", "http://127.0.0.1:8000").rstrip("/")
        if not vllm_url.startswith(("http://127.0.0.1", "http://localhost")):
            # The agent only ever talks to vLLM on this machine.
            raise ConfigError("VLLM_URL must be on 127.0.0.1")
        try:
            port = int(e.get("STATUS_PORT", "8090"))
        except ValueError as exc:
            raise ConfigError("STATUS_PORT must be a number") from exc
        images = {
            k.removeprefix("IMAGE_").lower(): v
            for k, v in e.items()
            if k.startswith("IMAGE_") and v
        }
        return Config(
            connect_url=connect_url,
            token=token,
            vllm_url=vllm_url,
            vllm_key=_secret(e, "VLLM_API_KEY"),
            model=e.get("MODEL") or None,
            status_host=e.get("STATUS_HOST", "127.0.0.1"),
            status_port=port,
            pearld_rpc_url=e.get("PEARLD_RPC_URL") or None,
            pearld_rpc_user=e.get("PEARLD_RPC_USER") or None,
            pearld_rpc_pass=e.get("PEARLD_RPC_PASSWORD") or None,
            pool=bool(e.get("POOL_STRATUM_URL")),
            images=images,
        )
