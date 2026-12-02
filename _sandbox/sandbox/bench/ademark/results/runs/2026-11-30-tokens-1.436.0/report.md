## Track B, this run (medians over repetitions)

| Arm | B1 total | fresh | cache write | cache read | output | side | B1 $ | B3 total | B3 $ | B3 requests | B2 system / tools / mcp / injected | B4 in request | B4 obeyed |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- | --- |
| intentic | 34.2K | 2 | 32.6K | 0 | 83 | 1.5K | $0.263 | 106.9K | $0.356 | 3 | 5.2K / 7.7K / 12.0K / 1.1K | yes | yes |
| bare-cli-2.1.332 | 34.6K | 2 | 5.3K | 29.2K | 74 | 9 | $0.050 | 152.1K | $0.160 | 3 | 3.0K / 24.8K / 0 / 659 | yes | yes |
| bare-cli-2.1.303 | 32.3K | 2 | 4.7K | 27.6K | 75 | 9 | $0.044 | 143.2K | $0.159 | 3 | 2.9K / 23.4K / 0 / 659 | yes | yes |

## Placed among ADEMark v1 (run control-2026-11-10T08-31-19Z), B1 "hi" tokens, fewest first

| App | B1 total | B1 $ | B3 total | B3 $ |
| --- | ---: | ---: | ---: | ---: |
| paseo | 22.2K | $0.006 | 73.2K | $0.150 |
| conductor | 24.3K | $0.080 | 77.8K | $0.177 |
| bb | 24.5K | $0.006 | 81.8K | $0.166 |
| super-engineering | 29.6K | $0.020 | 82.3K | $0.169 |
| synara | 30.6K | $0.012 | 122.2K | $0.211 |
| orca | 37.7K | $0.096 | 208.2K | $0.232 |
| **intentic** (0.99× the Bare CLI here, on ADEMark's scale) | 37.8K | – | – | – |
| bare-cli | 38.2K | $0.096 | 168.3K | $0.210 |
| diri | 39.5K | $0.092 | 175.8K | $0.237 |
| zeron | 40.5K | $0.090 | 123.9K | $0.186 |
| cloudroom | 41.5K | $0.008 | 107.7K | $0.178 |
| monocode | 44.6K | $0.007 | 122.4K | $0.170 |
| t3code | 52.7K | $0.141 | 136.0K | $0.212 |
| traycer | 68.4K | $0.135 | 357.3K | $0.287 |
| claude-desktop | 75.5K | $0.110 | 294.3K | $0.256 |
| emdash | 77.0K | $0.098 | 165.3K | $0.192 |

Capture notes:
- intentic B1 rep 1: main thread found by the wrapped-prompt rule without cc_turn_origin (no marker in the requests)
- intentic B1 rep 2: main thread found by the wrapped-prompt rule without cc_turn_origin (no marker in the requests)
- intentic B1 rep 3: main thread found by the wrapped-prompt rule without cc_turn_origin (no marker in the requests)
- intentic B3 rep 1: main thread found by the wrapped-prompt rule without cc_turn_origin (no marker in the requests)
- intentic B3 rep 2: main thread found by the wrapped-prompt rule without cc_turn_origin (no marker in the requests)
- intentic B3 rep 3: main thread found by the wrapped-prompt rule without cc_turn_origin (no marker in the requests)
