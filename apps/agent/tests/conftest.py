"""Fakes: a Nacre API WebSocket endpoint and a local vLLM server, both on 127.0.0.1."""

from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncIterator
from dataclasses import dataclass, field
from typing import Any

import pytest
from aiohttp import WSMsgType, web
from aiohttp.test_utils import TestServer

TOKEN = "nat_test-token-0123456789"
VLLM_KEY = "local-vllm-key"


@dataclass
class FakeVllm:
    server: TestServer
    seen: list[dict[str, Any]] = field(default_factory=list)
    release: asyncio.Event = field(default_factory=asyncio.Event)
    slow_cancelled: asyncio.Event = field(default_factory=asyncio.Event)

    @property
    def url(self) -> str:
        return str(self.server.make_url("")).rstrip("/")


@dataclass
class FakeNacre:
    server: TestServer
    frames: asyncio.Queue[dict[str, Any]] = field(default_factory=asyncio.Queue)
    sockets: list[web.WebSocketResponse] = field(default_factory=list)
    auth: list[str | None] = field(default_factory=list)
    refuse_status: int | None = None
    heartbeat_seconds: float = 0.05

    @property
    def url(self) -> str:
        return str(self.server.make_url("/agent/v1/connect")).replace("http", "ws")

    async def next(self, kind: str, wait: float = 5) -> dict[str, Any]:
        while True:
            f = await asyncio.wait_for(self.frames.get(), wait)
            if f.get("t") == kind:
                return f

    async def send(self, frame: dict[str, Any]) -> None:
        await self.sockets[-1].send_str(json.dumps(frame))


@pytest.fixture
async def vllm() -> AsyncIterator[FakeVllm]:
    fake: FakeVllm

    async def health(_: web.Request) -> web.Response:
        return web.Response(status=200)

    async def models(req: web.Request) -> web.Response:
        fake.seen.append({"path": req.path, "headers": dict(req.headers)})
        if req.headers.get("Authorization") != f"Bearer {VLLM_KEY}":
            return web.json_response({"error": "Unauthorized"}, status=401)
        return web.json_response({"data": [{"id": "pearl-ai/Test-8B"}]})

    async def chat(req: web.Request) -> web.StreamResponse:
        body = await req.json()
        fake.seen.append({"path": req.path, "headers": dict(req.headers), "body": body})
        if body.get("slow"):
            res = web.StreamResponse(headers={"content-type": "text/event-stream"})
            await res.prepare(req)
            try:
                await res.write(b"data: first\n\n")
                await asyncio.sleep(30)
            except asyncio.CancelledError:
                fake.slow_cancelled.set()
                raise
            return res
        res = web.StreamResponse(headers={"content-type": "text/event-stream"})
        await res.prepare(req)
        for i in range(3):
            await res.write(f"data: chunk-{i}\n\n".encode())
        await res.write(b"data: " + b"x" * 100_000 + b"\n\n")
        await res.write_eof()
        return res

    app = web.Application()
    app.router.add_get("/health", health)
    app.router.add_get("/v1/models", models)
    app.router.add_post("/v1/chat/completions", chat)
    app.router.add_get("/metrics", health)
    server = TestServer(app, host="127.0.0.1")
    await server.start_server()
    fake = FakeVllm(server)
    yield fake
    await server.close()


@pytest.fixture
async def nacre() -> AsyncIterator[FakeNacre]:
    fake: FakeNacre

    async def connect(req: web.Request) -> web.StreamResponse:
        fake.auth.append(req.headers.get("Authorization"))
        if fake.refuse_status:
            return web.Response(status=fake.refuse_status)
        ws = web.WebSocketResponse()
        await ws.prepare(req)
        fake.sockets.append(ws)
        async for msg in ws:
            if msg.type != WSMsgType.TEXT:
                break
            frame = json.loads(msg.data)
            await fake.frames.put(frame)
            if frame.get("t") == "hello":
                await ws.send_str(
                    json.dumps(
                        {
                            "t": "welcome",
                            "protocol": 1,
                            "endpointId": "ep-1",
                            "model": "pearl-ai/Test-8B",
                            "heartbeatSeconds": fake.heartbeat_seconds,
                        }
                    )
                )
        return ws

    app = web.Application()
    app.router.add_get("/agent/v1/connect", connect)
    server = TestServer(app, host="127.0.0.1")
    await server.start_server()
    fake = FakeNacre(server)
    yield fake
    await server.close()
