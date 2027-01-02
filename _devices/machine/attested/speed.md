# Engine polling and project selection

## What it costs

Bun 1.5.0 on Linux x86-64, Intel Core Ultra 9 275HX, ran both package tests on 2027-01-02. The base is 91012a559c28, the parent of 690ed1bea3.

```sh
pnpm perf:ops --base 91012a559c28 --only machine-engine,machine-selection
```

| Operation | Before | Current | Limit |
| --- | ---: | ---: | ---: |
| `machine-engine`, file reads by `readActiveEngine` over 720 polls | 720 | 1 | 1 |
| `machine-selection`, reads of the change path by `selectChanges` | 50,000,000 | 35,000 | 35,000 |

The first case replays one hour of five-second polls on a real temporary engine file without waiting between calls. Every poll must name the same engine. The test then replaces the file with a different host of the same length and modification time and finally removes it. These last two checks are outside the count.

The second case selects the full 5,000-change listing by 5,000 file names in reverse order. A getter counts reads of each change's path. All changes must come back in the original listing order, with no unmatched names. Paths in the fixture have two directory separators.

## What was tried

Opening and parsing the file for every poll took 719 extra reads. Comparing size and modification time alone returned the old host after an atomic replacement. Including file identity and change time caught the replacement at the same read count. A failed read is retried on the next poll. One metadata lookup per poll remains necessary to notice changes.

Scanning each list for each entry of the other cost 10,000 path reads per change on average. Checking membership in a set and looking up the ancestor prefixes cost seven per change on this fixture. A trie would still have to process the path and retain each segment. The set already avoids rescanning the selection.

## Not looked at

Path reads measure repeated traversal, not CPU instructions. Deeper paths, Windows file identity and timing, network filesystems, coincident changes with identical metadata, and the other machine caches and sync work remain open.
