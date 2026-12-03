from __future__ import annotations

import asyncio
import base64
import contextlib
import json
from collections.abc import AsyncIterator
from typing import Any

import aiohttp
import pytest
from aiohttp import web
from aiohttp.test_utils import TestServer

from nacre_agent.agent import Agent, Refused, State
from nacre_agent.config import Config
from nacre_agent.gpu import parse
from nacre_agent.node import node_state
from nacre_agent.status import make_app, render

from .conftest import TOKEN, VLLM_KEY, FakeNacre, FakeVllm


def config(nacre: FakeNacre, vllm: FakeVllm, **extra: str) -> Config:
    return Config.from_env(
        {
            "NACRE_CONNECT_URL": nacre.url,
            "NACRE_TOKEN": TOKEN,
            "VLLM_URL": vllm.url,
            "VLLM_API_KEY": VLLM_KEY,
            "MODEL": "pearl-ai/Test-8B",
            "IMAGE_AGENT": "ghcr.io/olomierik/nacre-agent:latest",
            **extra,
        }
    )


@pytest.fixture
async def running(
    nacre: FakeNacre, vllm: FakeVllm
) -> AsyncIterator[tuple[Agent, asyncio.Event, asyncio.Task[None]]]:
    async with aiohttp.ClientSession() as session:
        state = State(gpus=parse("NVIDIA H100 80GB HBM3, 81559, 9.0, 570.1\n"))
        agent = Agent(config(nacre, vllm), state, session)
        stop = asyncio.Event()
        task = asyncio.create_task(agent.run(stop))
        yield agent, stop, task
        stop.set()
        with contextlib.suppress(TimeoutError):
            await asyncio.wait_for(task, 5)


async def body_of(nacre: FakeNacre, req_id: str) -> tuple[dict[str, Any], bytes]:
    res = await nacre.next("res")
    assert res["id"] == req_id
    chunks = b""
    while True:
        f = await asyncio.wait_for(nacre.frames.get(), 5)
        if f["t"] == "data":
            assert f["id"] == req_id
            chunks += base64.b64decode(f["b64"])
        elif f["t"] == "end":
            return res, chunks
        elif f["t"] == "err":
            raise AssertionError(f["message"])


async def test_says_hello_then_beats(
    running: tuple[Agent, asyncio.Event, asyncio.Task[None]], nacre: FakeNacre
) -> None:
    agent, _, _ = running
    hello = await nacre.next("hello")
    assert nacre.auth == [f"Bearer {TOKEN}"]
    assert hello["protocol"] == 1
    assert hello["info"]["gpus"][0]["computeCap"] == "9.0"
    assert hello["info"]["model"] == "pearl-ai/Test-8B"
    assert hello["info"]["vllmHealthy"] is True
    assert hello["info"]["images"] == {"agent": "ghcr.io/olomierik/nacre-agent:latest"}
    hb = await nacre.next("hb")
    assert hb == {"t": "hb", "vllmHealthy": True, "node": None, "inflight": 0}
    assert agent.state.connected
    assert agent.state.endpoint_id == "ep-1"


async def test_forwards_requests_with_its_own_key_and_streams_back(
    running: tuple[Agent, asyncio.Event, asyncio.Task[None]], nacre: FakeNacre, vllm: FakeVllm
) -> None:
    await nacre.next("hello")
    await nacre.send(
        {
            "t": "req",
            "id": "r1",
            "method": "POST",
            "path": "/v1/chat/completions",
            "headers": {
                "content-type": "application/json",
                "authorization": "Bearer nmk_not_for_vllm",
                "x-forwarded-for": "1.2.3.4",
            },
            "body": json.dumps({"model": "pearl-ai/Test-8B", "stream": True}),
        }
    )
    res, body = await body_of(nacre, "r1")
    assert res["status"] == 200
    assert res["headers"]["content-type"].startswith("text/event-stream")
    text = body.decode()
    assert text.startswith("data: chunk-0\n\ndata: chunk-1\n\ndata: chunk-2\n\n")
    assert len(body) > 100_000  # split across several data frames, reassembled in order
    seen = vllm.seen[-1]
    assert seen["headers"]["Authorization"] == f"Bearer {VLLM_KEY}"
    assert "X-Forwarded-For" not in seen["headers"]
    assert seen["body"] == {"model": "pearl-ai/Test-8B", "stream": True}
    assert running[0].state.served == 1


async def test_refuses_paths_and_methods_outside_the_allow_list(
    running: tuple[Agent, asyncio.Event, asyncio.Task[None]], nacre: FakeNacre, vllm: FakeVllm
) -> None:
    await nacre.next("hello")
    for i, (method, path) in enumerate(
        [("GET", "/metrics"), ("DELETE", "/v1/models"), ("GET", "/../health"), ("GET", "http://x")]
    ):
        await nacre.send(
            {"t": "req", "id": f"bad{i}", "method": method, "path": path, "headers": {}}
        )
        err = await nacre.next("err")
        assert err == {"t": "err", "id": f"bad{i}", "message": "path not allowed"}
    assert vllm.seen == []


