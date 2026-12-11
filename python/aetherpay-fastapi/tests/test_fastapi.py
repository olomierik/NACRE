"""End-to-end tests: FastAPI app + AetherPay middleware + a mock facilitator.

The paid-request test signs a real EIP-3009 authorization with the official x402 client,
so the 402 -> sign -> retry flow is exercised exactly as an agent would run it.
"""

from __future__ import annotations

import asyncio
import json
from typing import Any

import httpx
import pytest
from eth_account import Account
from fastapi import FastAPI
from fastapi.testclient import TestClient
from x402 import x402Client
from x402.http import HTTPFacilitatorClient
from x402.http.utils import (
    decode_payment_required_header,
    decode_payment_response_header,
    encode_payment_signature_header,
)
from x402.mechanisms.evm.exact.client import ExactEvmScheme as ExactEvmClientScheme

from aetherpay import AetherPay, AetherPayConfig, Route, resolve_network

PAY_TO = "0x209693Bc6afc0C5328bA36FaF03C514EF312287C"
SERVER_KEY = "ap_sk_test_" + "a" * 32
API_URL = "http://localhost:4000"
BASE_SEPOLIA = "eip155:84532"
USDC_BASE_SEPOLIA = "0x036CbD53842c5426634e7929541eC2318f3dCF7e"
TX = "0x" + "ab" * 32


class MockFacilitator:
    """Records every facilitator call; approves and settles everything."""

    def __init__(self) -> None:
        self.calls: list[httpx.Request] = []

    def handler(self, request: httpx.Request) -> httpx.Response:
        self.calls.append(request)
        path = request.url.path.rsplit("/", 1)[-1]
        if path == "supported":
            return httpx.Response(
                200,
                json={
                    "kinds": [{"x402Version": 2, "scheme": "exact", "network": BASE_SEPOLIA}],
                    "extensions": [],
                    "signers": {},
                },
            )
        body = json.loads(request.content)
        payer = body["paymentPayload"]["payload"]["authorization"]["from"]
        if path == "verify":
            return httpx.Response(200, json={"isValid": True, "payer": payer})
        if path == "settle":
            return httpx.Response(
                200, json={"success": True, "transaction": TX, "network": BASE_SEPOLIA, "payer": payer}
            )
        return httpx.Response(404)

    def paths(self) -> list[str]:
        return [c.url.path for c in self.calls]


def make_app(facilitator: MockFacilitator, **config: Any) -> TestClient:
    # trust_env=False: proxy env vars would otherwise take precedence over the mock transport.
    client = httpx.AsyncClient(transport=httpx.MockTransport(facilitator.handler), trust_env=False)
    aether = AetherPay(AetherPayConfig(pay_to_evm=PAY_TO, **config), http_client=client)
    app = FastAPI()

    @app.get("/forecast")
    def forecast() -> dict[str, str]:
        return {"city": "Lagos", "forecast": "sunny"}

    @app.get("/health")
    def health() -> dict[str, bool]:
        return {"ok": True}

    aether.install(app, {"GET /forecast": Route(price="$0.01", description="Daily forecast")})
    return TestClient(app)


@pytest.fixture
def facilitator(monkeypatch: pytest.MonkeyPatch) -> MockFacilitator:
    mock = MockFacilitator()
    # x402 builds a fresh sync client for its startup /supported call (ignoring
    # FacilitatorConfig.http_client), so route that one through the mock as well.
    monkeypatch.setattr(
        HTTPFacilitatorClient,
        "_get_sync_client",
        lambda self: httpx.Client(transport=httpx.MockTransport(mock.handler), trust_env=False),
    )
    return mock


def test_unpaid_request_gets_402_with_price_asset_network(facilitator: MockFacilitator) -> None:
    client = make_app(facilitator, api_key=SERVER_KEY, api_url=API_URL)
    res = client.get("/forecast")
    assert res.status_code == 402
    required = decode_payment_required_header(res.headers["payment-required"])
    option = required.accepts[0]
    assert option.network == BASE_SEPOLIA
    assert option.amount == "10000"  # $0.01 in USDC atomic units (6 decimals)
    assert option.asset.lower() == USDC_BASE_SEPOLIA.lower()
    assert option.pay_to == PAY_TO


def test_free_routes_are_untouched(facilitator: MockFacilitator) -> None:
    client = make_app(facilitator, api_key=SERVER_KEY, api_url=API_URL)
    assert client.get("/health").json() == {"ok": True}


def test_paid_request_is_verified_settled_and_served(facilitator: MockFacilitator) -> None:
    client = make_app(facilitator, api_key=SERVER_KEY, api_url=API_URL)
    required = decode_payment_required_header(client.get("/forecast").headers["payment-required"])

    buyer = Account.create()
    payer = x402Client()
    payer.register("eip155:*", ExactEvmClientScheme(buyer))
    payload = asyncio.run(payer.create_payment_payload(required))

    res = client.get("/forecast", headers={"PAYMENT-SIGNATURE": encode_payment_signature_header(payload)})
    assert res.status_code == 200, res.text
    assert res.json()["forecast"] == "sunny"
    receipt = decode_payment_response_header(res.headers["payment-response"])
    assert receipt.success and receipt.transaction == TX

    verify = next(c for c in facilitator.calls if c.url.path.endswith("/verify"))
    sent = json.loads(verify.content)
    assert sent["paymentPayload"]["payload"]["authorization"]["from"].lower() == buyer.address.lower()
    assert sent["paymentRequirements"]["payTo"] == PAY_TO
    assert any(p.endswith("/settle") for p in facilitator.paths())


def test_hosted_mode_uses_aetherpay_facilitator_with_server_key(facilitator: MockFacilitator) -> None:
    client = make_app(facilitator, api_key=SERVER_KEY, api_url=API_URL)
    client.get("/forecast")
    assert facilitator.calls, "facilitator /supported should be queried"
    for call in facilitator.calls:
        assert str(call.url).startswith(f"{API_URL}/facilitator/")
        assert call.headers["authorization"] == f"Bearer {SERVER_KEY}"


def test_without_key_uses_public_facilitator_and_sends_no_credentials(
    facilitator: MockFacilitator, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv("AETHERPAY_SERVER_KEY", raising=False)
    client = make_app(facilitator)
    assert client.get("/forecast").status_code == 402
    assert facilitator.calls
    for call in facilitator.calls:
        assert str(call.url).startswith("https://x402.org/facilitator/")
        assert "authorization" not in call.headers


@pytest.mark.parametrize(
    ("kwargs", "message"),
    [
        ({"api_key": "ap_ak_" + "b" * 32}, "server key"),
        ({"api_key": SERVER_KEY, "api_url": "http://api.example.com"}, "https"),
        ({"pay_to_evm": "0x123"}, "EVM address"),
        ({"networks": ["mars"]}, "Unknown network"),
    ],
)
def test_config_is_validated(kwargs: dict[str, Any], message: str) -> None:
    base: dict[str, Any] = {"pay_to_evm": PAY_TO, "api_key": None}
    with pytest.raises(ValueError, match=message):
        AetherPayConfig(**{**base, **kwargs})


def test_price_and_network_parsing() -> None:
    with pytest.raises(ValueError, match="Invalid price"):
        Route(price="ten cents")
    assert resolve_network("base") == "eip155:8453"
    assert resolve_network("polygon-amoy") == "eip155:80002"
    assert resolve_network("eip155:42161") == "eip155:42161"
