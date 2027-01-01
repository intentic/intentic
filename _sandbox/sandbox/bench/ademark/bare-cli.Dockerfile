# Claude Code alone, for the bench's control arm (bare-arm.ts). The version is a build argument so the control can run
# the Claude Code the sandbox image bundles and the one ADEMark's own control ran.
FROM node:24.24.0-trixie-slim@sha256:fc3d17e5f2086c620cceb5410af6a7b1e44e6e3079865fbd991101784c896fe6
ARG CLAUDE_CODE_VERSION
RUN apt-get update && apt-get install -y --no-install-recommends tmux git ca-certificates procps \
 && rm -rf /var/lib/apt/lists/* \
 && npm install -g @anthropic-ai/claude-code@${CLAUDE_CODE_VERSION} && claude --version
ENV TERM=xterm-256color LANG=C.UTF-8
WORKDIR /arena
CMD ["sleep", "infinity"]
