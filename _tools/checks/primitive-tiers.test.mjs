// Pins what primitive-tiers reads as a hand-rolled copy of a job with one shared door: each caught where its door
// applies, and never in the door itself, in a look-alike or in prose.
import assert from "node:assert/strict";
import { test } from "node:test";
import { rules } from "./doors.rules.mjs";
import { findSites } from "./lib/file-rules.mjs";

const rule = rules.find((each) => each.id === `primitive-tiers`);
const sites = (path, text) => findSites(rule, path, text).sites;

const DAEMON = `_sandbox/sandbox/src/system/sweep.ts`;
const EDITOR = `_editor/web/src/features/home/useThing.ts`;
const VISIBILITY = `document.addEventListener(\`visibilitychange\`, onReturn);\nif (document.visibilityState === "visible") {}`;
const RACE = `await Promise.race([work, sleep(5_000, { unref: true })]);`;
const FETCH = `const response = await fetch(url, { signal: AbortSignal.timeout(15_000) });
if (!response.ok) {
    return undefined;
}
return (await response.json()) as Answer;`;
const CUT = "return title.length > MAX ? `${title.slice(0, MAX - 1)}…` : title;";

// The door a finding names, then the samples it is found in (with the lines) and those it is not.
const DOORS = [
    {
        door: /^raw daemon interval: use startPeriodic/u,
        found: [[DAEMON, `const timer = setInterval(sweep, 60_000);\ntimer.unref();`, [1]]],
        not: [
            [DAEMON, `const loop = startPeriodic({ everyMs: 60_000, run: sweep });`],
            [DAEMON, `let timer: ReturnType<typeof setInterval> | undefined;\nclearInterval(timer);`],
            [DAEMON, `// a setInterval(sweep) here would overlap a slow run`],
            [`_sandbox/sandbox/src/workload/nudged-pass.ts`, `backstop = setInterval(fire, options.backstopMs);`],
        ],
    },
    {
        door: /^raw editor interval: use usePoll/u,
        found: [
            [EDITOR, `ticking = setInterval(() => (now.value = Date.now()), 1000);`, [1]],
            [`_editor/desktop-app/src/passwords/badge.ts`, `setInterval(() => void read(), BADGE_MS);`, [1]],
        ],
        not: [
            [`_editor/ui/src/composables/usePoll.ts`, `timer = setInterval(tick, everyMs);`],
            [`_editor/ui/src/motion/rest.ts`, `timer = setInterval(tick, everyMs);`],
            // An extension's backend.
            [`_extensions/microsoft-365/src/watch.ts`, `const timer = setInterval(() => void poll(), POLL_MS);`],
            [EDITOR, `const poll = usePoll({ everyMs: 5000, check, visible: onScreen });`],
        ],
    },
    {
        door: /^raw visibility read: use onScreen/u,
        found: [
            [EDITOR, VISIBILITY, [1, 2]],
            [`_editor/web/src/features/terminal/presence.ts`, `return view.visibilityState === "visible";`, [1]],
        ],
        not: [
            [`_editor/web/src/workbench/window/onScreen.ts`, VISIBILITY],
            [`_editor/desktop-app/src/onScreen.ts`, VISIBILITY],
            [`_editor/ui/src/composables/useNow.ts`, VISIBILITY],
            [EDITOR, `watch(onScreen, (seen) => seen && look());\nconst state: DocumentVisibilityState = "visible";`],
        ],
    },
    {
        door: /^timer race: use within/u,
        found: [
            [DAEMON, RACE, [1]],
            [DAEMON, `const first = await Promise.race([\n    readied,\n    new Promise((resolve) => {\n        timer = setTimeout(() => resolve({ failure: "late" }), LIMIT_MS);\n    }),\n]);`, [1]],
        ],
        not: [
            [DAEMON, `await within(work, 5_000, undefined);`],
            [DAEMON, `const first = await Promise.race([exited, closed]);\nsetTimeout(report, 10);`],
            [DAEMON, `await Promise.race(pending);`],
            // The base library is within's own home, and the kit cannot reach it.
            [`_tools/base/src/async.ts`, RACE],
            [`_editor/ui/src/lib/loadChunk.ts`, RACE],
        ],
    },
    {
        door: /^hand-rolled JSON fetch: use fetchJson/u,
        found: [
            [DAEMON, FETCH, [1]],
            [DAEMON, `const body = await (await globalThis.fetch(url)).json();`, [1]],
        ],
        not: [
            [DAEMON, `const answer = await fetchJson(url, { timeoutMs: 15_000 });`],
            [DAEMON, `const response = await app.fetch(request);\nconst body = await response.json();`],
            [DAEMON, `await fetch(hook, { method: "POST" });\nconst said = await c.req.json();`],
            [DAEMON, `const response = await fetch(url);\nreturn await response.text();`],
            [`_sandbox/sandbox/src/http/relay.ts`, FETCH],
        ],
    },
    {
        door: /^hand-cut label: use oneLine/u,
        found: [
            [DAEMON, `${CUT}\nconst shown = name.slice(0, 40) + "…";\nconst said = \`\${line.slice(0, Math.max(0, width - 1)).trimEnd()}...\`;`, [1, 2, 3]],
            [`_editor/web/src/features/chat/Card.vue`, `<span>{{ label.slice(0, 30) }}…</span>`, [1]],
        ],
        not: [
            [DAEMON, `return oneLine(title, MAX);`],
            [DAEMON, "say(`pushing ${tip.slice(0, 7)}…`);"],
            // An excerpt that says what it cut.
            [DAEMON, "return `${report.slice(0, REPORT_CHARS)}… (cut here: wait returns the whole report)`;"],
            [DAEMON, "return `${value.slice(0, CAP)}… [${value.length - CAP} chars]`;"],
            [DAEMON, `const all = [...items.slice(0, 3), ...rest];`],
            // The kit has no @intentic/base to import oneLine from.
            [`_editor/ui/src/lib/label.ts`, CUT],
        ],
    },
];

for (const { door, found, not } of DOORS) {
    test(String(door), () => {
        for (const [path, text, lines] of found) {
            const at = sites(path, text);
            assert.deepEqual(at.map(({ line }) => line), lines, text);
            at.forEach(({ why }) => assert.match(why, door));
        }
        for (const [path, text] of not) {
            assert.deepEqual(sites(path, text), [], `${path}: ${text}`);
        }
    });
}
