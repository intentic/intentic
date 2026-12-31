// A synchronous filesystem or process call in the daemon blocks its one event loop: every route, every terminal, every
// agent's stream waits behind it. A request path that stats, reads or runs a program synchronously (a route handler, a
// per-tick poll) is how one slow disk or one hung `tmux` becomes a frozen editor. So the daemon's event-loop code may
// not gain one: a `*Sync` call of node:fs, `execSync`, `execFileSync` and `spawnSync` of node:child_process, and the
// `*Sync` helpers of @intentic/base/fs.
//
// What is counted is the event loop's code, not every file in src: the modules main.ts reaches by value imports. A worker
// entry (`*-worker.ts`, started through `siblingModule`, never imported) and what only it reaches run on their own
// thread and block nothing else, so the graph leaves them out by itself, as it leaves out the suites, their harness
// (`*.testing.ts`, `tests/`, `harness/`) and build scripts no module imports.
//
// Not counted: node:sqlite's `DatabaseSync`. The conversations' database is held in memory and written by a thread of its
// own (store/memory/), and the heavy readers run on worker threads (sessions/search, git/changes/code-counts). zlib and
// crypto `*Sync` are CPU, not I/O, and are not counted either. Nor are calls inside the other packages the daemon loads:
// most of those packages also run as commands of their own, where a synchronous call holds nobody up.
//
// Nothing of it is carried any more (2026-12-31: 272 calls became asynchronous or say why they are not), so any finding is
// the change's own.
//
// A sync call that is right where it stands says why at its site: `// allow(daemon-sync-io): <reason>`, e.g. a boot-only
// read before the server listens, or a shutdown path where the loop has nothing left to serve. Boot-only code is not
// exempted by directory: bootstrap/ also starts the schedulers whose ticks run for the daemon's whole life.
import { posix } from "node:path";
import { allowedAt } from "./lib/allow.mjs";
import { importsOf } from "./lib/imports.mjs";
import { perTree } from "./lib/tree.mjs";

const CHECK = `daemon-sync-io`;
const SRC = `_sandbox/sandbox/src`;
const ENTRY = `${SRC}/main.ts`;

// Modules whose sync exports block, and which of their exports count: every `*Sync` of fs and the base helpers, and
// child_process's three blocking runners.
const BLOCKING = new Map([
    [`node:fs`, (name) => name.endsWith(`Sync`)],
    [`fs`, (name) => name.endsWith(`Sync`)],
    [`@intentic/base/fs`, (name) => name.endsWith(`Sync`)],
    [`node:child_process`, (name) => name === `execSync` || name === `execFileSync` || name === `spawnSync`],
    [`child_process`, (name) => name === `execSync` || name === `execFileSync` || name === `spawnSync`],
]);

const isProduction = (path) =>
    path.startsWith(`${SRC}/`) && path.endsWith(`.ts`) && !path.endsWith(`.d.ts`) && !/\.(test|testing|bench)\.ts$/.test(path) && !/\/(tests?|fixtures?)\//.test(path);

const escape = (name) => name.replace(/[$]/g, `\\$`);

// The blocking calls in one file's text, as `{ line, name }`, less the ones excused at their site.
const syncCalls = (text) => {
    const callees = [];
    for (const match of text.matchAll(/import\s+(?!type\s)([^;]*?)\s+from\s+["']([^"']+)["']/g)) {
        const counts = BLOCKING.get(match[2]);
        if (counts === undefined) {
            continue;
        }
        const clause = match[1];
        const space = /\*\s+as\s+([\w$]+)/.exec(clause)?.[1] ?? /^([\w$]+)\s*(?:,|$)/.exec(clause)?.[1];
        if (space !== undefined) {
            callees.push({ pattern: new RegExp(`(?<![\\w$.])${escape(space)}\\s*\\.\\s*([\\w$]+)\\s*\\(`, `g`), counts });
        }
        for (const binding of /\{([^}]*)\}/.exec(clause)?.[1].split(`,`) ?? []) {
            const [imported, local = imported] = binding
                .trim()
                .split(/\s+as\s+/)
                .map((part) => part.trim());
            if (imported !== `` && !imported.startsWith(`type `) && counts(imported)) {
                callees.push({ pattern: new RegExp(`(?<![\\w$.])(${escape(local)})\\s*\\(`, `g`), counts: () => true });
            }
        }
    }
    const lines = text.split(`\n`);
    const found = [];
    lines.forEach((line, index) => {
        if (/^\s*(\/\/|\*|\/\*)/.test(line) || /^\s*import\s/.test(line)) {
            return;
        }
        for (const { pattern, counts } of callees) {
            for (const match of line.matchAll(pattern)) {
                if (counts(match[1]) && !allowedAt(lines, index + 1, CHECK)) {
                    found.push({ line: index + 1, name: match[1] });
                }
            }
        }
    });
    return found;
};

// The modules main.ts reaches by value imports, static or `import()`: the code that runs on the event loop.
const eventLoopOf = perTree((tree) => {
    const present = new Set(tree.paths().filter(isProduction));
    tree.load([...present]);
    const reached = new Set();
    const queue = [ENTRY];
    while (queue.length > 0) {
        const path = queue.pop();
        if (reached.has(path) || !present.has(path)) {
            continue;
        }
        reached.add(path);
        for (const { specifier, typeOnly } of importsOf(tree.read(path))) {
            if (typeOnly || !specifier.startsWith(`.`)) {
                continue;
            }
            const target = posix.normalize(posix.join(posix.dirname(path), specifier)).replace(/\.js$/, `.ts`);
            queue.push(target.endsWith(`.ts`) ? target : `${target}.ts`, `${target}/index.ts`);
        }
    }
    return reached;
});

export const rules = [
    {
        id: CHECK,
        subjects: isProduction,
        // syncCalls reads the comment itself, so a file whose calls are all excused never has the graph read for it.
        allow: false,
        crossFile: true,
        // The graph is read only for a file that holds a call it could count: walking it is a second's work.
        find: (text, path, { tree }) => {
            const calls = syncCalls(text);
            return calls.length > 0 && eventLoopOf(tree).has(path) ? calls.map(({ line, name }) => ({ line, why: `${name}() blocks the daemon's event loop` })) : [];
        },
        heading:
            "a new synchronous fs or process call on the daemon's event loop: use node:fs/promises or the async process helpers, move the work to a worker thread, or, for a boot-only or shutdown-only call, say why with // allow(daemon-sync-io): <reason>",
    },
];
