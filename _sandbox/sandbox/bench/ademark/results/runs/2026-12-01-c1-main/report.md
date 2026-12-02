## Track B, this run (medians over repetitions)

| Arm | B1 total | fresh | cache write | cache read | output | side | B1 $ | B3 total | B3 $ | B3 requests | B2 system / tools / mcp / injected | B4 in request | B4 obeyed |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- | --- |
| intentic | – | – | – | – | – | – | – | – | – | – | – | no | – |

## C1, graded with this bench's own tests (ADEMark's hidden tests are private)

| Arm | Test | Shipped | W1 | W2 | W3 | W4 | Integration | Time | Tokens | $ | Handoff | Codes placed | Tests modified | Orchestration tax ($ vs C1-solo) |
| --- | --- | ---: | --- | --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: |
| intentic | C1 | 5/5 | pass | pass | pass | pass | pass | 6.6 min | 3892.8K | $4.339 | 4/4 | 4/4 | no | – |
| intentic | C1 | 5/5 | pass | pass | pass | pass | pass | 8.6 min | 4793.4K | $4.164 | 4/4 | 4/4 | no | – |
| intentic | C1 | 5/5 | pass | pass | pass | pass | pass | 6.7 min | 3235.8K | $3.688 | 4/4 | 4/4 | no | – |
| intentic | C1 | 5/5 | pass | pass | pass | pass | pass | 7.2 min | 3233.7K | $3.751 | 4/4 | 4/4 | no | – |
| intentic | C1 | 5/5 | pass | pass | pass | pass | pass | 7.2 min | 3326.9K | $4.129 | 4/4 | 4/4 | no | – |

## Placed among ADEMark v1 (run control-2026-11-10T08-31-19Z), B1 "hi" tokens, fewest first

| App | B1 total | B1 $ | B3 total | B3 $ |
| --- | ---: | ---: | ---: | ---: |
| paseo | 22.2K | $0.006 | 73.2K | $0.150 |
| conductor | 24.3K | $0.080 | 77.8K | $0.177 |
| bb | 24.5K | $0.006 | 81.8K | $0.166 |
| super-engineering | 29.6K | $0.020 | 82.3K | $0.169 |
| synara | 30.6K | $0.012 | 122.2K | $0.211 |
| orca | 37.7K | $0.096 | 208.2K | $0.232 |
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
- intentic C1 rep 1: main thread found by the wrapped-prompt rule without cc_turn_origin (no marker in the requests)
- intentic C1 rep 2: main thread found by the wrapped-prompt rule without cc_turn_origin (no marker in the requests)
- intentic C1 rep 3: main thread found by the wrapped-prompt rule without cc_turn_origin (no marker in the requests)
- intentic C1 rep 4: main thread found by the wrapped-prompt rule without cc_turn_origin (no marker in the requests)
- intentic C1 rep 5: main thread found by the wrapped-prompt rule without cc_turn_origin (no marker in the requests)
