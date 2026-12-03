# Claude Code alone, for the bench's control arm (bare-arm.ts). The version is a build argument so the control can run
# the Claude Code the sandbox image bundles and the one ADEMark's own control ran.
FROM node:24.21.0-trixie-slim@sha256:173f125896c3b47ddf056734c7ea789d04595a6a08769a8f78e0df642781fb66
ARG CLAUDE_CODE_VERSION
RUN apt-get update && apt-get install -y --no-install-recommends tmux git ca-certificates procps \
 && rm -rf /var/lib/apt/lists/* \
 && npm install -g @anthropic-ai/claude-code@${CLAUDE_CODE_VERSION} && claude --version
ENV TERM=xterm-256color LANG=C.UTF-8
WORKDIR /arena
CMD ["sleep", "infinity"]
