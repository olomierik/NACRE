"""Entry point: ``python -m nacre_agent`` (the Docker image's command)."""

from __future__ import annotations

import asyncio
import logging
import signal
import sys

import aiohttp
from aiohttp import web

from . import __version__
from .agent import Agent, State
from .config import Config, ConfigError
from .gpu import detect, supported
from .status import make_app

log = logging.getLogger("nacre_agent")


async def serve() -> None:
    cfg = Config.from_env()
    state = State(gpus=detect())
    if not supported(state.gpus):
        # Still connect: Nacre's checks decide, and the status page explains the problem.
        log.warning("no GPU with compute capability 9.0 found; Pearl's miner needs Hopper GPUs")
    runner = web.AppRunner(make_app(state), access_log=None)
    await runner.setup()
    await web.TCPSite(runner, cfg.status_host, cfg.status_port).start()
    log.info(
        "nacre agent %s; status page on http://%s:%d", __version__, cfg.status_host, cfg.status_port
    )

    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        loop.add_signal_handler(sig, stop.set)
    try:
        async with aiohttp.ClientSession() as session:
            await Agent(cfg, state, session).run(stop)
    finally:
        await runner.cleanup()


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    try:
        asyncio.run(serve())
    except ConfigError as e:
        print(f"nacre-agent: {e}", file=sys.stderr)
        sys.exit(2)


if __name__ == "__main__":
    main()
