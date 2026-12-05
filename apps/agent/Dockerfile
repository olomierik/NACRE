# The Nacre agent image (ghcr.io/<owner>/nacre-agent), built by
# .github/workflows/agent-release.yml on agent-v* tags. Build context: apps/agent.
FROM python:3.11-slim AS build
COPY --from=ghcr.io/astral-sh/uv:0.11.32 /uv /usr/local/bin/uv
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy UV_PYTHON_DOWNLOADS=never
WORKDIR /app
# Dependencies first (exact versions from uv.lock), then the agent itself.
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project
COPY nacre_agent ./nacre_agent
RUN uv sync --frozen --no-dev --no-editable

FROM python:3.11-slim
RUN useradd --system --uid 10001 --no-create-home nacre
COPY --from=build /app/.venv /app/.venv
ENV PATH=/app/.venv/bin:$PATH PYTHONUNBUFFERED=1
# No secrets in the image: the installer passes them in through agent.env.
USER nacre
CMD ["python", "-m", "nacre_agent"]
