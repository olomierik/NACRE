"""Pearl node sync state, for the status page and heartbeats.

pearld's getblockchaininfo returns ``blocks``, ``headers`` and ``initialblockdownload``
(omitted when false); getconnectioncount returns the peer count
(pearl@88b0d21 node/btcjson/chainsvrresults.go GetBlockChainInfoResult).
"""

from __future__ import annotations

from typing import Any

import aiohttp


async def _call(
    session: aiohttp.ClientSession, url: str, headers: dict[str, str], method: str
) -> Any:
    body = {"jsonrpc": "1.0", "id": "nacre-agent", "method": method, "params": []}
    async with session.post(
        url, json=body, headers=headers, timeout=aiohttp.ClientTimeout(total=5)
    ) as res:
        data = await res.json(content_type=None)
    if not isinstance(data, dict) or data.get("error"):
        raise RuntimeError(f"{method} failed")
    return data.get("result")


async def node_state(
    session: aiohttp.ClientSession, url: str, user: str | None, password: str | None
) -> dict[str, Any] | None:
    """{height, headers, synced, peers}, or None when the node can't be reached."""
    auth = {"Authorization": aiohttp.encode_basic_auth(user, password or "")} if user else {}
    try:
        info = await _call(session, url, auth, "getblockchaininfo")
        peers = await _call(session, url, auth, "getconnectioncount")
        height = int(info["blocks"])
        headers = int(info["headers"])
    except (aiohttp.ClientError, TimeoutError, RuntimeError, KeyError, TypeError, ValueError):
        return None
    return {
        "height": height,
        "headers": headers,
        "synced": not info.get("initialblockdownload", False) and height >= headers,
        "peers": int(peers) if isinstance(peers, int) else 0,
    }
