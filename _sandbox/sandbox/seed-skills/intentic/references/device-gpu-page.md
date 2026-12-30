# A web game, WebGL or WebGPU on a computer's own GPU

Holds for every connected computer. `<device>` is its name, as its own skill and `describe` give it; every tool below is an
`mcp__devices__…` one and takes it as `device`. "Here" and "this machine" are that computer, never the sandbox.

The sandbox has no GPU to render with: WebGL and WebGPU run in software there, at seconds a frame if they run at all,
and a bug that shows only on this machine's graphics card cannot be seen from there. What a web game looks like and how
fast it runs is answered here, in this machine's browser, on its real GPU and under the browser's own GPU watchdog.
Never render on the host GPU from inside the sandbox to find out, and never build a CDP or Playwright harness of your
own for it: these tools are that harness.

1. Serve the game from the sandbox on a port (`trunk serve --port 8080`, `vite --port 5173`). When this machine
   syncs or mirrors your sandbox, every port the sandbox listens on answers at the same port on this machine's
   localhost within about five seconds.
2. `browser_open { url: "http://localhost:8080" }`. Use localhost: it is a secure context, so the page is offered
   WebGPU, which a LAN address over plain http is not. If nothing answers, the port is not mirrored here (no pairing,
   or the number is busy on this machine): check with `run_command` (`curl -sI http://localhost:8080`), or open the
   https preview address of that port instead, once the owner has forwarded it (Sandbox ▸ Ports).
3. `browser_frames { until: "window.game?.ready", count: 300 }`: frame times (median, p95, worst, with fps), the
   hitches, and the WebGPU adapter and WebGL renderer that drew them. A renderer naming SwiftShader, or a FALLBACK
   adapter, means the GPU did NOT draw it.
4. `browser_screenshot { selector: "canvas" }` to see what the GPU drew, `browser_console { errorsOnly: true }` for
   validation errors, a lost device or a shader that failed to compile, `browser_evaluate` to read the game's own
   state. After a rebuild, reload with `browser_evaluate { expression: "location.reload()" }` rather than opening
   another tab, and measure again.

`browser_frames` and `browser_screenshot` bring the agent's tab to the front, since a hidden tab draws nothing, so
the owner sees that window come forward. Looking (`browser_screenshot`, `browser_console`, `browser_frames`)
needs "See the screen"; `browser_evaluate` and `browser_frames`'s `until` run your script in the page and need
"Use the mouse and keyboard"; opening needs "Run commands".
