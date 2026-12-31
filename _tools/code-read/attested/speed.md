# Speed of code-read

Measured 2026-12-31 on x86-64 Linux with Node 24, by an AI agent (Claude Opus 5.6) that also made the change below. The claim is `speed/within-budget`: the cost is known, watched and not worth lowering further by the means tried here. It is not a claim to the fastest known method.

## What it costs

Counting one real edit (`codeLineStat`, both sides of a changed file) took 28 ms of CPU on average over 378 edits from this repository's history. A count already kept takes no grammar and no walk.

| Input | CPU |
| --- | --- |
| A 500 KB stylesheet, near the 512,000-byte cap | 337 ms |
| TypeScript nested 2,000 levels deep | 835 ms |
| A shell script of 3,000 heredocs | 1,379 ms |

Past the byte cap, a line of 20,000 characters or 30 seconds, the file is left to git's own count.

The time goes to the grammars' regular expressions (about 55%) and Shiki's tokenizer (17%). This package's own functions take 2.8%.

## What was tried

- **Tokenizing a line once for each state it is reached in** (kept). In 151 real edits, 40% of the lines tokenized repeated an earlier one. All 378 counts stayed the same and CPU fell by a third, from 15,450 to 10,397 ms. Instructions, counted on one machine before and after: `code-lines` 24.1% fewer, `code-lines-appended` 18.0% fewer.
- **The Oniguruma engine** (rejected). The same counts, but 3,345 ms against 1,946 ms on 49 edits once warm. Its first pass was 12% quicker.
- **Another line diff** (rejected). Myers, Hunt–Szymanski and a bit-vector method agree with the table on 40,000 random pairs. The table costs 0.2 ms for a real edit and 6.5 ms at worst. Myers is quicker on real edits and up to five times slower on unlike files; the bit-vector and Hunt–Szymanski methods would save less than 0.2 ms an edit.

Everything else runs once per process (grammar tables, the reading's digest) or once per path (choosing a language). `modelLineOf` scans a file's line table once per jump.

## What shows it growing

`code-lines`, `code-lines-appended` and `code-recount` in [instr.json](../../perf/baselines/instr.json), which the nightly run reports against. They were recorded again after the change, on 2026-12-31, with Node 26 on a CI runner. The nightly run of that morning, before the change, had counted 1,092 and 1,039 million for the first two; the recording says 829 and 844 million, 24% and 19% fewer. The nightly compares only on the Node version and CPU it was recorded with. A Node upgrade needs a new recording, and a night on the one runner with another CPU says nothing.

## Not looked at

Memory use, browsers' engines, arm64, and whether Shiki or its grammars could be made quicker.
