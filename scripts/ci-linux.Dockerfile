FROM ubuntu:24.04

ENV DEBIAN_FRONTEND=noninteractive \
    CI=true \
    MISE_YES=1 \
    PATH="/root/.local/share/mise/shims:/root/.local/bin:${PATH}"

RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates \
      curl \
      git \
      tar \
      unzip \
      xz-utils \
    && rm -rf /var/lib/apt/lists/*

RUN curl -fsSL https://mise.run | sh \
    && mise use -g node@22

WORKDIR /tmp/ci-bootstrap
COPY mise.toml ./
RUN mise trust -q /tmp/ci-bootstrap/mise.toml \
    && mise install backlog bun biome prettier shellcheck betterleaks task varlock

COPY package.json bun.lock ./
COPY apps ./apps
COPY packages ./packages

RUN mise exec bun -- bun install --frozen-lockfile \
    && mise exec bun -- bunx playwright install --with-deps chromium \
    && rm -rf /tmp/ci-bootstrap /var/lib/apt/lists/*

WORKDIR /workspace
