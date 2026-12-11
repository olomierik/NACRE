"""FastAPI service that charges per call in USDC via x402.

    pip install -e ../../python/aetherpay-fastapi uvicorn
    PAY_TO=0xYourAddress AETHERPAY_SERVER_KEY=ap_sk_... uvicorn main:app --port 3004

Without AETHERPAY_SERVER_KEY it uses the x402.org testnet facilitator directly.
"""

import os

from fastapi import FastAPI

from aetherpay import AetherPay, Route

app = FastAPI(title="Paid forecast API")

aether = AetherPay(
    pay_to_evm=os.environ["PAY_TO"],
    networks=os.environ.get("NETWORKS", "base-sepolia").split(","),
)
aether.install(
    app,
    {
        "GET /forecast": Route(price="$0.01", description="Three-day forecast"),
        "GET /premium/*": "$0.25",
    },
)


@app.get("/forecast")
def forecast(city: str = "Lagos") -> dict[str, object]:
    return {"city": city, "days": [{"high": 31, "low": 24, "sky": "sunny"}]}


@app.get("/premium/report")
def report() -> dict[str, str]:
    return {"report": "Stablecoin volumes rose 12% week over week."}


@app.get("/health")
def health() -> dict[str, bool]:
    return {"ok": True}
