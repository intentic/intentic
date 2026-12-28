# castbench

A benchmark of the live browser stream: what a page costs to encode, how soon it shows, and how fast a keystroke returns.

It runs a real Chromium on a virtual display, streams it through castd and a shaped link to a second Chromium, and reads a marker painted on the page back off each decoded frame.

## Rules

- Needs Xvfb, a castd and a Chromium where Playwright looks for one, so CI cannot run it. One run uses about 0.8 GB.
- Time anything you keep under `quiet --`, which waits for a calm machine.
- It reports against `budgets.json` and fails only with `--strict`.
- `baselines/legacy.json` is the pipeline castd replaced and cannot be recorded again. Any saved run can be a baseline.
- Packet loss cannot be simulated: the link is a TCP proxy.

## Running

```sh
CASTD='/opt/castd/bin/castd --display {display} --socket {socket} --session {session} --key-file {keyfile} --max-size {width}x{height}'
pnpm --filter @intentic/castbench castbench -- run --castd-command "$CASTD"
pnpm --filter @intentic/castbench castbench -- run --castd-command "$CASTD" --workload anim,typing --link direct --seconds 6
pnpm --filter @intentic/castbench castbench -- run --castd-command "$CASTD" --out run.json --compare
pnpm --filter @intentic/castbench castbench -- compare run.json --strict
pnpm --filter @intentic/castbench castbench -- edge      # the cost of going through the cloud edge (SANDBOX_PUBLIC_URL)
```

Workloads are `still`, `anim`, `scroll`, `typing` and `flood`. Links are `direct`, `10mbit-40ms`, `5mbit-60ms` or any `<rate>mbit-<rtt>ms`. `--peer` measures over a peer connection.

## Key files

- [src/run.ts](src/run.ts): one run of the matrix.
- [src/client/decoder.ts](src/client/decoder.ts): the viewer.
- [src/analysis.ts](src/analysis.ts): events into numbers.
- [src/shaper.ts](src/shaper.ts): the limited link.
- [budgets.json](budgets.json): the limits and why.
