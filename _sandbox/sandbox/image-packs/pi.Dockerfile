# The `pi` CLI (Pi's coding agent), the loop a lean endpoint turn runs on: the daemon spawns `pi --mode rpc` once per
# turn, pointed straight at the endpoint through a models.json of its own (runtimes/pi/pi-endpoint.ts), so a local
# model's turn never passes the translator. The Pi Agent capability (_extensions/pi-agent) runs this same binary on the
# owner's own sign-in; its fragment installs the same version, and tool-pins.mjs moves both pins together behind the
# soak. packs.integration.test.ts holds this pin at or past the floor the daemon's extension needs (built-in MCP, 0.99).
# --ignore-scripts as in the capability's fragment: nothing in the package needs a postinstall.
RUN --mount=type=cache,target=/root/.npm \
    npm install -g --ignore-scripts @earendil-works/pi-coding-agent@1.7.0 \
    && pi --version