async def test_cancel_stops_the_vllm_request(
    running: tuple[Agent, asyncio.Event, asyncio.Task[None]], nacre: FakeNacre, vllm: FakeVllm
) -> None:
    agent = running[0]
    await nacre.next("hello")
    await nacre.send(
        {
            "t": "req",
            "id": "slow",
            "method": "POST",
            "path": "/v1/chat/completions",
            "headers": {"content-type": "application/json"},
            "body": json.dumps({"slow": True}),
        }
    )
    await nacre.next("data")
    assert agent.state.inflight == 1
    await nacre.send({"t": "cancel", "id": "slow"})
    await asyncio.wait_for(vllm.slow_cancelled.wait(), 5)
    assert agent.state.inflight == 0


async def test_reports_vllm_down(nacre: FakeNacre, vllm: FakeVllm) -> None:
    async with aiohttp.ClientSession() as session:
        cfg = config(nacre, vllm, VLLM_URL="http://127.0.0.1:9")
        agent = Agent(cfg, State(), session)
        stop = asyncio.Event()
        task = asyncio.create_task(agent.run(stop))
        hello = await nacre.next("hello")
        assert hello["info"]["vllmHealthy"] is False
        await nacre.send({"t": "req", "id": "r", "method": "GET", "path": "/health", "headers": {}})
        assert await nacre.next("err") == {
            "t": "err",
            "id": "r",
            "message": "vLLM is not reachable",
        }
        stop.set()
        await asyncio.wait_for(task, 5)


async def test_reconnects_after_the_connection_drops(
    running: tuple[Agent, asyncio.Event, asyncio.Task[None]], nacre: FakeNacre
) -> None:
    await nacre.next("hello")
    await nacre.sockets[-1].close()
    await nacre.next("hello", wait=10)
    assert len(nacre.sockets) == 2


async def test_gives_up_quickly_when_refused(nacre: FakeNacre, vllm: FakeVllm) -> None:
    async with aiohttp.ClientSession() as session:
        agent = Agent(config(nacre, vllm), State(), session)
        nacre.refuse_status = 401
        with pytest.raises(Refused, match="token is invalid"):
            await agent.connect_once(asyncio.Event())
        nacre.refuse_status = 403
        with pytest.raises(Refused, match="suspended"):
            await agent.connect_once(asyncio.Event())


async def test_close_code_4401_means_refused(nacre: FakeNacre, vllm: FakeVllm) -> None:
    async with aiohttp.ClientSession() as session:
        agent = Agent(config(nacre, vllm), State(), session)
        stop = asyncio.Event()
        task = asyncio.create_task(agent.connect_once(stop))
        await nacre.next("hello")
        await nacre.sockets[-1].close(code=4401, message=b"revoked")
        with pytest.raises(Refused, match="revoked"):
            await asyncio.wait_for(task, 5)


async def test_node_state_reads_pearld_rpc() -> None:
    calls: list[str] = []

    async def rpc(req: web.Request) -> web.Response:
        body = await req.json()
        calls.append(body["method"])
        assert req.headers["Authorization"].startswith("Basic ")
        result: Any = (
            {"chain": "mainnet", "blocks": 100, "headers": 250, "initialblockdownload": True}
            if body["method"] == "getblockchaininfo"
            else 8
        )
        return web.json_response({"result": result, "error": None, "id": body["id"]})

    app = web.Application()
    app.router.add_post("/", rpc)
    server = TestServer(app, host="127.0.0.1")
    await server.start_server()
    try:
        async with aiohttp.ClientSession() as session:
            url = str(server.make_url("/"))
            state = await node_state(session, url, "u", "p")
            assert state == {"height": 100, "headers": 250, "synced": False, "peers": 8}
            assert calls == ["getblockchaininfo", "getconnectioncount"]
            assert await node_state(session, "http://127.0.0.1:9/", "u", "p") is None
    finally:
        await server.close()


async def test_status_page_escapes_and_never_shows_secrets(
    running: tuple[Agent, asyncio.Event, asyncio.Task[None]], nacre: FakeNacre
) -> None:
    agent = running[0]
    await nacre.next("hb")
    agent.state.last_error = "<script>alert(1)</script>"
    page = render(agent.state)
    assert "&lt;script&gt;" in page
    assert "<script>" not in page
    assert "Connected" in page
    server = TestServer(make_app(agent.state), host="127.0.0.1")
    await server.start_server()
    try:
        async with aiohttp.ClientSession() as session:
            async with session.get(server.make_url("/status.json")) as res:
                data = await res.json()
            async with session.get(server.make_url("/")) as res:
                html = await res.text()
        assert data["connected"] is True
        assert data["gpus"][0]["name"] == "NVIDIA H100 80GB HBM3"
        for text in (json.dumps(data), html):
            assert TOKEN not in text
            assert VLLM_KEY not in text
    finally:
        await server.close()
