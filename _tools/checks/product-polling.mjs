#!/usr/bin/env node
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
//
// Ratcheted per file and rule (baselines/product-polling.json, keyed `<path>#<rule>`): the standing count may shrink and
// never grow unasked, so a new poll is said back after the edit that writes it. `--list [path-prefix]` prints every
// unexcused site (`path:line  rule  text`), standing ones included, optionally under one prefix, and exits 0: the
// worklist for taking the standing ones out.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { allowedAt } from "./lib/allow.mjs";
import { isProductPath, languageOf, mayHoldSource, pollingIn, RULE_WHY } from "./lib/product-polling.mjs";
import { ADOPTING, ratchet } from "./lib/ratchet.mjs";
import { finish } from "./lib/report.mjs";
import { root, subjectFiles } from "./lib/repo.mjs";

const CHECK = `product-polling`;

const listAt = process.argv.indexOf(`--list`);
const listing = listAt !== -1;
const prefix = listing && process.argv[listAt + 1] !== undefined && !process.argv[listAt + 1].startsWith(`--`) ? process.argv[listAt + 1] : ``;

const files = subjectFiles().filter((path) => path.startsWith(prefix) && isProductPath(path) && mayHoldSource(path));

const found = new Map();
const sites = new Map();
let read = 0;
for (const path of files) {
    const text = readFileSync(join(root, path), `utf8`);
    if (languageOf(path, text) === undefined) {
        continue;
    }
    read += 1;
    const lines = text.split(`\n`);
    for (const site of pollingIn(path, text)) {
        if (allowedAt(lines, site.line, CHECK)) {
            continue;
        }
        const key = `${path}#${site.rule}`;
        found.set(key, (found.get(key) ?? 0) + 1);
        sites.set(key, [...(sites.get(key) ?? []), site]);
    }
}

if (listing) {
    const all = [...sites].flatMap(([key, here]) => here.map((site) => ({ path: key.slice(0, key.lastIndexOf(`#`)), ...site })));
    for (const { path, line, rule, text } of all.toSorted((a, b) => a.path.localeCompare(b.path) || a.line - b.line)) {
        console.log(`${path}:${line}  ${rule}  ${text}`);
    }
    const perRule = Object.keys(RULE_WHY)
        .map((rule) => `${all.filter((site) => site.rule === rule).length} ${rule}`)
        .join(`, `);
    console.log(`${all.length} unexcused polling site(s) in ${read} product files${prefix === `` ? `` : ` under ${prefix}`}: ${perRule}`);
    process.exit(0);
}

// A key names a file and a rule; a change to that file is what can move it.
const { grown } = ratchet(CHECK, CHECK, found, { touchedBy: (key, path) => key.slice(0, key.lastIndexOf(`#`)) === path });
if (ADOPTING) {
    process.exit(0);
}

const problems = grown.flatMap(({ key, count, allowed }) => {
    const path = key.slice(0, key.lastIndexOf(`#`));
    const rule = key.slice(key.lastIndexOf(`#`) + 1);
    return [
        ...sites.get(key).map(({ line, text }) => `${path}:${line}  ${rule}: ${RULE_WHY[rule]} (\`${text}\`)`),
        `${path}: ${count} ${rule} finding(s), the baseline allows ${allowed}`,
    ];
});
const standing = [...found.values()].reduce((sum, count) => sum + count, 0);

finish(
    [[`new polling in product code: react to the event instead, or, for a timer that must stay, say why with // allow(${CHECK}): <reason>`, problems]],
    [`${read} product files read: no new polling (${standing} standing, held by the baseline)`],
);
