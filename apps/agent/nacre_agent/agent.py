"""The agent loop: one outbound WebSocket to Nacre, reconnecting with backoff.

Each ``req`` frame from Nacre becomes one HTTP request to the local vLLM server (only the
paths in protocol.AGENT_PATHS, only on 127.0.0.1), with the agent's own vLLM key. The
response streams back as ``res`` / ``data`` / ``end`` frames.
"""

from __future__ import annotations

import asyncio
import base64
import contextlib
import json
import logging
import random
import time
from dataclasses import dataclass, field
from typing import Any

import aiohttp

from . import __version__
from .config import Config
from .gpu import Gpu
from .node import node_state
from .protocol import (
    AGENT_PATHS,
    DATA_CHUNK_BYTES,
    FORWARDED_HEADERS,
    MAX_FRAME_BYTES,
    METHODS,
    PROTOCOL_VERSION,
    Frame,
)

log = logging.getLogger("nacre_agent")

MAX_INFLIGHT = 32
WELCOME_TIMEOUT_S = 10.0
BACKOFF_MAX_S = 60.0
# Nacre refused the token or the endpoint is suspended: retrying fast won't help.
REFUSED_BACKOFF_S = 300.0
REFUSED_CODES = frozenset({4401, 4403})


class Refused(Exception):
    """Nacre rejected this agent (bad token, suspended endpoint, old protocol)."""


@dataclass
class State:
    """What the status page shows. Holds no secret."""

    version: str = __version__
    started_at: float = field(default_factory=time.time)
    connected: bool = False
    endpoint_id: str | None = None
    last_error: str | None = None
    gpus: list[Gpu] = field(default_factory=list)
    model: str | None = None
    vllm_healthy: bool = False
    node: dict[str, Any] | None = None
    pool: bool = False
    images: dict[str, str] = field(default_factory=dict)
    served: int = 0
    failed: int = 0
    inflight: int = 0
    connected_since: float | None = None

    def as_dict(self) -> dict[str, Any]:
        return {
            "version": self.version,
            "startedAt": self.started_at,
            "connected": self.connected,
            "connectedSince": self.connected_since,
            "endpointId": self.endpoint_id,
            "lastError": self.last_error,
            "gpus": [g.as_dict() for g in self.gpus],
            "model": self.model,
            "vllmHealthy": self.vllm_healthy,
            "node": self.node,
            "pool": self.pool,
            "images": self.images,
            "served": self.served,
            "failed": self.failed,
            "inflight": self.inflight,
        }


