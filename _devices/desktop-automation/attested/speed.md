# Desktop tree parsing and image scaling

## What it costs

Cachegrind 3.24.0 counted instructions on Linux x86-64, Intel Core Ultra 9 275HX, Node 26.15.1 on 2027-01-02. Both scenarios ran with the same probe and fixtures against 1380953b9ae0, the parent of 1bd70dde93, and the current code.

```sh
pnpm perf:instr --base 1380953b9ae0 --only desktop-tree,desktop-scale
```

| Scenario | Before | Current | Limit |
| --- | ---: | ---: | ---: |
| `desktop-tree`, `parseElementTreeJson` | 272,868,426 | 42,598,538 | 52,000,000 |
| `desktop-scale`, `downscale` | 1,416,418,233 | 844,234,109 | 1,020,000,000 |

The Windows helper stops at 2,500 controls. The parser reads that many actionable rows, converts their roles, builds bounds and orders actions. The full returned trees matched. The count includes a check of each control.

The desktop scenario uses a 3840 × 2160 screen with flat bands and detailed rows, the 4K case from the screen lab. It scales to 1920 × 1080. The checksum covers all three channels of every output pixel and must agree with an independent 2 × 2 box average. The input and reference calculation cancel from the count. The output checksum is included.

## What was tried

The earlier parser ran a schema over each row. Direct checks of the fields and defaults cut the count by 84.4%. Skipping validation would leave the parser unable to drop unaddressable rows.

The previous scaler computed every row again. Reusing the last filtered row when all source bytes match and skipping work on flat bands cut 40.4% on this image. Keeping a full cache would retain more rows and add lookups on every miss. The current scan still compares source bytes, filters changing pixels and writes the output. The limits allow about 20% variation while rejecting a return to the measured old costs.

## Not looked at

Other screen sizes and ratios, video, malformed-input equivalence, PNG encoding and decoding, process startup, Windows IPC, display servers and capture time remain open. No security review is claimed.
