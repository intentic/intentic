# Page waits and user script registrations

## What it costs

On 2027-01-02, Bun 1.5.0 on Linux x86-64, Intel Core Ultra 9 275HX, ran the same tests against 73e8b457782e, the parent of ddb2e2c87f, and the current extension.

```sh
pnpm perf:ops --base 73e8b457782e --only webext-wait,webext-scripts
```

| Operation | Before | Current | Limit |
| --- | ---: | ---: | ---: |
| `webext-wait`, total `innerText` reads in `waitRound` | 501 | 2 | 2 |
| `webext-scripts`, redundant Chrome update calls in `syncScripts` | 100 | 0 | 0 |

The wait runs for the full 25-second worker round. The page changes every 100 ms while the watch waits for text and a quiet interval. Both runs reported the same waiting state, quiet times and busy element. The two remaining reads are the body and the busy element at the deadline.

The registration test seeds 100 installed scripts, syncs them and counts update calls on a second pass. It compares all registrations with the first pass, then changes one script and verifies Chrome receives new code. The worker still reads the stored scripts, configures each world and compares registration fields.

## What was tried

Reading text after every mutation did work while the quiet condition could not hold. Deferring those reads leaves the final status intact. Caching text across rounds could miss a visible change.

Updating each matching registration made 100 calls. Batching every registration would cut that to one call but would still send the full unchanged source. Comparing each script with Chrome's copy sends none on a repeat pass.

## Not looked at

These are API counts with a fake Chrome registry and jsdom timers. The 100 scripts are a stress case, not a browser limit. Larger registries, real layout time, cold worker startup, grants, password forms, capture and popup rendering remain open. In a separate comparison of two 2,100-line scripts with 700 shared leading lines, the popup produced a diff where the old version showed the whole script. That changed result is outside this claim.
