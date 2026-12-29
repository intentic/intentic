# Grok Build, xAI's `grok` CLI, which the daemon spawns as `grok agent stdio` to serve a Grok turn on the CLI's own loop
# over the Agent Client Protocol (runtimes/grok-build/). Its source is Apache-2.0 (xai-org/grok-build); the binary is
# xAI's own build, fetched from xAI's CDN as its installer does (https://x.ai/cli/install.sh), never re-hosted. A pack
# rather than part of the standard profile because only a sandbox that signs an xAI account into it runs it, and the
# binary is ~170 MB: Connect installs this pin into the engine store, and once an account is on disk the owner's overlay
# bakes the same copy (runtimes/grok-build `packs`). The daemon sets GROK_DISABLE_AUTOUPDATER, so the pin is what runs.
# xAI names its builds `linux-x86_64` and `linux-aarch64`, the kernel's own words. It publishes no checksum, so each
# build's sha256 is the one recorded beside the version in engines.json, and a download that differs fails the build.
# ponytail: engines.json blesses this pin; bump-engines.mjs moves both.
RUN version=1.0.122 \
    && case "$(uname -m)" in \
        x86_64) arch=x86_64; sha=9262e819e7f808cbadb291d89b26162dd05cbb2c70c7e8e1b0cb792c7219108d ;; \
        aarch64 | arm64) arch=aarch64; sha=e2451e67f38d1268e1fa716b800ad1c5c458e119fa9f09ccc3340c06bedbf91b ;; \
        *) echo "grok-build: xAI publishes no Linux build for $(uname -m)" >&2; exit 1 ;; \
    esac \
    && curl -fsSL --retry 5 --retry-all-errors "https://x.ai/cli/grok-${version}-linux-${arch}.gz" -o /tmp/grok.gz \
    && echo "${sha}  /tmp/grok.gz" | sha256sum -c - \
    && gzip -dc /tmp/grok.gz > /usr/local/bin/grok \
    && rm -f /tmp/grok.gz \
    && chmod 0755 /usr/local/bin/grok \
    && grok --version
