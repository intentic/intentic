# Android tree reads and picture allocations

## What it costs

On 2027-01-02, the Android debug JVM tests ran on Linux x86-64, Intel Core Ultra 9 275HX, OpenJDK 21.0.13 and Gradle 9.6.0. The comparison starts at b4cf34839284, immediately before 754e760860.

```sh
pnpm perf:ops --base b4cf34839284 --only android-tree,android-picture
```

| Operation | Input | Before | Current | Limit |
| --- | --- | ---: | ---: | ---: |
| `android-tree`, child list reads by `Elements.list` | 5,000 nodes, the visit limit | 9,998 | 5,000 | 5,000 |
| `android-picture`, bytes allocated by `PictureSize.of` | 10,000 calls after warmup | 39,120,000 | 240,000 | 480,000 |

The tree contains 1,666 cards with two labels each, a root and a footer. The test checks the total, all 250 displayed labels and truncation. Both revisions returned the same formatted listing hash. A card's name and the subsequent walk now share its child list. The walk still visits every node and keeps references to children until it reaches them.

The encoder test alternates a 4K screen at the longest supported output of 1,920 pixels with a view eight pixels narrower. The first fits immediately. The next searches for a width with little rounding error. Every size must be 1920 × 1080 or 1792 × 1008 in the right order. The JVM thread counter includes one retained result per call. The limit leaves room for a different object layout.

## What was tried

Reading descendants again nearly doubled child reads. A cache across listings could miss a change on the phone. The current cache lasts one listing. Removing duplicate text before counting the three labels that limit descent let extra nested text into a label. The regression test keeps that limit and removes duplicates when displaying the name.

Building candidate lists and pairs allocated 3,912 bytes a call. Keeping the best dimensions in local variables brings that to 24. Dividing the aspect ratio first changed the winning width from 280 to 248 on a 1440 × 3120 screen. Multiplying before dividing restores the original tie break and keeps the allocation saving.

## Not looked at

These tests use fake nodes and a host JVM. Binder transactions, device latency, Android heap use, encoding time, remote transport, file reads, caches, rules and UI rendering remain unmeasured here.
