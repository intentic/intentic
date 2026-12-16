# The `pi` CLI (Pi's coding agent), the loop a lean endpoint turn runs on: the daemon spawns `pi --mode rpc` once per
# turn, pointed straight at the endpoint through a models.json of its own (runtimes/pi/pi-endpoint.ts), so a local
# model's turn never passes the translator. The Pi card (_extensions/acp-agents) runs this same binary on the owner's
# own sign-in and names this pack, so an image without it gets it in the rebuild that adding the card starts.
# tool-pins.mjs moves the pin behind the soak; packs.integration.test.ts holds it at or past the floor the daemon's
# extension needs (built-in MCP, 0.99). --ignore-scripts: nothing in the package needs a postinstall.
RUN --mount=type=cache,target=/root/.npm \
    npm install -g --ignore-scripts @earendil-works/pi-coding-agent@1.10.0 \
    && pi --version