class Agent:
    def __init__(self, cfg: Config, state: State, session: aiohttp.ClientSession) -> None:
        self.cfg = cfg
        self.state = state
        self.session = session
        self._tasks: dict[str, asyncio.Task[None]] = {}
        self._send_lock = asyncio.Lock()
        self.state.model = cfg.model
        self.state.pool = cfg.pool
        self.state.images = dict(cfg.images)

    # ---- probes -----------------------------------------------------------------------

    async def probe(self) -> None:
        """Refreshes vLLM health and the node's sync state."""
        try:
            async with self.session.get(
                f"{self.cfg.vllm_url}/health", timeout=aiohttp.ClientTimeout(total=5)
            ) as res:
                self.state.vllm_healthy = res.status == 200
        except (aiohttp.ClientError, TimeoutError):
            self.state.vllm_healthy = False
        if self.cfg.pearld_rpc_url and not self.cfg.pool:
            self.state.node = await node_state(
                self.session,
                self.cfg.pearld_rpc_url,
                self.cfg.pearld_rpc_user,
                self.cfg.pearld_rpc_pass,
            )

    def hello(self) -> Frame:
        return {
            "t": "hello",
            "protocol": PROTOCOL_VERSION,
            "info": {
                "version": self.state.version,
                "gpus": [g.as_dict() for g in self.state.gpus],
                "model": self.state.model,
                "node": self.state.node,
                "pool": self.state.pool,
                "vllmHealthy": self.state.vllm_healthy,
                "images": self.state.images,
            },
        }

    # ---- connection loop --------------------------------------------------------------

    async def run(self, stop: asyncio.Event) -> None:
        """Stays connected until ``stop`` is set."""
        delay = 1.0
        while not stop.is_set():
            welcomed = False
            try:
                welcomed = await self.connect_once(stop)
                self.state.last_error = None if welcomed else self.state.last_error
            except Refused as e:
                self.state.last_error = str(e)
                log.warning("nacre refused the agent: %s", e)
                delay = REFUSED_BACKOFF_S
            except (aiohttp.ClientError, TimeoutError, OSError) as e:
                self.state.last_error = f"connection failed: {type(e).__name__}"
                log.warning("connection to nacre failed: %s", type(e).__name__)
            finally:
                self.state.connected = False
                self.state.connected_since = None
            if stop.is_set():
                break
            if welcomed:
                delay = 1.0
            wait = min(delay, BACKOFF_MAX_S) * random.uniform(0.8, 1.2)  # noqa: S311
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(stop.wait(), timeout=wait)
            if delay < REFUSED_BACKOFF_S:
                delay = min(delay * 2, BACKOFF_MAX_S)

    async def connect_once(self, stop: asyncio.Event) -> bool:
        """One session. Returns whether Nacre welcomed the agent."""
        await self.probe()
        try:
            ws = await self.session.ws_connect(
                self.cfg.connect_url,
                headers={"Authorization": f"Bearer {self.cfg.token}"},
                max_msg_size=MAX_FRAME_BYTES,
                heartbeat=None,
                timeout=aiohttp.ClientWSTimeout(ws_close=10),
            )
        except aiohttp.WSServerHandshakeError as e:
            if e.status in (401, 403):
                raise Refused(
                    "the agent token is invalid" if e.status == 401 else "endpoint suspended"
                ) from e
            raise
        async with ws:
            await self._send(ws, self.hello())
            msg = await asyncio.wait_for(ws.receive(), timeout=WELCOME_TIMEOUT_S)
            if msg.type != aiohttp.WSMsgType.TEXT:
                self._check_close(ws)
                return False
            welcome = json.loads(msg.data)
            if welcome.get("t") != "welcome":
                return False
            self.state.endpoint_id = str(welcome.get("endpointId"))
            self.state.connected = True
            self.state.connected_since = time.time()
            log.info("connected to nacre as endpoint %s", self.state.endpoint_id)
            interval = float(welcome.get("heartbeatSeconds", 15))
            beat = asyncio.create_task(self._heartbeats(ws, interval))
            stopper = asyncio.create_task(stop.wait())
            try:
                await self._read(ws, stopper)
            finally:
                beat.cancel()
                stopper.cancel()
                for task in list(self._tasks.values()):
                    task.cancel()
                self._tasks.clear()
                self.state.inflight = 0
            self._check_close(ws)
            return True

    def _check_close(self, ws: aiohttp.ClientWebSocketResponse) -> None:
        if ws.close_code in REFUSED_CODES:
            raise Refused("the agent token was revoked or the endpoint suspended")
        if ws.close_code == 4426:
            raise Refused("this agent is too old for Nacre; it will update on its own")

    async def _read(self, ws: aiohttp.ClientWebSocketResponse, stopper: asyncio.Task[Any]) -> None:
        while True:
            receive = asyncio.create_task(ws.receive())
            done, _ = await asyncio.wait({receive, stopper}, return_when=asyncio.FIRST_COMPLETED)
            if stopper in done:
                receive.cancel()
                await ws.close()
                return
            msg = receive.result()
            if msg.type != aiohttp.WSMsgType.TEXT:
                return
            try:
                frame = json.loads(msg.data)
            except ValueError:
                continue
            kind = frame.get("t")
            if kind == "req":
                self._start(ws, frame)
            elif kind == "cancel":
                task = self._tasks.pop(str(frame.get("id")), None)
                if task:
                    task.cancel()
                    self.state.inflight = len(self._tasks)

    async def _heartbeats(self, ws: aiohttp.ClientWebSocketResponse, interval: float) -> None:
        while True:
            await asyncio.sleep(interval)
            await self.probe()
            await self._send(
                ws,
                {
                    "t": "hb",
                    "vllmHealthy": self.state.vllm_healthy,
                    "node": self.state.node,
                    "inflight": len(self._tasks),
                },
            )

    async def _send(self, ws: aiohttp.ClientWebSocketResponse, frame: Frame) -> None:
        async with self._send_lock:
            await ws.send_str(json.dumps(frame, separators=(",", ":")))

    # ---- requests ---------------------------------------------------------------------

    def _start(self, ws: aiohttp.ClientWebSocketResponse, frame: Frame) -> None:
        req_id = str(frame.get("id", ""))
        if not req_id or req_id in self._tasks:
            return
        task = asyncio.create_task(self._forward(ws, req_id, frame))
        self._tasks[req_id] = task
        self.state.inflight = len(self._tasks)

        def done(_: asyncio.Task[None]) -> None:
            self._tasks.pop(req_id, None)
            self.state.inflight = len(self._tasks)

        task.add_done_callback(done)

    async def _forward(self, ws: aiohttp.ClientWebSocketResponse, req_id: str, f: Frame) -> None:
        method = str(f.get("method", ""))
        path = str(f.get("path", ""))
        if path not in AGENT_PATHS or method not in METHODS:
            await self._send(ws, {"t": "err", "id": req_id, "message": "path not allowed"})
            return
        if len(self._tasks) > MAX_INFLIGHT:
            await self._send(ws, {"t": "err", "id": req_id, "message": "agent busy"})
            return
        given = f.get("headers")
        headers = {
            str(k): str(v)
            for k, v in (given.items() if isinstance(given, dict) else [])
            if str(k).lower() in FORWARDED_HEADERS
        }
        headers["Authorization"] = f"Bearer {self.cfg.vllm_key}"
        body = f.get("body")
        try:
            async with self.session.request(
                method,
                f"{self.cfg.vllm_url}{path}",
                headers=headers,
                data=body.encode() if isinstance(body, str) else None,
                timeout=aiohttp.ClientTimeout(total=None, sock_connect=5, sock_read=600),
                allow_redirects=False,
            ) as res:
                await self._send(
                    ws,
                    {
                        "t": "res",
                        "id": req_id,
                        "status": res.status,
                        "headers": {"content-type": res.headers.get("content-type", "")},
                    },
                )
                async for chunk in res.content.iter_chunked(DATA_CHUNK_BYTES):
                    await self._send(
                        ws, {"t": "data", "id": req_id, "b64": base64.b64encode(chunk).decode()}
                    )
            await self._send(ws, {"t": "end", "id": req_id})
            self.state.served += 1
        except asyncio.CancelledError:
            raise
        except (aiohttp.ClientError, TimeoutError):
            self.state.failed += 1
            with contextlib.suppress(aiohttp.ClientError, ConnectionError):
                await self._send(ws, {"t": "err", "id": req_id, "message": "vLLM is not reachable"})
