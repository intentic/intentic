# Grok Build, xAI's `grok` CLI, which the daemon spawns as `grok agent stdio` to serve a Grok turn on the CLI's own loop
# over the Agent Client Protocol (runtimes/grok-build/). Its source is Apache-2.0 (xai-org/grok-build); the binary is
# xAI's own build, fetched from xAI's CDN as its installer does (https://x.ai/cli/install.sh), never re-hosted. A pack
# rather than part of the standard profile because only a sandbox that signs an xAI account into it runs it, and the
# binary is ~170 MB: Connect installs this pin into the engine store, and once an account is on disk the owner's overlay
# bakes the same copy (runtimes/grok-build `packs`). The daemon sets GROK_DISABLE_AUTOUPDATER, so the pin is what runs.
# xAI names its builds `linux-x86_64` and `linux-aarch64`, the kernel's own words. It publishes no checksum, so each
# build's sha256 is the one recorded beside the version in engines.json, and a download that differs fails the build.
# ponytail: engines.json blesses this pin; bump-engines.mjs moves both.
RUN version=1.0.116 \
    && case "$(uname -m)" in \
        x86_64) arch=x86_64; sha=042653b4480e9f43e7de448e0fb79a10c720dd85109c316ff7202fb6f5b77861 ;; \
        aarch64 | arm64) arch=aarch64; sha=022c2aa1f02922cdb19cb2cfbc39830bb6fae21c3e53147cb4bffb08f22d86ce ;; \
        *) echo "grok-build: xAI publishes no Linux build for $(uname -m)" >&2; exit 1 ;; \
    esac \
    && curl -fsSL --retry 5 --retry-all-errors "https://x.ai/cli/grok-${version}-linux-${arch}.gz" -o /tmp/grok.gz \
    && echo "${sha}  /tmp/grok.gz" | sha256sum -c - \
    && gzip -dc /tmp/grok.gz > /usr/local/bin/grok \
    && rm -f /tmp/grok.gz \
    && chmod 0755 /usr/local/bin/grok \
    && grok --version
