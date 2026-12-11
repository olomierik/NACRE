"""FastAPI integration.

    from aetherpay import AetherPay

    aether = AetherPay(pay_to_evm="0x...", networks=["base"])   # reads AETHERPAY_SERVER_KEY
    aether.install(app, {"GET /forecast": "$0.01"})

Unpaid requests to a paid route get HTTP 402 with a ``PAYMENT-REQUIRED`` header (price,
asset, CAIP-2 network, payTo). Paid requests are verified and settled by the facilitator
before or after your handler runs, as the x402 middleware defines.
"""

from __future__ import annotations

import logging
from collections.abc import Mapping
from typing import Any

from fastapi import FastAPI
from x402.http import (
    CreateHeadersAuthProvider,
    FacilitatorConfig,
    HTTPFacilitatorClient,
    PaymentOption,
    RouteConfig,
)
from x402.http.middleware.fastapi import PaymentMiddlewareASGI
from x402.mechanisms.evm.exact.server import ExactEvmScheme
from x402.server import x402ResourceServer

from .config import AetherPayConfig, Route, is_svm, resolve_network

logger = logging.getLogger("aetherpay")

RouteSpec = str | Route
"""``"$0.01"`` or a :class:`Route`."""


class AetherPay:
    """x402 seller middleware with AetherPay hosted routing and analytics."""

    def __init__(
        self,
        config: AetherPayConfig | None = None,
        *,
        http_client: Any = None,
        **kwargs: Any,
    ) -> None:
        self.config = config or AetherPayConfig(**kwargs)
        self.facilitator = HTTPFacilitatorClient(self._facilitator_config(http_client))
        self.server = x402ResourceServer(self.facilitator)
        # x402 2.31 scheme classes do not match its own SchemeNetworkServer protocol
        # under strict mypy (payment_flows typing); they are the documented usage.
        self.server.register("eip155:*", ExactEvmScheme())  # type: ignore[no-untyped-call, arg-type]
        if any(is_svm(n) for n in self.config.networks):
            try:
                from x402.mechanisms.svm.exact.server import ExactSvmScheme
            except ImportError as e:  # pragma: no cover - depends on installed extras
                raise ImportError("Solana support needs: pip install 'aetherpay-fastapi[svm]'") from e
            self.server.register("solana:*", ExactSvmScheme())  # type: ignore[arg-type]
        if self.config.hosted:
            logger.info("aetherpay: hosted facilitator at %s/facilitator", self.config.api_url)
        else:
            logger.warning(
                "aetherpay: no AETHERPAY_SERVER_KEY, using %s directly (no analytics or webhooks)",
                self.config.facilitator_url,
            )

    def _facilitator_config(self, http_client: Any) -> FacilitatorConfig:
        if not self.config.hosted:
            return FacilitatorConfig(
                url=self.config.facilitator_url,
                timeout=self.config.timeout_seconds,
                http_client=http_client,
            )
        key = self.config.api_key

        def headers() -> dict[str, dict[str, str]]:
            auth = {"Authorization": f"Bearer {key}"}
            return {"verify": auth, "settle": auth, "supported": auth}

        return FacilitatorConfig(
            url=f"{self.config.api_url.rstrip('/')}/facilitator",
            timeout=self.config.timeout_seconds,
            http_client=http_client,
            auth_provider=CreateHeadersAuthProvider(headers),
            identifier="aetherpay",
        )

    def routes(self, routes: Mapping[str, RouteSpec]) -> dict[str, RouteConfig]:
        """Converts ``{"GET /path": "$0.01" | Route}`` to x402 route configs."""
        out: dict[str, RouteConfig] = {}
        for pattern, spec in routes.items():
            route = Route(price=spec) if isinstance(spec, str) else spec
            networks = route.networks or self.config.networks

            accepts = [
                PaymentOption(
                    scheme="exact",
                    pay_to=self.config.pay_to_for(n, route.pay_to),
                    price=route.price if route.price.startswith("$") else f"${route.price}",
                    network=n,
                    max_timeout_seconds=route.max_timeout_seconds,
                )
                for n in (resolve_network(x) for x in networks)
            ]
            out[pattern] = RouteConfig(
                accepts=accepts,
                description=route.description,
                mime_type=route.mime_type,
            )
        return out

    def install(self, app: FastAPI, routes: Mapping[str, RouteSpec]) -> None:
        """Adds the payment middleware to ``app`` for the given routes."""
        app.add_middleware(PaymentMiddlewareASGI, routes=self.routes(routes), server=self.server)
