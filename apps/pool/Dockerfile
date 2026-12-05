# syntax=docker/dockerfile:1
#
# Nacre mining pool. Build context: apps/pool.
#
# The share verifier is pearld's own (node/zkpow, -tags zkpow), which links Pearl's Rust
# zk-pow library. We build it from Pearl's source at the pinned commit, the same way Pearl's
# node/Dockerfile and Taskfile.yml (build:zk-cache, build:zk-gobind) do.

ARG PEARL_COMMIT=81327bd264529c8482991980bb15ed74808f067e

FROM rust:1.96.1-alpine AS rust-toolchain

FROM golang:1.26.10-alpine AS toolchain
RUN apk add --no-cache git build-base musl-dev openssl-dev pkgconfig
COPY --from=rust-toolchain /usr/local/cargo /usr/local/cargo
COPY --from=rust-toolchain /usr/local/rustup /usr/local/rustup
ENV PATH="/usr/local/cargo/bin:${PATH}" \
    RUSTUP_HOME=/usr/local/rustup \
    CARGO_HOME=/usr/local/cargo

# ===== Pearl source and the zk-pow verifier library (cached until the commit changes) =====
FROM toolchain AS pearl
ARG PEARL_COMMIT
WORKDIR /pearl
RUN git init -q . \
 && git remote add origin https://github.com/pearl-research-labs/pearl.git \
 && git fetch -q --depth 1 origin "${PEARL_COMMIT}" \
 && git checkout -q FETCH_HEAD
RUN cd zk-pow && cargo run --release --no-default-features --bin build_cache \
      src/v4/api/v4_cache.bin src/v2/circuit/v2_cache.bin src/v1/v1_cache.bin
RUN cd zk-pow/bindings/go && cargo build --release

# ===== Pool binary =====
FROM pearl AS builder
WORKDIR /src
COPY go.mod go.sum ./
# Use the Pearl checkout above (it holds the built library cgo links against).
RUN go mod edit -replace github.com/pearl-research-labs/pearl=/pearl && go mod download
COPY . .
RUN go mod edit -replace github.com/pearl-research-labs/pearl=/pearl
ENV CGO_ENABLED=1 CGO_LDFLAGS_ALLOW=".*zk_pow_ffi.*"
RUN go test -tags zkpow -count=1 ./... \
 && go build -tags zkpow -trimpath -ldflags="-s -w" -o /out/pool ./cmd/pool

# ===== Runtime =====
FROM alpine:3.24
RUN apk add --no-cache ca-certificates libgcc libstdc++ \
 && adduser -D -H -u 10001 pool
COPY --from=builder /out/pool /usr/local/bin/pool
USER pool
# 3333 Stratum (TCP), 8080 /health
EXPOSE 3333 8080
ENTRYPOINT ["pool"]
