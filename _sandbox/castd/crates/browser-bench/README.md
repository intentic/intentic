# browser-bench

castd's engine in front of a real Chrome, measuring what the browser shows. It answers two questions: how long a changed screen takes to be exact across a network, and what a viewer sees over a slow, lossy link. For the engine alone, use [castd-bench](../castd-bench).

It never ships. It links [x264](../cast-x264), so it is GPL-2.0-or-later and Linux only.

- `exact` serves screenshots as a screen and draws a letter for each key. The editor's own decode worker shows the stream, and the page compares its canvas with the screen, pixel by pixel. The link is a proxy in the program, so it needs no privileges.
- `wan` paints motion for a page that stamps each picture it shows. [wan/run.sh](wan/run.sh) puts the server and Chrome in two network namespaces, which needs root and `tc`. `BENCH_FLEXFEC=0` has the page take no parity, so it gets copies.

## Key files

- [src/room.blood](src/room.blood): the engine wired as castd wires it, for one screen in memory.
- [src/link.blood](src/link.blood): the proxy that delays connections and caps what goes down.
- [src/exact.blood](src/exact.blood): the `exact` server. Its head says how to bundle the two scripts it needs.
- [src/wan.blood](src/wan.blood): the `wan` server, its schedule of caps and its report.
- [wan/matrix.sh](wan/matrix.sh): every round trip with every loss, strewn or in bursts, then [analyze.mjs](wan/analyze.mjs) over the reports.

## Commands

```sh
blood test _sandbox/castd/crates/browser-bench
_tools/blood/build.sh linux-x64 browserbench.main /tmp/browser-bench
_sandbox/castd/crates/browser-bench/wan/run.sh --bin /tmp/browser-bench --out /tmp/wan.json --mode dc --rtt 100 --loss 2 --burst 3
node _sandbox/castd/crates/browser-bench/wan/analyze.mjs /tmp/wan.json
```
