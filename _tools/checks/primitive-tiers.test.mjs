// Pins what primitive-tiers reads as a hand-rolled copy of a job with one shared door, for the shapes added with the
// clock, visibility, timer-race, JSON-fetch and label-cut doors: each caught where its door applies, and never in the
// door itself, in a look-alike, in prose, or at a site that says why.
import assert from "node:assert/strict";
import { test } from "node:test";
import { rules } from "./doors.rules.mjs";
import { findSites } from "./lib/file-rules.mjs";

const rule = rules.find((each) => each.id === `primitive-tiers`);
const sites = (path, text) => findSites(rule, path, text).sites;
const lines = (path, text) => sites(path, text).map(({ line }) => line);

const DAEMON = `_sandbox/sandbox/src/system/sweep.ts`;
const EDITOR = `_editor/web/src/features/home/useThing.ts`;

test("a daemon loop on a raw setInterval is caught, the periodic door and its look-alikes are not", () => {
    assert.deepEqual(lines(DAEMON, `const timer = setInterval(sweep, 60_000);\ntimer.unref();`), [1]);
    assert.match(sites(DAEMON, `setInterval(sweep, 1000);`)[0].why, /^raw daemon interval: use startPeriodic .*nudgedPass/u);
    const alike = [
        `const loop = startPeriodic({ everyMs: 60_000, run: sweep });`,
        `let timer: ReturnType<typeof setInterval> | undefined;`,
        `clearInterval(timer);`,
        `// a setInterval(sweep) here would overlap a slow run`,
    ].join(`\n`);
    assert.deepEqual(lines(DAEMON, alike), []);
    assert.deepEqual(lines(`_sandbox/sandbox/src/workload/nudged-pass.ts`, `backstop = setInterval(fire, options.backstopMs);`), []);
    assert.equal(rule.subjects(`_sandbox/sandbox/src/system/sweep.test.ts`), false);
});

test("an editor clock on a raw setInterval is caught, the kit's own clocks and an extension's backend are not", () => {
    assert.deepEqual(lines(EDITOR, `ticking = setInterval(() => (now.value = Date.now()), 1000);`), [1]);
    assert.deepEqual(lines(`_editor/desktop-app/src/passwords/badge.ts`, `setInterval(() => void read(), BADGE_MS);`), [1]);
    assert.match(sites(EDITOR, `setInterval(poll, 5000);`)[0].why, /^raw editor interval: use usePoll .*useNow/u);
    for (const home of [`_editor/ui/src/composables/usePoll.ts`, `_editor/ui/src/composables/useNow.ts`, `_editor/ui/src/motion/rest.ts`]) {
        assert.deepEqual(lines(home, `timer = setInterval(tick, everyMs);`), []);
    }
    assert.deepEqual(lines(`_extensions/microsoft-365/src/watch.ts`, `const timer = setInterval(() => void poll(), POLL_MS);`), []);
    assert.deepEqual(lines(EDITOR, `const poll = usePoll({ everyMs: 5000, check, visible: onScreen });`), []);
});

test("the document's visibility read in the editor is caught, onScreen and the kit's followers of it are not", () => {
    const text = [
        `document.addEventListener(\`visibilitychange\`, onReturn);`,
        `if (document.visibilityState === "visible") {`,
        `    look();`,
        `}`,
    ].join(`\n`);
    assert.deepEqual(lines(EDITOR, text), [1, 2]);
    assert.deepEqual(lines(`_editor/web/src/features/terminal/presence.ts`, `return view.visibilityState === "visible";`), [1]);
    assert.match(sites(EDITOR, `document.visibilityState`)[0].why, /^raw visibility read: use onScreen .*tray/u);
    for (const home of [
        `_editor/web/src/workbench/window/onScreen.ts`,
        `_editor/desktop-app/src/onScreen.ts`,
        `_editor/ui/src/composables/usePoll.ts`,
        `_editor/ui/src/composables/useNow.ts`,
    ]) {
        assert.deepEqual(lines(home, text), []);
    }
    assert.deepEqual(lines(EDITOR, `watch(onScreen, (seen) => seen && look());\nconst state: DocumentVisibilityState = "visible";`), []);
});

