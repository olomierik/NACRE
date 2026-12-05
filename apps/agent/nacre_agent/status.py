"""Local status page (http://127.0.0.1:8090 by default; never exposed beyond the box).

GET /            a small HTML page that refreshes itself
GET /status.json the same as JSON
"""

from __future__ import annotations

import html
import time
from typing import Any

from aiohttp import web

from .agent import State
from .gpu import supported


def _ago(ts: float | None) -> str:
    if ts is None:
        return "-"
    s = int(time.time() - ts)
    return f"{s // 3600}h {s % 3600 // 60}m" if s >= 3600 else f"{s // 60}m {s % 60}s"


def _row(label: str, value: Any) -> str:
    return f"<tr><th>{html.escape(label)}</th><td>{html.escape(str(value))}</td></tr>"


def render(state: State) -> str:
    gpus = ", ".join(f"{g.name} ({g.memoryMiB // 1024} GiB, sm {g.computeCap})" for g in state.gpus)
    node = state.node
    if state.pool:
        chain = "Mining through a pool"
    elif node is None:
        chain = "Pearl node not reachable yet"
    elif node["synced"]:
        chain = f"Synced at block {node['height']} ({node['peers']} peers)"
    else:
        chain = f"Syncing: block {node['height']} of {node['headers']} ({node['peers']} peers)"
    rows = [
        _row("Nacre", "Connected" if state.connected else "Not connected"),
        _row("Endpoint", state.endpoint_id or "-"),
        _row("Connected for", _ago(state.connected_since)),
        _row("Last problem", state.last_error or "None"),
        _row("vLLM miner", "Healthy" if state.vllm_healthy else "Starting or down"),
        _row("Model", state.model or "-"),
        _row("GPUs", gpus or "None detected"),
        _row("GPU supported by Pearl's miner", "Yes" if supported(state.gpus) else "No"),
        _row("Pearl chain", chain),
        _row("Requests served", state.served),
        _row("Requests failed", state.failed),
        _row("In flight", state.inflight),
        _row("Agent version", state.version),
        _row("Running for", _ago(state.started_at)),
    ]
    rows += [_row(f"Image: {k}", v) for k, v in sorted(state.images.items())]
    return f"""<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta http-equiv="refresh" content="10">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Nacre agent</title>
<style>
body{{font:15px/1.5 system-ui,sans-serif;background:#0b0b10;color:#e8e6f0;margin:0;padding:32px}}
h1{{font-size:20px;margin:0 0 4px}}p{{color:#9a97a8;margin:0 0 24px}}
table{{border-collapse:collapse;max-width:720px;width:100%}}
th,td{{text-align:left;padding:8px 12px;border-bottom:1px solid #22212c;vertical-align:top}}
th{{color:#9a97a8;font-weight:500;width:40%}}
</style></head><body>
<h1>Nacre agent</h1><p>This page is only reachable from this machine. It refreshes every 10 s.</p>
<table>{"".join(rows)}</table></body></html>"""


def make_app(state: State) -> web.Application:
    async def index(_: web.Request) -> web.Response:
        return web.Response(
            text=render(state),
            content_type="text/html",
            headers={"Cache-Control": "no-store", "X-Frame-Options": "DENY"},
        )

    async def status(_: web.Request) -> web.Response:
        return web.json_response(state.as_dict(), headers={"Cache-Control": "no-store"})

    app = web.Application()
    app.router.add_get("/", index)
    app.router.add_get("/status.json", status)
    return app
