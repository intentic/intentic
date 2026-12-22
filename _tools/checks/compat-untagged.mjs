// In the editor, whose daemon floor this is, a branch a comment says serves an older daemon ("an older daemon", "a
// daemon from before", "a sandbox that predates") carries a `compat(daemon<x.y.z): <why>` tag: untagged, no floor raise
// ever lists it, and compat-tags.mjs, which retires tagged branches, never sees it. Lines are read by
// lib/compat-tags.mjs. A branch that is right untagged says why with `// allow(compat-untagged): <reason>`.
import { untaggedFallbacks } from "./lib/compat-tags.mjs";

// Where the daemon floor (OLDEST_SUPPORTED_DAEMON) is the far end's floor: the editor's. Elsewhere "an older daemon" is
// the daemon's own past (a file it wrote) or a peer the floor does not govern, which no tag can retire.
const FLOORED = /^_editor\/.*\.(?:[cm]?[jt]s|vue)$/u;
const SUITE = /\.(?:test|spec)\.[cm]?[jt]s$|\/e2e\//u;

export const rules = [
    {
        id: "compat-untagged",
        subjects: (path) => FLOORED.test(path) && !SUITE.test(path),
        find: (text) => untaggedFallbacks(text).map(({ line }) => ({ line, why: "a branch kept for an older daemon, untagged" })),
        heading:
            "A fallback for an older daemon with no compat tag: add `compat(daemon<x.y.z): <why>` above it, x.y.z the first release with what the other branch uses (git log -S, git tag --contains), so the floor raise that retires it lists it",
    },
];
