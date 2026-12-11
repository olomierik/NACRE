"""Configuration: networks (CAIP-2), payout addresses and paid routes."""

from __future__ import annotations

import os
import re
from dataclasses import dataclass, field

DEFAULT_API_URL = "https://api.aetherpay.dev"
X402_ORG_FACILITATOR = "https://x402.org/facilitator"

SOLANA_MAINNET = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp"
SOLANA_DEVNET = "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1"

# Same slugs as @aetherpay/core, so route configs read the same in every SDK.
NETWORKS: dict[str, str] = {
    "base": "eip155:8453",
    "base-sepolia": "eip155:84532",
    "arbitrum": "eip155:42161",
    "arbitrum-sepolia": "eip155:421614",
    "polygon": "eip155:137",
    "polygon-amoy": "eip155:80002",
    "solana": SOLANA_MAINNET,
    "solana-devnet": SOLANA_DEVNET,
}

_CAIP2 = re.compile(r"^[-a-z0-9]{3,8}:[-_a-zA-Z0-9]{1,32}$")
_EVM_ADDRESS = re.compile(r"^0x[0-9a-fA-F]{40}$")
_SVM_ADDRESS = re.compile(r"^[1-9A-HJ-NP-Za-km-z]{32,44}$")
_USD_PRICE = re.compile(r"^\$?\d{1,9}(\.\d{1,6})?$")


def resolve_network(value: str) -> str:
    """Slug (``base``) or CAIP-2 id (``eip155:8453``) -> CAIP-2 id."""
    v = value.strip()
    if v in NETWORKS:
        return NETWORKS[v]
    if _CAIP2.match(v):
        return v
    raise ValueError(f"Unknown network {value!r}: use a CAIP-2 id or one of {sorted(NETWORKS)}")


def is_evm(network: str) -> bool:
    return network.startswith("eip155:")


def is_svm(network: str) -> bool:
    return network.startswith("solana:")


@dataclass(frozen=True)
class Route:
    """A paid route. ``price`` is USD, paid in USDC (e.g. ``"$0.01"``)."""

    price: str
    description: str | None = None
    mime_type: str | None = None
    networks: list[str] | None = None
    pay_to: str | None = None
    max_timeout_seconds: int | None = None

    def __post_init__(self) -> None:
        if not _USD_PRICE.match(self.price.strip()):
            raise ValueError(f'Invalid price {self.price!r}: use a USD amount such as "$0.01"')


@dataclass
class AetherPayConfig:
    """Seller configuration. Secrets come from the environment by default."""

    pay_to_evm: str | None = None
    pay_to_svm: str | None = None
    networks: list[str] = field(default_factory=lambda: ["base-sepolia"])
    api_key: str | None = field(default_factory=lambda: os.environ.get("AETHERPAY_SERVER_KEY"))
    api_url: str = field(default_factory=lambda: os.environ.get("AETHERPAY_API_URL", DEFAULT_API_URL))
    #: Facilitator to use without an API key.
    facilitator_url: str = X402_ORG_FACILITATOR
    timeout_seconds: float = 30.0

    def __post_init__(self) -> None:
        if self.pay_to_evm is not None and not _EVM_ADDRESS.match(self.pay_to_evm):
            raise ValueError("pay_to_evm is not a valid EVM address")
        if self.pay_to_svm is not None and not _SVM_ADDRESS.match(self.pay_to_svm):
            raise ValueError("pay_to_svm is not a valid Solana address")
        if not self.pay_to_evm and not self.pay_to_svm:
            raise ValueError("Set pay_to_evm and/or pay_to_svm")
        if self.api_key is not None and not self.api_key.startswith("ap_sk_"):
            # Agent keys must never be deployed in a server: they authorize spending.
            raise ValueError("api_key must be a server key (ap_sk_...)")
        self.networks = [resolve_network(n) for n in self.networks]
        if not self.api_url.startswith("https://") and not _is_local(self.api_url):
            raise ValueError("api_url must use https (http is allowed only for localhost)")

    @property
    def hosted(self) -> bool:
        return self.api_key is not None

    def pay_to_for(self, network: str, override: str | None = None) -> str:
        if override:
            return override
        if is_evm(network) and self.pay_to_evm:
            return self.pay_to_evm
        if is_svm(network) and self.pay_to_svm:
            return self.pay_to_svm
        raise ValueError(f"No payout address configured for {network}")


def _is_local(url: str) -> bool:
    return bool(re.match(r"^http://(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(/|$)", url))
