"""AetherPay for Python: x402 payment middleware for FastAPI.

Built on the official ``x402`` package. With a server key, verification and settlement
go through AetherPay's hosted facilitator router (smart routing, failover, analytics and
webhooks); without one, the public x402.org facilitator is used directly.
"""

from .config import AetherPayConfig, Route, resolve_network
from .fastapi import AetherPay

__all__ = ["AetherPay", "AetherPayConfig", "Route", "resolve_network"]
__version__ = "0.1.0"
