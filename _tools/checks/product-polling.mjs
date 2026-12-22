// Polling in product code: a repeating timer, a loop that sleeps between looks, a function that re-arms its own timeout,
// a query refetched on a clock (the shapes, and what is left out to keep a finding worth reading:
// lib/product-polling.mjs). The rule is react to events, never poll. An idle system does nothing: no timer wakeups, no
// spawned processes, no periodic requests, so a sandbox nobody is using costs no CPU, no battery and no requests to the
// platform. And a change is visible at once, because it is delivered by the event that made it (a file watcher, a
// child's exit, a socket's message, a pushed notice), not found by the next look a timer happens to take.
//
// A timer that stays says why at its site with `// allow(product-polling): <reason>` (`# allow(product-polling): …` in
// shell), on the flagged line or in the comment block directly above it. Some things offer no event (a process on a
// peer machine, a third-party API with no push, a frame clock, a heartbeat that IS the liveness signal), and a kept
// timer must still behave: it stops when nobody listens (no subscriber, view hidden, scope disposed), it backs off while
// nothing changes, and it refreshes at once on the event that makes new data likely (focus, reconnect, the user's own
// action) rather than waiting out its period.
//
// Read: non-test source of the parts that ship (`_sandbox`, `_editor`, `_hosts`, `_devices`, `_shared`, `_extensions`,
// `_platform`, `_agent-tools`): TS/JS, the script blocks of Vue and Svelte files, Rust, and shell scripts that ship
// (an image's rootfs, a `bin/`, the desktop bundle, an entrypoint). Left out: tests, harnesses, fixtures, benches and
// examples (timing-hazards reads test code), a package's build and dev scripts and configs, build output, and
// `_tools`/`_site`, none of which runs on a user's machine. Kotlin and Swift are not read.
import { isProductPath, mayHoldSource, pollingIn, RULE_WHY } from "./lib/product-polling.mjs";

export const rules = [
    {
        id: "product-polling",
        subjects: (path) => isProductPath(path) && mayHoldSource(path),
        standing: true,
        find: (text, path) => pollingIn(path, text).map((site) => ({ line: site.line, why: `${site.rule}: ${RULE_WHY[site.rule]}`, quote: site.text })),
        heading: `new polling in product code: react to the event instead, or, for a timer that must stay, say why with // allow(product-polling): <reason>`,
    },
];
