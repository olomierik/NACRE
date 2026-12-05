"""GPU detection with nvidia-smi.

Pearl's vLLM miner kernels are built only for compute capability 9.0 (Hopper: H100, H200,
GH200): pearl@88b0d21 miner/pearl-gemm/setup.py sets ``arch=compute_90a,code=sm_90a``.
"""

from __future__ import annotations

import shutil
import subprocess
from collections.abc import Callable, Sequence
from dataclasses import asdict, dataclass

SUPPORTED_COMPUTE_CAPS = frozenset({"9.0"})
QUERY = "name,memory.total,compute_cap,driver_version"


@dataclass(frozen=True)
class Gpu:
    name: str
    # camelCase: the wire names of protocol.ts.
    memoryMiB: int
    computeCap: str
    driver: str

    def as_dict(self) -> dict[str, object]:
        return asdict(self)


Runner = Callable[[Sequence[str]], str]


def _run(args: Sequence[str]) -> str:
    return subprocess.run(  # noqa: S603 (fixed argv, no shell)
        list(args), check=True, capture_output=True, text=True, timeout=15
    ).stdout


def parse(output: str) -> list[Gpu]:
    """Parses ``nvidia-smi --query-gpu=QUERY --format=csv,noheader,nounits``."""
    gpus = []
    for line in output.strip().splitlines():
        parts = [p.strip() for p in line.split(",")]
        if len(parts) != 4:
            continue
        name, memory, cap, driver = parts
        try:
            mib = int(float(memory))
        except ValueError:
            mib = 0
        gpus.append(Gpu(name=name, memoryMiB=mib, computeCap=cap, driver=driver))
    return gpus


def detect(run: Runner = _run) -> list[Gpu]:
    """The GPUs nvidia-smi reports; empty when there is no driver or no GPU."""
    if run is _run and shutil.which("nvidia-smi") is None:
        return []
    try:
        out = run(["nvidia-smi", f"--query-gpu={QUERY}", "--format=csv,noheader,nounits"])
    except (OSError, subprocess.SubprocessError):
        return []
    return parse(out)


def supported(gpus: list[Gpu]) -> bool:
    return bool(gpus) and all(g.computeCap in SUPPORTED_COMPUTE_CAPS for g in gpus)