test("a promise raced against a timer made in the same expression is caught, within and a race of two works are not", () => {
    assert.deepEqual(lines(DAEMON, `await Promise.race([work, sleep(5_000, { unref: true })]);`), [1]);
    const spread = [
        `const first = await Promise.race([`,
        `    readied.then((ok) => ({ ok })),`,
        `    new Promise<{ failure: string }>((resolve) => {`,
        `        timer = setTimeout(() => resolve({ failure: "late" }), LIMIT_MS);`,
        `    }),`,
        `]);`,
    ].join(`\n`);
    assert.deepEqual(lines(DAEMON, spread), [1]);
    assert.match(sites(DAEMON, `Promise.race([a, delay(10)])`)[0].why, /^timer race: use within \(@intentic\/base\/async\)/u);
    assert.deepEqual(lines(DAEMON, `await within(work, 5_000, undefined);`), []);
    assert.deepEqual(lines(DAEMON, `const first = await Promise.race([exited, closed]);\nsetTimeout(report, 10);`), []);
    assert.deepEqual(lines(DAEMON, `await Promise.race(pending);`), []);
    // The base library is within's own home, and the kit cannot reach it.
    assert.deepEqual(lines(`_tools/base/src/async.ts`, `await Promise.race([work, sleep(5)]);`), []);
    assert.deepEqual(lines(`_editor/ui/src/lib/loadChunk.ts`, `await Promise.race([work, sleep(5)]);`), []);
});

test("a daemon fetch read as JSON a few lines on is caught, fetchJson and an in-process request are not", () => {
    const text = [
        `const response = await fetch(url, { signal: AbortSignal.timeout(15_000) });`,
        `if (!response.ok) {`,
        `    return undefined;`,
        `}`,
        `return (await response.json()) as Answer;`,
    ].join(`\n`);
    assert.deepEqual(lines(DAEMON, text), [1]);
    assert.deepEqual(lines(DAEMON, `const body = await (await globalThis.fetch(url)).json();`), [1]);
    assert.match(sites(DAEMON, text)[0].why, /^hand-rolled JSON fetch: use fetchJson .*deadline/u);
    assert.deepEqual(lines(DAEMON, `const answer = await fetchJson(url, { timeoutMs: 15_000 });`), []);
    assert.deepEqual(lines(DAEMON, `const response = await app.fetch(request);\nconst body = await response.json();`), []);
    assert.deepEqual(lines(DAEMON, `await fetch(hook, { method: "POST" });\nconst said = await c.req.json();`), []);
    assert.deepEqual(lines(DAEMON, `const response = await fetch(url);\nreturn await response.text();`), []);
    assert.deepEqual(lines(`_sandbox/sandbox/src/http/relay.ts`, text), []);
});

test("a label cut by hand before an ellipsis is caught, oneLine, an id prefix and an excerpt that says what it cut are not", () => {
    const text = [
        "return title.length > MAX ? `${title.slice(0, MAX - 1)}…` : title;",
        `const shown = name.slice(0, 40) + "…";`,
        "const said = `${line.slice(0, Math.max(0, width - 1)).trimEnd()}...`;",
    ].join(`\n`);
    assert.deepEqual(lines(DAEMON, text), [1, 2, 3]);
    assert.deepEqual(lines(`_editor/web/src/features/chat/Card.vue`, `<span>{{ label.slice(0, 30) }}…</span>`), [1]);
    assert.match(sites(DAEMON, text)[0].why, /^hand-cut label: use oneLine .*code point/u);
    const alike = [
        `return oneLine(title, MAX);`,
        "say(`pushing ${tip.slice(0, 7)}…`);",
        "return `${report.slice(0, REPORT_CHARS)}… (cut here: wait returns the whole report)`;",
        "return `${value.slice(0, CAP)}… [${value.length - CAP} chars]`;",
        `const head = items.slice(0, 3);`,
        `const all = [...items.slice(0, 3), ...rest];`,
    ].join(`\n`);
    assert.deepEqual(lines(DAEMON, alike), []);
    // The kit has no @intentic/base to import oneLine from.
    assert.deepEqual(lines(`_editor/ui/src/lib/label.ts`, "`${title.slice(0, MAX)}…`"), []);
});

test("a site that says why is excused, on its line or in the comment block above it, and only with a reason", () => {
    assert.deepEqual(
        lines(DAEMON, `// allow(primitive-tiers): a keepalive that lives as long as its response\nconst ping = setInterval(beat, 15_000);`),
        [],
    );
    assert.deepEqual(lines(DAEMON, `const ping = setInterval(beat, 15_000); // allow(primitive-tiers): a keepalive bound to its response`), []);
    assert.deepEqual(lines(DAEMON, `// allow(primitive-tiers):\nconst ping = setInterval(beat, 15_000);`), [2]);
});
