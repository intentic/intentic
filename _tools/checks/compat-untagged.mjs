#!/usr/bin/env node
// In the editor, whose daemon floor this is, a branch a comment says serves an older daemon ("an older daemon", "a
// daemon from before", "a sandbox that predates") carries a `compat(daemon<x.y.z): <why>` tag: untagged, no floor raise
// ever lists it, and compat-tags.mjs, which retires tagged branches, never sees it. Lines are read by
// lib/compat-tags.mjs. Ratcheted per file (baselines/compat-untagged.json); a branch that is right untagged says why
// with `// allow(compat-untagged): <reason>`.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { untaggedFallbacks } from "./lib/compat-tags.mjs";
import { ADOPTING, ratchet } from "./lib/ratchet.mjs";
import { finish } from "./lib/report.mjs";
import { root, subjectFiles } from "./lib/repo.mjs";

// Where the daemon floor (OLDEST_SUPPORTED_DAEMON) is the far end's floor: the editor's. Elsewhere "an older daemon" is
// the daemon's own past (a file it wrote) or a peer the floor does not govern, which no tag can retire.
const FLOORED = /^_editor\/.*\.(?:[cm]?[jt]s|vue)$/u;
const SUITE = /\.(?:test|spec)\.[cm]?[jt]s$|\/e2e\//u;

const untagged = new Map();
const files = subjectFiles("*.ts", "*.mts", "*.cts", "*.js", "*.mjs", "*.cjs", "*.vue").filter((path) => FLOORED.test(path) && !SUITE.test(path));
for (const path of files) {
    const lines = untaggedFallbacks(readFileSync(join(root, path), "utf8")).map(({ line }) => line);
    if (lines.length > 0) {
        untagged.set(path, lines);
    }
}

const { grown } = ratchet("compat-untagged", "compat-untagged", new Map([...untagged].map(([path, lines]) => [path, lines.length])));
if (ADOPTING) {
    process.exit(0);
}
const unexplained = grown.flatMap(({ key, count, allowed }) => [
    ...untagged.get(key).map((line) => `${key}:${line}  a branch kept for an older daemon, untagged`),
    `${key}: ${count} untagged, the baseline allows ${allowed}`,
]);

finish(
    [
        [
            "A fallback for an older daemon with no compat tag: add `compat(daemon<x.y.z): <why>` above it, x.y.z the first release with what the other branch uses (git log -S, git tag --contains), so the floor raise that retires it lists it",
            unexplained,
        ],
    ],
    [`editor fallbacks for an older daemon: none new untagged (${[...untagged.values()].reduce((sum, lines) => sum + lines.length, 0)} standing, held by the baseline)`],
);
