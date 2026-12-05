"""Nacre agent protocol, version 1. Mirrors apps/api/src/modules/agents/protocol.ts.

The agent opens an outbound WebSocket to the API (no inbound port), sends ``hello``, waits for
``welcome``, then sends ``hb`` every ``heartbeatSeconds``. The API sends ``req`` frames; the
agent forwards each to the local vLLM server and answers with ``res``, ``data`` (base64 body
bytes) and ``end`` (or ``err``). ``cancel`` stops a request.
"""

from __future__ import annotations

from typing import Any, Final

PROTOCOL_VERSION: Final = 1
# Only these vLLM paths are reachable through the agent (vLLM v0.20.2 OpenAI server).
AGENT_PATHS: Final = frozenset({"/health", "/v1/models", "/v1/chat/completions"})
METHODS: Final = frozenset({"GET", "POST"})
# Request headers the agent passes on; it sets Authorization itself.
FORWARDED_HEADERS: Final = ("accept", "content-type")
MAX_FRAME_BYTES: Final = 1024 * 1024
# Body bytes per data frame (base64 grows them by a third, well under MAX_FRAME_BYTES).
DATA_CHUNK_BYTES: Final = 64 * 1024

Frame = dict[str, Any]
